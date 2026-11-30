import { describe, it, expect } from 'vitest';
import { buildSyntheticAds } from '../../../../test/e2e/fixtures/synthetic-dgds.ts';
import { isLoadedAdsResource, isPlayableAdsResource, loadADSResourceEntry } from '../ads.ts';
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

function makeADSEntry(): ResourceEntry {
    const arr = new Uint8Array(78);

    ws(arr, 0, 'VER');
    arr[3] = 0x00;
    u32(arr, 4, 5);
    ws(arr, 8, '4.09');
    arr[12] = 0x00;

    ws(arr, 13, 'ADS');
    arr[16] = 0x00;
    u16(arr, 17, 0);
    u16(arr, 19, 0);

    ws(arr, 21, 'RES');
    arr[24] = 0x00;
    u32(arr, 25, 0);
    u16(arr, 29, 1);
    u16(arr, 31, 1);
    ws(arr, 33, 'game.ttm');
    arr[41] = 0x00;

    ws(arr, 42, 'SCR');
    arr[45] = 0x00;
    u32(arr, 46, 10);
    arr[50] = 1;
    u32(arr, 51, 4);
    arr[55] = 0x04;
    arr[56] = 0x01;
    arr[57] = 0x00;
    arr[58] = 0xff;
    arr[59] = 0xff;

    ws(arr, 60, 'TAG');
    arr[63] = 0x00;
    u32(arr, 64, 0);
    u16(arr, 68, 1);
    u16(arr, 70, 1);
    ws(arr, 72, 'start');
    arr[77] = 0x00;

    return {
        name: 'TEST.ADS',
        type: 'ADS',
        size: arr.byteLength,
        offset: 0,
        compressedSize: arr.byteLength,
        data: new DataView(arr.buffer),
        buffer: arr.buffer,
    };
}

