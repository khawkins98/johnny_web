import { describe, it, expect } from 'vitest';
import { loadTTMResourceEntry } from '../ttm.ts';
import type { ResourceEntry } from '../../resource.ts';

function ws(arr: Uint8Array, off: number, str: string) {
    for (let i = 0; i < str.length; i++) arr[off + i] = str.charCodeAt(i);
}
function u16(arr: Uint8Array, off: number, val: number) {
    arr[off] = val & 0xff;
    arr[off + 1] = (val >> 8) & 0xff;
}
function u32(arr: Uint8Array, off: number, val: number) {
    arr[off] = val & 0xff;
    arr[off + 1] = (val >> 8) & 0xff;
    arr[off + 2] = (val >> 16) & 0xff;
    arr[off + 3] = (val >> 24) & 0xff;
}

function makeTTMEntry(): ResourceEntry {
    const arr = new Uint8Array(69);

    ws(arr, 0, 'VER');
    arr[3] = 0x00;
    u32(arr, 4, 5);
    ws(arr, 8, '4.09');
    arr[12] = 0x00;

    ws(arr, 13, 'PAG');
    arr[16] = 0x00;
    u32(arr, 17, 1);
    u16(arr, 21, 0);

    ws(arr, 23, 'TT3');
    arr[26] = 0x00;
    u32(arr, 27, 12);
    arr[31] = 1;
    u32(arr, 32, 6);
    arr[36] = 0x06;
    arr[37] = 0x11;
    arr[38] = 0x11;
    arr[39] = 0x01;
    arr[40] = 0x00;
    arr[41] = 0xf0;
    arr[42] = 0x0f;

    ws(arr, 43, 'TTI');
    arr[46] = 0x00;
    u16(arr, 47, 0);
    u16(arr, 49, 0);

    ws(arr, 51, 'TAG');
    arr[54] = 0x00;
    u32(arr, 55, 0);
    u16(arr, 59, 1);
    u16(arr, 61, 1);
    ws(arr, 63, 'scene');
    arr[68] = 0x00;

    return {
        name: 'TEST.TTM',
        type: 'TTM',
        size: arr.byteLength,
        offset: 0,
        compressedSize: arr.byteLength,
        data: new DataView(arr.buffer),
        buffer: arr.buffer,
    };
}

