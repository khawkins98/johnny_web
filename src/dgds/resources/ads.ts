/**
 * ADS (Animation Director Script) resource parser.
 *
 * ADS files are the top-level animation sequencers. They contain:
 *  - RES block: list of TTM resources (by name) used by this script
 *  - SCR block: the compressed main script (opcode stream)
 *  - TAG block: named labels that divide the script into scenes
 *
 * Parsed output includes `scripts` (all commands in order) and `scenes` (commands grouped by tag).
 * browser-process.ts iterates `scenes[]` by index, running each scene's script in turn.
 */
import { getString } from '../utils/string.ts';
import { decompress, DEFAULT_MAX_DECOMPRESSED_BYTES } from '../compression.ts';
import { ADSCommandByOpcode } from '../data/scripting.ts';
import type { ResourceEntry } from '../resource.ts';

export interface AdsResourceRef {
    id: number;
    name: string;
}

export interface AdsTag {
    id: number;
    description: string;
}

export interface AdsCommand {
    opcode: number;
    lineNumber: number;
    line: string;
    indent: number;
    tag: AdsTag | null;
    params: number[];
}

export interface AdsScene {
    tagId: AdsTag;
    script: AdsCommand[];
}

export interface LoadedAdsResource {
    name: string;
    type: string;
    adsUnknown01: number;
    adsUnknown02: number;
    resources: AdsResourceRef[];
    tags: AdsTag[];
    /** Read via `DataView` (`byteOffset`/`byteLength`); uncompressed blocks alias the shared archive `ArrayBuffer`. */
    buffer: DataView;
    scripts: AdsCommand[];
    scenes: AdsScene[];
}

