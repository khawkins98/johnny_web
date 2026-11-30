import { spritePixelReader } from '../pixel-unpack.ts';
import { describe, it, expect } from 'vitest';
import { loadSCRResourceEntry } from '../scr.ts';
import { PALETTE } from '../../palette.ts';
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

function makeSCREntry(): ResourceEntry {
    const arr = new Uint8Array(36);
    ws(arr, 0, 'SCR');
    arr[3] = 0x00;
    u16(arr, 4, 0);
    u16(arr, 6, 0);
    ws(arr, 8, 'DIM');
    arr[11] = 0x00;
    u32(arr, 12, 4);
    u16(arr, 16, 2);
    u16(arr, 18, 2);
    ws(arr, 20, 'BIN');
    arr[23] = 0x00;
    u32(arr, 24, 8);
    arr[28] = 1;
    u32(arr, 29, 2);
    arr[33] = 0x02;
    arr[34] = 0xab;
    arr[35] = 0xcd;
    return {
        name: 'TEST.SCR',
        type: 'SCR',
        size: arr.byteLength,
        offset: 0,
        compressedSize: arr.byteLength,
        data: new DataView(arr.buffer),
        buffer: arr.buffer,
    };
}

describe('loadSCRResourceEntry', () => {
    it('returns correct shape with name and type', () => {
        const result = loadSCRResourceEntry(makeSCREntry());
        expect(result.name).toBe('TEST.SCR');
        expect(result.type).toBe('SCR');
    });

    it('returns width and height from the DIM block', () => {
        const result = loadSCRResourceEntry(makeSCREntry());
        expect(result.width).toBe(2);
        expect(result.height).toBe(2);
    });

    it('numImages is always 1 for SCR files', () => {
        const result = loadSCRResourceEntry(makeSCREntry());
        expect(result.numImages).toBe(1);
    });

    it('images array has exactly one entry', () => {
        const { images } = loadSCRResourceEntry(makeSCREntry());
        expect(images).toHaveLength(1);
    });

    it('images[0] has correct width, height, and buffer length', () => {
        const { images } = loadSCRResourceEntry(makeSCREntry());
        expect(images[0]!.width).toBe(2);
        expect(images[0]!.height).toBe(2);
        expect(images[0]!.buffer).toHaveLength(4);
    });

    it('images[0].buffer[0] equals the high nibble of first pixel byte (0xA = 10)', () => {
        const { images } = loadSCRResourceEntry(makeSCREntry());
        expect(images[0]!.buffer[0]).toBe(0xa);
    });

    it('all pixel indices are correctly decoded from 4-bit packed bytes', () => {
        const { images } = loadSCRResourceEntry(makeSCREntry());
        expect(images[0]!.buffer).toEqual(Uint8Array.of(0xa, 0xb, 0xc, 0xd));
    });

    it('palette lookup for image pixels returns index, a, r, g, b from PALETTE', () => {
        const { images } = loadSCRResourceEntry(makeSCREntry());
        const p = spritePixelReader(images[0]!)(0)!;
        expect(p.index).toBe(0xa);
        expect(p.a).toBe(PALETTE[0xa]!.a);
        expect(p.r).toBe(PALETTE[0xa]!.r);
        expect(p.g).toBe(PALETTE[0xa]!.g);
        expect(p.b).toBe(PALETTE[0xa]!.b);
    });

    it('throws an Error instance when the SCR header is wrong', () => {
        const entry = makeSCREntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 0, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadSCRResourceEntry(bad)).toThrowError(Error);
        expect(() => loadSCRResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting header type SCR/);
    });

    it('throws when the DIM block tag is wrong', () => {
        const entry = makeSCREntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 8, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadSCRResourceEntry(bad)).toThrowError(Error);
        expect(() => loadSCRResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type DIM/);
    });

    it('throws when the BIN block tag is wrong', () => {
        const entry = makeSCREntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 20, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadSCRResourceEntry(bad)).toThrowError(Error);
        expect(() => loadSCRResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type BIN/);
    });

    it('decodes correctly when entry.data is a sub-view with non-zero byteOffset', () => {
        const entry = makeSCREntry();
        const src = new Uint8Array(entry.buffer);
        const padded = new Uint8Array(16 + src.byteLength);
        padded.fill(0xff, 0, 16);
        padded.set(src, 16);
        const subEntry: ResourceEntry = {
            ...entry,
            data: new DataView(padded.buffer, 16, src.byteLength),
            buffer: padded.buffer,
        };
        const { images } = loadSCRResourceEntry(subEntry);
        expect(images[0]!.buffer).toEqual(Uint8Array.of(0xa, 0xb, 0xc, 0xd));
    });

    it('throws on unsupported compression type', () => {
        const entry = makeSCREntry();
        const arr = new Uint8Array(entry.buffer);
        arr[28] = 99;
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadSCRResourceEntry(bad)).toThrow(/Unsupported compression type: 99/);
    });

    it('throws RangeError when RLE pixel payload is truncated for the declared dimensions', () => {
        const arr = new Uint8Array(34);
        ws(arr, 0, 'SCR');
        ws(arr, 8, 'DIM');
        u32(arr, 12, 4);
        u16(arr, 16, 4); // width = 4
        u16(arr, 18, 1); // height = 1 -> needs 2 packed bytes
        ws(arr, 20, 'BIN');
        u32(arr, 24, 6); // 5 + 1 payload byte
        arr[28] = 1; // RLE
        u32(arr, 29, 2);
        arr[33] = 0x82; // repeat 2 bytes, missing repeat value byte

        const entry: ResourceEntry = {
            name: 'INTRO.SCR',
            type: 'SCR',
            size: arr.byteLength,
            offset: 0,
            compressedSize: arr.byteLength,
            data: new DataView(arr.buffer),
            buffer: arr.buffer,
        };
        expect(() => loadSCRResourceEntry(entry)).toThrow(RangeError);
        expect(() => loadSCRResourceEntry(entry)).toThrow(/Truncated pixel data for INTRO\.SCR/);
    });

    it('rejects BIN blockSize < 5 with RangeError', () => {
        const entry = makeSCREntry();
        const arr = new Uint8Array(entry.buffer);
        u32(arr, 24, 4);
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadSCRResourceEntry(bad)).toThrow(RangeError);
    });

    it('rejects non-positive SCR dimensions (0x0, 0x4, 4x0) with RangeError', () => {
        for (const [w, h] of [
            [0, 0],
            [0, 4],
            [4, 0],
        ] as const) {
            const entry = makeSCREntry();
            const arr = new Uint8Array(entry.buffer);
            u16(arr, 16, w);
            u16(arr, 18, h);
            const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
            expect(() => loadSCRResourceEntry(bad)).toThrow(RangeError);
            expect(() => loadSCRResourceEntry(bad)).toThrow(/Invalid SCR dimensions/);
        }
    });
});