describe('loadADSResourceEntry', () => {
    it('returns an object with the expected top-level shape', () => {
        const result = loadADSResourceEntry(makeADSEntry());
        expect(result.name).toBe('TEST.ADS');
        expect(result.type).toBe('ADS');
        expect(Array.isArray(result.resources)).toBe(true);
        expect(Array.isArray(result.tags)).toBe(true);
        expect(Array.isArray(result.scripts)).toBe(true);
        expect(Array.isArray(result.scenes)).toBe(true);
    });

    it('resources reflects the RES block', () => {
        const { resources } = loadADSResourceEntry(makeADSEntry());
        expect(resources).toHaveLength(1);
        expect(resources[0]!.id).toBe(1);
        expect(resources[0]!.name).toBe('game.ttm');
    });

    it('tags reflects the TAG block', () => {
        const { tags } = loadADSResourceEntry(makeADSEntry());
        expect(tags).toHaveLength(1);
        expect(tags[0]!.id).toBe(1);
        expect(tags[0]!.description).toBe('start');
    });

    it('scripts contains both the tag-reference and the END command', () => {
        const { scripts } = loadADSResourceEntry(makeADSEntry());
        expect(scripts).toHaveLength(2);
    });

    it('first script entry is the tag reference (opcode = tag id)', () => {
        const { scripts, tags } = loadADSResourceEntry(makeADSEntry());
        expect(scripts[0]!.opcode).toBe(1);
        expect(scripts[0]!.tag).toBe(tags[0]);
    });

    it('second script entry is the END command (opcode 0xFFFF)', () => {
        const { scripts } = loadADSResourceEntry(makeADSEntry());
        expect(scripts[1]!.opcode).toBe(0xffff);
        expect(scripts[1]!.line).toContain('END');
    });

    it('scenes contains the final scene block after the loop (last-scene bug fixed)', () => {
        const { scenes } = loadADSResourceEntry(makeADSEntry());
        expect(scenes).toHaveLength(1);
        expect(scenes[0]!.script).toHaveLength(1);
        expect(scenes[0]!.script[0]!.opcode).toBe(0xffff);
    });

    it('requires at least one scene for a decoded ADS to be playable', () => {
        const entry = makeADSEntry();
        expect(isPlayableAdsResource(loadADSResourceEntry(entry))).toBe(true);

        const buffer = buildSyntheticAds([]).slice().buffer;
        const sceneLess = loadADSResourceEntry({
            ...entry,
            size: buffer.byteLength,
            compressedSize: buffer.byteLength,
            data: new DataView(buffer),
            buffer,
        });
        expect(sceneLess.scenes).toHaveLength(0);
        expect(isLoadedAdsResource(sceneLess)).toBe(true);
        expect(isPlayableAdsResource(sceneLess)).toBe(false);
    });

    it('throws an Error instance when the VER header is wrong', () => {
        const entry = makeADSEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 0, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadADSResourceEntry(bad)).toThrowError(Error);
        expect(() => loadADSResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting header type VER/);
    });

    it('throws when the ADS block tag is wrong', () => {
        const entry = makeADSEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 13, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadADSResourceEntry(bad)).toThrowError(Error);
        expect(() => loadADSResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type ADS/);
    });

    it('throws when the RES block tag is wrong', () => {
        const entry = makeADSEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 21, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadADSResourceEntry(bad)).toThrowError(Error);
        expect(() => loadADSResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type RES/);
    });

    it('throws when the SCR block tag is wrong', () => {
        const entry = makeADSEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 42, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadADSResourceEntry(bad)).toThrowError(Error);
        expect(() => loadADSResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type SCR/);
    });

    it('throws on unsupported compression type', () => {
        const entry = makeADSEntry();
        const arr = new Uint8Array(entry.buffer);
        arr[50] = 99;
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadADSResourceEntry(bad)).toThrow(/Unsupported compression type: 99/);
    });

    it('throws when the TAG block tag is wrong', () => {
        const entry = makeADSEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 60, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadADSResourceEntry(bad)).toThrowError(Error);
        expect(() => loadADSResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type TAG/);
    });

    it('parses uncompressed SCR blocks (compressionType=0) via zero-copy DataView', () => {
        const base = new Uint8Array(makeADSEntry().buffer);
        const arr = new Uint8Array(base.byteLength - 1);
        arr.set(base.subarray(0, 55), 0);
        u32(arr, 46, 9);
        arr[50] = 0; // compressionType = 0
        arr.set([0x01, 0x00, 0xff, 0xff], 55);
        arr.set(base.subarray(60), 59);
        const entry: ResourceEntry = {
            name: 'UNCOMP.ADS',
            type: 'ADS',
            size: arr.byteLength,
            offset: 0,
            compressedSize: arr.byteLength,
            data: new DataView(arr.buffer),
            buffer: arr.buffer,
        };
        const result = loadADSResourceEntry(entry);
        expect(result.scripts).toHaveLength(2);
        expect(result.scripts[1]!.opcode).toBe(0xffff);
    });

    const makeUncompressedAds = (name: string, scriptWords: readonly number[]): ResourceEntry => {
        const base = new Uint8Array(makeADSEntry().buffer);
        const scrBytes = new Uint8Array(scriptWords.length * 2);
        scriptWords.forEach((word, index) => u16(scrBytes, index * 2, word));
        const arr = new Uint8Array(55 + scrBytes.length + (base.length - 60));
        arr.set(base.subarray(0, 55), 0);
        u32(arr, 46, 5 + scrBytes.length);
        arr[50] = 0;
        u32(arr, 51, scrBytes.length);
        arr.set(scrBytes, 55);
        arr.set(base.subarray(60), 55 + scrBytes.length);
        return {
            name,
            type: 'ADS',
            size: arr.byteLength,
            offset: 0,
            compressedSize: arr.byteLength,
            data: new DataView(arr.buffer),
            buffer: arr.buffer,
        };
    };

    it('rejects unmatched block terminators before indentation underflows', () => {
        // END_WHILE (0x1520) at depth 0 right after tag 1 (offset 2)
        const unmatchedEndWhile = makeUncompressedAds('BADWHILE.ADS', [0x0001, 0x1520, 0xffff]);
        expect(() => loadADSResourceEntry(unmatchedEndWhile)).toThrowError(RangeError);
        expect(() => loadADSResourceEntry(unmatchedEndWhile)).toThrow(/BADWHILE\.ADS.*offset 2/);

        // RANDOM_END (0x30ff) at depth 0 right after tag 1 (offset 2)
        const unmatchedRandomEnd = makeUncompressedAds('BADRAND.ADS', [0x0001, 0x30ff, 0xffff]);
        expect(() => loadADSResourceEntry(unmatchedRandomEnd)).toThrowError(RangeError);
        expect(() => loadADSResourceEntry(unmatchedRandomEnd)).toThrow(/BADRAND\.ADS.*offset 2/);

        // Balanced RANDOM_START (0x3010) + RANDOM_END (0x30ff) followed by an extra RANDOM_END (0x30ff at offset 6)
        const doubleClose = makeUncompressedAds('EXTRAEND.ADS', [0x0001, 0x3010, 0x30ff, 0x30ff, 0xffff]);
        expect(() => loadADSResourceEntry(doubleClose)).toThrowError(RangeError);
        expect(() => loadADSResourceEntry(doubleClose)).toThrow(/EXTRAEND\.ADS.*offset 6/);
    });

    it('parses balanced WHILE_RUNNING/END_WHILE and RANDOM_START/RANDOM_END nesting accurately', () => {
        const balanced = makeUncompressedAds('BALANCED.ADS', [
            0x0001,
            0x1070,
            0x0001,
            0x0001, // WHILE_RUNNING (indent 0 -> 1)
            0x3010, // RANDOM_START (indent 1 -> 2)
            0x30ff, // RANDOM_END (indent 2 -> 1)
            0x1520, // END_WHILE (indent 1 -> 0)
            0xffff,
        ]);
        const result = loadADSResourceEntry(balanced);
        expect(result.scripts.map((cmd) => [cmd.opcode, cmd.indent])).toEqual([
            [0x0001, 0],
            [0x1070, 0],
            [0x3010, 1],
            [0x30ff, 1],
            [0x1520, 0],
            [0xffff, 0],
        ]);
    });

    it('throws RangeError with resource, offset, and opcode on unknown ADS opcodes (S3)', () => {
        // tag 1, ADD_SCENE (0x2005 + 4 params), unknown 0x1380 at offset 12, then ADD_SCENE, END
        const unknownOp = makeUncompressedAds(
            'UNKNOWN.ADS',
            [0x0001, 0x2005, 1, 1, 0, 1, 0x1380, 7, 9, 0x2005, 1, 2, 0, 1, 0xffff],
        );
        expect(() => loadADSResourceEntry(unknownOp)).toThrowError(RangeError);
        expect(() => loadADSResourceEntry(unknownOp)).toThrow(/Unknown ADS opcode 0x1380 in UNKNOWN\.ADS at offset 12/);
    });

    it('rejects truncated SCR payloads (uncompressed or LZW) and SCR blockSize < 5 with RangeError', () => {
        const truncated = makeUncompressedAds('TRUNC.ADS', [0x0001, 0x2005, 1]); // ADD_SCENE missing 3 params
        const truncatedArr = new Uint8Array(truncated.buffer);
        u32(truncatedArr, 51, 999); // uncompressedSize > actual payload
        expect(() => loadADSResourceEntry(truncated)).toThrow(RangeError);
        expect(() => loadADSResourceEntry(truncated)).toThrow(/Truncated SCR script data/);

        const base = new Uint8Array(makeADSEntry().buffer);
        base[50] = 2; // LZW
        u32(base, 46, 6); // 5 + 1 truncated compressed byte
        u32(base, 51, 500);
        base[55] = 0xff;
        const truncatedLzw = {
            ...truncated,
            name: 'TRUNCLZW.ADS',
            data: new DataView(base.buffer),
            buffer: base.buffer,
        };
        expect(() => loadADSResourceEntry(truncatedLzw)).toThrow(RangeError);
        expect(() => loadADSResourceEntry(truncatedLzw)).toThrow(/Truncated SCR script data/);

        const badBlock = makeUncompressedAds('BADBLOCK.ADS', [0x0001, 0xffff]);
        const badBlockArr = new Uint8Array(badBlock.buffer);
        u32(badBlockArr, 46, 3); // SCR blockSize < 5
        expect(() => loadADSResourceEntry(badBlock)).toThrow(RangeError);
    });

    it('rejects fixed-arity ADS commands whose declared operands exceed exact script bounds with RangeError', () => {
        // ADD_SCENE (0x2005) declares 4 operands, but script ends after 1 operand inside an exact-sized block.
        const shortCmd = makeUncompressedAds('SHORTCMD.ADS', [0x0001, 0x2005, 1]);
        expect(() => loadADSResourceEntry(shortCmd)).toThrow(RangeError);
        expect(() => loadADSResourceEntry(shortCmd)).toThrow(/Truncated ADS command ADD_SCENE/i);
    });
});