export const loadADSResourceEntry = (entry: ResourceEntry): LoadedAdsResource => {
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
    if (block !== 'ADS') {
        throw new Error(`Invalid Type ${block}: expecting block type ADS`);
    }
    offset += 4;
    const adsUnknown01 = entry.data.getUint16(offset, true);
    const adsUnknown02 = entry.data.getUint16(offset + 2, true);
    offset += 4;

    block = getString(entry.data, offset, 3);
    if (block !== 'RES') {
        throw new Error(`Invalid Type ${block}: expecting block type RES`);
    }
    offset += 4;
    /* const resSize = */ entry.data.getUint32(offset, true);
    const numResources = entry.data.getUint16(offset + 4, true);
    offset += 6;

    const resources: AdsResourceRef[] = [];
    for (let r = 0; r < numResources; r += 1) {
        const id = entry.data.getUint16(offset, true);
        const name = getString(entry.data, offset + 2, entry.data.byteLength - (offset + 2));
        resources.push({
            id,
            name,
        });
        offset += 2;
        offset += name.length + 1;
    }

    block = getString(entry.data, offset, 3);
    if (block !== 'SCR') {
        throw new Error(`Invalid Type ${block}: expecting block type SCR`);
    }
    let blockSize = entry.data.getUint32(offset + 4, true);
    const compressionType = entry.data.getUint8(offset + 8);
    const uncompressedSize = entry.data.getUint32(offset + 9, true);
    offset += 13;
    if (blockSize < 5) {
        throw new RangeError(`Invalid SCR block size ${blockSize} in ${entry.name}`);
    }
    if (uncompressedSize > DEFAULT_MAX_DECOMPRESSED_BYTES) {
        throw new RangeError(
            `SCR uncompressed size ${uncompressedSize} in ${entry.name} exceeds limit of ${DEFAULT_MAX_DECOMPRESSED_BYTES} bytes`,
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
        data = new DataView(new Uint8Array(decompressed).buffer);
    }
    if (data.byteLength < uncompressedSize) {
        throw new RangeError(
            `Truncated SCR script data in ${entry.name}: decoded ${data.byteLength} bytes, expected ${uncompressedSize}`,
        );
    }
    offset += blockSize;

    block = getString(entry.data, offset, 3);
    if (block !== 'TAG') {
        throw new Error(`Invalid Type ${block}: expecting block type TAG`);
    }
    offset += 4;
    /* const tagSize = */ entry.data.getUint32(offset, true);
    const numTags = entry.data.getUint16(offset + 4, true);
    offset += 6;

    const tags: AdsTag[] = [];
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
    let indent = 0;
    let innerOffset = 0;
    let prevTagId: AdsTag | null = null;
    const scripts: AdsCommand[] = [];
    const scenes: AdsScene[] = [];
    let sceneScripts: AdsCommand[] = [];
    const scriptEnd = Math.min(uncompressedSize, data.byteLength);
    while (innerOffset + 2 <= scriptEnd) {
        const commandOffset = innerOffset;
        const opcode = data.getUint16(innerOffset, true);
        innerOffset += 2;
        const command: AdsCommand = {
            opcode,
            lineNumber,
            line: '',
            indent: 0,
            tag: null,
            params: [],
        };
        const c = ADSCommandByOpcode.get(opcode);
        if (c !== undefined && opcode > 0x100) {
            const size = c.paramSize;
            if (innerOffset + size * 2 > scriptEnd) {
                throw new RangeError(
                    `Truncated ADS command ${c.command} (0x${opcode.toString(16)}) in ${entry.name} at offset ${commandOffset}: expected ${size} operand(s)`,
                );
            }
            command.line += `${c.command} `;

            for (let b = 0; b < size; b += 1) {
                const param = data.getInt16(innerOffset, true);
                command.params.push(param);
                innerOffset += 2;

                command.line += `${param} `;
            }

            command.indent = indent;
            if (c.indent !== undefined && c.indent !== null) {
                indent += c.indent;
                if (indent < 0) {
                    throw new RangeError(
                        `Malformed ADS nesting in ${entry.name} at offset ${commandOffset}: unmatched ${c.command} (0x${opcode.toString(16)})`,
                    );
                }
                if (c.indent < 0) {
                    command.indent = indent;
                }
            }
            if (c.indent === 0) {
                command.indent = 0;
                while (indent > 0) {
                    indent -= 1;
                    const endIfCmd: AdsCommand = {
                        opcode: 0xfff0,
                        lineNumber,
                        line: 'END_IF',
                        indent,
                        tag: null,
                        params: [],
                    };
                    scripts.push(endIfCmd);
                    sceneScripts.push(endIfCmd);
                    lineNumber += 1;
                }
                indent = 0;
                command.lineNumber = lineNumber;
            }
            sceneScripts.push(command);
        } else {
            const matchedTag = tags.find((t) => t.id === command.opcode);
            if (!matchedTag) {
                throw new RangeError(
                    `Unknown ADS opcode 0x${opcode.toString(16)} in ${entry.name} at offset ${commandOffset}`,
                );
            }
            command.tag = matchedTag;
            command.line += matchedTag.description;

            while (indent > 0) {
                indent -= 1;
                const endIfCmd: AdsCommand = {
                    opcode: 0xfff0,
                    lineNumber,
                    line: 'END_IF',
                    indent,
                    tag: null,
                    params: [],
                };
                scripts.push(endIfCmd);
                sceneScripts.push(endIfCmd);
                lineNumber += 1;
            }
            command.lineNumber = lineNumber;

            command.indent = 0;
            indent = 0;
            if (prevTagId) {
                scenes.push({
                    tagId: prevTagId,
                    script: sceneScripts,
                });
            }
            sceneScripts = []; // reset scene script
            prevTagId = command.tag;
        }

        lineNumber += 1;
        scripts.push(command);
    }

    while (indent > 0) {
        indent -= 1;
        const endIfCmd: AdsCommand = {
            opcode: 0xfff0,
            lineNumber,
            line: 'END_IF',
            indent,
            tag: null,
            params: [],
        };
        scripts.push(endIfCmd);
        sceneScripts.push(endIfCmd);
        lineNumber += 1;
    }

    // Push the final scene (mirrors what ttm.ts does after its loop).
    if (prevTagId && sceneScripts.length > 0) {
        scenes.push({
            tagId: prevTagId,
            script: sceneScripts,
        });
    }

    return {
        name: entry.name,
        type: entry.type,
        adsUnknown01,
        adsUnknown02,
        resources,
        tags,
        buffer: data,
        scripts,
        scenes,
    };
};