describe('loadTTMResourceEntry', () => {
    it('returns an object with the expected top-level shape', () => {
        const result = loadTTMResourceEntry(makeTTMEntry());
        expect(result.name).toBe('TEST.TTM');
        expect(result.type).toBe('TTM');
        expect(typeof result.numPages).toBe('number');
        expect(Array.isArray(result.tags)).toBe(true);
        expect(Array.isArray(result.scripts)).toBe(true);
        expect(Array.isArray(result.scenes)).toBe(true);
    });

    it('parses numPages from the PAG block', () => {
        const result = loadTTMResourceEntry(makeTTMEntry());
        expect(result.numPages).toBe(1);
    });

    it('parses one tag from the TAG block', () => {
        const { tags } = loadTTMResourceEntry(makeTTMEntry());
        expect(tags).toHaveLength(1);
        expect(tags[0]!.id).toBe(1);
        expect(tags[0]!.description).toBe('scene');
    });

    it('scripts contains both the SET_SCENE and UPDATE commands', () => {
        const { scripts } = loadTTMResourceEntry(makeTTMEntry());
        expect(scripts).toHaveLength(2);
    });

    it('first script command is SET_SCENE (opcode 0x1110)', () => {
        const { scripts } = loadTTMResourceEntry(makeTTMEntry());
        expect(scripts[0]!.opcode).toBe(0x1110);
        expect(scripts[0]!.line).toContain('SET_SCENE');
    });

    it('SET_SCENE command tag references the correct tag object', () => {
        const { scripts, tags } = loadTTMResourceEntry(makeTTMEntry());
        expect(scripts[0]!.tag).toBe(tags[0]);
    });

    it('second script command is UPDATE (opcode 0x0FF0)', () => {
        const { scripts } = loadTTMResourceEntry(makeTTMEntry());
        expect(scripts[1]!.opcode).toBe(0x0ff0);
        expect(scripts[1]!.line).toContain('UPDATE');
        expect(scripts[1]!.params).toHaveLength(0);
    });

    it('first scene has tagId 0 (prologue before first SET_SCENE)', () => {
        const { scenes } = loadTTMResourceEntry(makeTTMEntry());
        expect(scenes[0]!.tagId).toBe(0);
    });

    it('second scene has tagId 1 and contains the UPDATE command', () => {
        const { scenes, scripts } = loadTTMResourceEntry(makeTTMEntry());
        expect(scenes[1]!.tagId).toBe(1);
        expect(scenes[1]!.script).toContain(scripts[1]);
    });

    it('scenes array has exactly 2 entries (prologue + one tagged section)', () => {
        const { scenes } = loadTTMResourceEntry(makeTTMEntry());
        expect(scenes).toHaveLength(2);
    });

    it('throws an Error instance when the VER header is wrong', () => {
        const entry = makeTTMEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 0, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadTTMResourceEntry(bad)).toThrowError(Error);
        expect(() => loadTTMResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting header type VER/);
    });

    it('throws when the PAG block tag is wrong', () => {
        const entry = makeTTMEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 13, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadTTMResourceEntry(bad)).toThrowError(Error);
        expect(() => loadTTMResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type PAG/);
    });

    it('throws when the TT3 block tag is wrong', () => {
        const entry = makeTTMEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 23, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadTTMResourceEntry(bad)).toThrowError(Error);
        expect(() => loadTTMResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type TT3/);
    });

    it('throws on unsupported compression type', () => {
        const entry = makeTTMEntry();
        const arr = new Uint8Array(entry.buffer);
        arr[31] = 99;
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadTTMResourceEntry(bad)).toThrow(/Unsupported compression type: 99/);
    });

    it('throws when the TTI block tag is wrong', () => {
        const entry = makeTTMEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 43, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadTTMResourceEntry(bad)).toThrowError(Error);
        expect(() => loadTTMResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type TTI/);
    });

    it('throws when the TAG block tag is wrong', () => {
        const entry = makeTTMEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 51, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadTTMResourceEntry(bad)).toThrowError(Error);
        expect(() => loadTTMResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type TAG/);
    });

    it('parses uncompressed TT3 blocks (compressionType=0) via zero-copy DataView', () => {
        const base = new Uint8Array(makeTTMEntry().buffer);
        const arr = new Uint8Array(base.byteLength - 1);
        arr.set(base.subarray(0, 36), 0);
        u32(arr, 27, 11);
        arr[31] = 0; // compressionType = 0
        arr.set([0x11, 0x11, 0x01, 0x00, 0xf0, 0x0f], 36);
        arr.set(base.subarray(43), 42);
        const entry: ResourceEntry = {
            name: 'UNCOMP.TTM',
            type: 'TTM',
            size: arr.byteLength,
            offset: 0,
            compressedSize: arr.byteLength,
            data: new DataView(arr.buffer),
            buffer: arr.buffer,
        };
        const result = loadTTMResourceEntry(entry);
        expect(result.scripts).toHaveLength(2);
        expect(result.scripts[0]!.opcode).toBe(0x1110);
        expect(result.scripts[1]!.opcode).toBe(0x0ff0);
    });

    it('parses trailing odd-length string opcode (size === 15) without reading past DataView bounds', () => {
        // 0xf01f ("OCEAN01.SCR" is 11 bytes + 1 NUL padding byte = 14 bytes total in TT3)
        const str = 'OCEAN01.SCR';
        const tt3PayloadLen = 2 + str.length + 1;
        const arr = new Uint8Array(36 + tt3PayloadLen + 8 + 11);
        ws(arr, 0, 'VER');
        u32(arr, 4, 5);
        ws(arr, 8, '4.09');
        ws(arr, 13, 'PAG');
        u32(arr, 17, 1);
        u16(arr, 21, 0);
        ws(arr, 23, 'TT3');
        u32(arr, 27, 5 + tt3PayloadLen);
        arr[31] = 0; // uncompressed
        u32(arr, 32, tt3PayloadLen);
        u16(arr, 36, 0xf01f);
        ws(arr, 38, str);
        arr[38 + str.length] = 0x00;
        const ttiOff = 36 + tt3PayloadLen;
        ws(arr, ttiOff, 'TTI');
        ws(arr, ttiOff + 8, 'TAG');
        u16(arr, ttiOff + 16, 0);

        const entry: ResourceEntry = {
            name: 'ODDSTR.TTM',
            type: 'TTM',
            size: arr.byteLength,
            offset: 0,
            compressedSize: arr.byteLength,
            data: new DataView(arr.buffer),
            buffer: arr.buffer,
        };
        const result = loadTTMResourceEntry(entry);
        expect(result.scripts).toHaveLength(1);
        expect(result.scripts[0]!.name).toBe('OCEAN01.SCR');
        expect(result.scripts[0]!.params).toEqual(['OCEAN01.SCR']);
    });

    it('does not consume the low 0x00 byte of a following opcode after an odd-length string opcode (size === 15)', () => {
        // 0xf01f "OCEAN01.SCR\0" (14 bytes = even) followed by 0x1100 ([0x00, 0x11]) and UPDATE (0x0ff0)
        const str = 'OCEAN01.SCR';
        const tt3PayloadLen = 2 + str.length + 1 + 4;
        const arr = new Uint8Array(36 + tt3PayloadLen + 8 + 11);
        ws(arr, 0, 'VER');
        u32(arr, 4, 5);
        ws(arr, 8, '4.09');
        ws(arr, 13, 'PAG');
        u32(arr, 17, 1);
        u16(arr, 21, 0);
        ws(arr, 23, 'TT3');
        u32(arr, 27, 5 + tt3PayloadLen);
        arr[31] = 0;
        u32(arr, 32, tt3PayloadLen);
        u16(arr, 36, 0xf01f);
        ws(arr, 38, str);
        arr[38 + str.length] = 0x00;
        u16(arr, 38 + str.length + 1, 0x1100);
        u16(arr, 38 + str.length + 3, 0x0ff0);
        const ttiOff = 36 + tt3PayloadLen;
        ws(arr, ttiOff, 'TTI');
        ws(arr, ttiOff + 8, 'TAG');
        u16(arr, ttiOff + 16, 0);

        const entry: ResourceEntry = {
            name: 'ODDFOLLOW00.TTM',
            type: 'TTM',
            size: arr.byteLength,
            offset: 0,
            compressedSize: arr.byteLength,
            data: new DataView(arr.buffer),
            buffer: arr.buffer,
        };
        const result = loadTTMResourceEntry(entry);
        expect(result.scripts.map((s) => s.opcode)).toEqual([0xf010, 0x1100, 0x0ff0]);
    });

    it('rejects truncated TT3 payloads (uncompressed or LZW) and blockSize < 5 with RangeError', () => {
        const entry = makeTTMEntry();
        const truncatedArr = new Uint8Array(entry.buffer);
        truncatedArr[31] = 0;
        u32(truncatedArr, 32, 999); // uncompressedSize > data.byteLength
        const truncated = { ...entry, data: new DataView(truncatedArr.buffer), buffer: truncatedArr.buffer };
        expect(() => loadTTMResourceEntry(truncated)).toThrow(RangeError);
        expect(() => loadTTMResourceEntry(truncated)).toThrow(/Truncated TT3 script data/);

        const truncatedLzwArr = new Uint8Array(entry.buffer);
        truncatedLzwArr[31] = 2; // LZW
        u32(truncatedLzwArr, 27, 6); // blockSize = 5 + 1 compressed byte
        u32(truncatedLzwArr, 32, 500);
        truncatedLzwArr[36] = 0xff;
        const truncatedLzw = { ...entry, data: new DataView(truncatedLzwArr.buffer), buffer: truncatedLzwArr.buffer };
        expect(() => loadTTMResourceEntry(truncatedLzw)).toThrow(RangeError);
        expect(() => loadTTMResourceEntry(truncatedLzw)).toThrow(/Truncated TT3 script data/);

        const badBlockArr = new Uint8Array(entry.buffer);
        u32(badBlockArr, 27, 4); // TT3 blockSize < 5
        const badBlock = { ...entry, data: new DataView(badBlockArr.buffer), buffer: badBlockArr.buffer };
        expect(() => loadTTMResourceEntry(badBlock)).toThrow(RangeError);
    });

    it('rejects incomplete scene tag commands and short fixed-arity commands inside exact TT3 blocks with RangeError', () => {
        const buildUncompressedTtm = (name: string, payloadBytes: readonly number[]): ResourceEntry => {
            const arr = new Uint8Array(36 + payloadBytes.length + 19);
            ws(arr, 0, 'VER');
            u32(arr, 4, 5);
            ws(arr, 8, '4.09');
            ws(arr, 13, 'PAG');
            u32(arr, 17, 1);
            u16(arr, 21, 0);
            ws(arr, 23, 'TT3');
            u32(arr, 27, 5 + payloadBytes.length);
            arr[31] = 0; // uncompressed
            u32(arr, 32, payloadBytes.length);
            arr.set(payloadBytes, 36);
            const tailOff = 36 + payloadBytes.length;
            ws(arr, tailOff, 'TTI');
            ws(arr, tailOff + 8, 'TAG');
            u16(arr, tailOff + 16, 0);
            return {
                name,
                type: 'TTM',
                size: arr.byteLength,
                offset: 0,
                compressedSize: arr.byteLength,
                data: new DataView(arr.buffer),
                buffer: arr.buffer,
            };
        };

        // 0x1111 = SET_SCENE expecting 1 uint16 scene tag, but block ends right after opcode
        const shortSceneTag = buildUncompressedTtm('SHORTTAG.TTM', [0x11, 0x11]);
        expect(() => loadTTMResourceEntry(shortSceneTag)).toThrow(RangeError);
        expect(() => loadTTMResourceEntry(shortSceneTag)).toThrow(/Truncated TTM scene tag command/i);

        // 0x2002 = fixed-arity opcode expecting 2 operands (4 bytes), but only 2 operand bytes exist
        const shortFixedCmd = buildUncompressedTtm('SHORTCMD.TTM', [0x02, 0x20, 0x01, 0x00]);
        expect(() => loadTTMResourceEntry(shortFixedCmd)).toThrow(RangeError);
        expect(() => loadTTMResourceEntry(shortFixedCmd)).toThrow(/Truncated TTM command 0x2000/i);
    });
});
