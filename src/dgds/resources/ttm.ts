/**
 * TTM (Tiny Templated Movie) resource parser.
 *
 * TTM files contain the actual per-frame animation scripts — sequences of opcodes that draw
 * sprites, play audio, apply palette changes, and control timing via UPDATE delays.
 *
 * Key encoding detail: the lower 4 bits of each raw opcode encode the number of 16-bit parameters
 * that follow (`size = rawOpcode & 0x000f`). The canonical opcode is the upper 12 bits
 * (`opcode = rawOpcode & 0xfff0`). Exception: `size === 15` means a null-terminated string follows.
 * Exception: opcode `0x1110` (`SET_SCENE`) reads a 16-bit tag ID that locates a named scene boundary.
 *
 * Parsed output includes `scripts` (all commands) and `scenes` (commands grouped by tag boundary).
 * The first scene in `scenes[]` has tagId 0 and holds the global init/prologue commands.
 */
import { getString } from '../utils/string.ts';
import { decompress, DEFAULT_MAX_DECOMPRESSED_BYTES } from '../compression.ts';
import { TTMCommandByOpcode } from '../data/scripting.ts';
import type { ResourceEntry } from '../resource.ts';

export interface TtmTag {
    id: number;
    description: string;
}

export interface TtmCommand {
    opcode: number;
    lineNumber: number;
    line: string | null;
    name: string | null;
    tag: TtmTag | null;
    params: Array<number | string>;
}

export interface TtmScene {
    tagId: number;
    script: TtmCommand[];
}

export interface LoadedTtmResource {
    name: string;
    type: string;
    numPages: number;
    pagUnknown02: number;
    ttiUnknown01: number;
    ttiUnknown02: number;
    tags: TtmTag[];
    /** Read via `DataView` (`byteOffset`/`byteLength`); uncompressed blocks alias the shared archive `ArrayBuffer`. */
    buffer: DataView;
    scripts: TtmCommand[];
    scenes: TtmScene[];
}

export const loadTTMResourceEntry = (entry: ResourceEntry): LoadedTtmResource => {
    let offset = 0;
    const type = getString(entry.data, offset, 3);
    if (type !== 'VER') {
        throw new Error(`Invalid Type ${type}: expecting header type VER`);
    }
    const versionSize = entry.data.getUint32(offset + 4, true);
    /* const version = */ getString(entry.data, offset + 8, versionSize); // 4.09
    offset += 8;
    offset += versionSize;

    let block = getString(entry.data, offset, 3);
    if (block !== 'PAG') {
        throw new Error(`Invalid Type ${block}: expecting block type PAG`);
    }
    // Skip unknown fields
    offset += 4;
    const numPages = entry.data.getUint32(offset, true);
    const pagUnknown02 = entry.data.getUint16(offset + 4, true);
    offset += 6;

    block = getString(entry.data, offset, 3);
    if (block !== 'TT3') {
        throw new Error(`Invalid Type ${block}: expecting block type TT3`);
    }
    let blockSize = entry.data.getUint32(offset + 4, true);
    const compressionType = entry.data.getUint8(offset + 8);
    const uncompressedSize = entry.data.getUint32(offset + 9, true);
    offset += 13;
    if (blockSize < 5) {
        throw new RangeError(`Invalid TT3 block size ${blockSize} in ${entry.name}`);
    }
    if (uncompressedSize > DEFAULT_MAX_DECOMPRESSED_BYTES) {
        throw new RangeError(
            `TT3 uncompressed size ${uncompressedSize} in ${entry.name} exceeds limit of ${DEFAULT_MAX_DECOMPRESSED_BYTES} bytes`,
        );
    }
    blockSize -= 5; // take type and size out of the block
    let data: DataView;
    if (compressionType === 0) {
        const available =
            blockSize <= 0 || offset < 0 || offset >= entry.data.byteLength
                ? 0
                : Math.min(blockSize, entry.data.byteLength - offset);
        data = new DataView(entry.data.buffer, entry.data.byteOffset + offset, available);
    } else {
        const decompressed = decompress(compressionType, entry.data, offset, blockSize, uncompressedSize);
        data = new DataView(decompressed.buffer, decompressed.byteOffset, decompressed.byteLength);
    }
    if (data.byteLength < uncompressedSize) {
        throw new RangeError(
            `Truncated TT3 script data in ${entry.name}: decoded ${data.byteLength} bytes, expected ${uncompressedSize}`,
        );
    }
    offset += blockSize;

    block = getString(entry.data, offset, 3);
    if (block !== 'TTI') {
        throw new Error(`Invalid Type ${block}: expecting block type TTI`);
    }
    // Skip unknown fields
    offset += 4;
    const ttiUnknown01 = entry.data.getUint16(offset, true);
    const ttiUnknown02 = entry.data.getUint16(offset + 2, true);
    offset += 4;

    block = getString(entry.data, offset, 3);
    if (block !== 'TAG') {
        throw new Error(`Invalid Type ${block}: expecting block type TAG`);
    }
    offset += 4;
    /* const tagSize = */ entry.data.getUint32(offset, true);
    const numTags = entry.data.getUint16(offset + 4, true);
    offset += 6;

    const tags: TtmTag[] = [];
    for (let t = 0; t < numTags; t += 1) {
        const id = entry.data.getUint16(offset, true);
        const description = getString(entry.data, offset + 2, entry.data.byteLength - (offset + 2));
        tags.push({
            id,
            description,
        });
        offset += 2;
        offset += description.length + 1;
    }

    let lineNumber = 1;
    let innerOffset = 0;
    const scripts: TtmCommand[] = [];
    let prevTagId = 0;
    const scenes: TtmScene[] = [];
    let sceneScripts: TtmCommand[] = [];
    const scriptEnd = Math.min(uncompressedSize, data.byteLength);
    while (innerOffset + 2 <= scriptEnd) {
        const commandOffset = innerOffset;
        let opcode = data.getUint16(innerOffset, true);
        innerOffset += 2;
        const size = opcode & 0x000f;
        opcode &= 0xfff0;
        const command: TtmCommand = {
            opcode,
            lineNumber,
            line: null,
            name: null,
            tag: null,
            params: [],
        };
        if (opcode === 0x1110 && size === 1) {
            if (innerOffset + 2 > scriptEnd) {
                throw new RangeError(`Truncated TTM scene tag command in ${entry.name} at offset ${commandOffset}`);
            }
            const tagId = data.getUint16(innerOffset, true);
            innerOffset += 2;
            command.tag = tags.find((t) => t.id === tagId) ?? null;
            if (command.tag !== null) {
                command.name = `${tagId}:${command.tag.description}`;
            } else {
                command.name = ` tag[${tagId}]`;
            }
            scenes.push({
                tagId: prevTagId,
                script: sceneScripts,
            });
            sceneScripts = []; // reset scene script
            prevTagId = tagId;
        } else if (size === 15) {
            command.name = getString(data, innerOffset, scriptEnd - innerOffset);
            innerOffset += command.name.length;
            if (innerOffset < scriptEnd && data.getUint8(innerOffset) === 0) {
                innerOffset += 1;
            }
            // DGDS TTM opcodes are 16-bit word-aligned: even-length strings + NUL land on an odd byte and carry a pad NUL.
            if ((innerOffset & 1) === 1 && innerOffset < scriptEnd && data.getUint8(innerOffset) === 0) {
                innerOffset += 1;
            }
            command.params.push(command.name);
        } else {
            if (innerOffset + size * 2 > scriptEnd) {
                throw new RangeError(
                    `Truncated TTM command 0x${opcode.toString(16)} in ${entry.name} at offset ${commandOffset}: expected ${size} operand(s)`,
                );
            }
            for (let b = 0; b < size; b += 1) {
                command.params.push(data.getInt16(innerOffset, true));
                innerOffset += 2;
            }
        }

        const cmdType = TTMCommandByOpcode.get(command.opcode);
        command.line = '';
        if (cmdType !== undefined) {
            command.line += `${cmdType.command} `;
            if (command.opcode === 0x1110 && command.name) {
                command.line += command.name.toUpperCase();
            }
        } else {
            command.line = 'UNKNOWN ';
        }
        for (let p = 0; p < command.params.length; p += 1) {
            command.line += `${command.params[p]} `;
        }

        lineNumber += 1;
        scripts.push(command);
        sceneScripts.push(command);
    }

    // NOTE: The trailing scene after the last SET_SCENE is correctly pushed here.
    // Contrast with older ADS loaders before ads.ts gained its trailing scene push.
    scenes.push({
        tagId: prevTagId,
        script: sceneScripts,
    });

    return {
        name: entry.name,
        type: entry.type,
        numPages,
        pagUnknown02,
        ttiUnknown01,
        ttiUnknown02,
        tags,
        buffer: data,
        scripts,
        scenes,
    };
};
