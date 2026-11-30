import { hasOpaquePixel, spritePixelReader } from '../pixel-unpack.ts';
import { describe, it, expect, vi } from 'vitest';
import { loadBMPResourceEntry } from '../bmp.ts';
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

function makeBMPEntry(): ResourceEntry {
    const arr = new Uint8Array(38);
    ws(arr, 0, 'BMP');
    arr[3] = 0x00;
    u16(arr, 4, 0);
    u16(arr, 6, 0);
    ws(arr, 8, 'INF');
    arr[11] = 0x00;
    u32(arr, 12, 0);
    u16(arr, 16, 1);
    u16(arr, 18, 2);
    u16(arr, 20, 2);
    ws(arr, 22, 'BIN');
    arr[25] = 0x00;
    u32(arr, 26, 8);
    arr[30] = 1;
    u32(arr, 31, 2);
    arr[35] = 0x02;
    arr[36] = 0xab;
    arr[37] = 0xcd;
    return {
        name: 'TEST.BMP',
        type: 'BMP',
        size: arr.byteLength,
        offset: 0,
        compressedSize: arr.byteLength,
        data: new DataView(arr.buffer),
        buffer: arr.buffer,
    };
}

describe('loadBMPResourceEntry', () => {
    it('returns the correct numImages count', () => {
        const result = loadBMPResourceEntry(makeBMPEntry());
        expect(result.numImages).toBe(1);
    });

    it('images array has the expected length', () => {
        const { images } = loadBMPResourceEntry(makeBMPEntry());
        expect(images).toHaveLength(1);
    });

    it('image 0 has the correct width and height', () => {
        const { images } = loadBMPResourceEntry(makeBMPEntry());
        expect(images[0]!.width).toBe(2);
        expect(images[0]!.height).toBe(2);
    });

    it('image 0 buffer has width×height entries', () => {
        const { images } = loadBMPResourceEntry(makeBMPEntry());
        expect(images[0]!.buffer).toHaveLength(4);
    });

    it('first pixel index is the high nibble of the first data byte (0xA = 10)', () => {
        const { images } = loadBMPResourceEntry(makeBMPEntry());
        expect(images[0]!.buffer[0]).toBe(0xa);
    });

    it('all four pixel indices are decoded correctly from 4-bit packed bytes', () => {
        const { images } = loadBMPResourceEntry(makeBMPEntry());
        expect(images[0]!.buffer).toEqual(Uint8Array.of(0xa, 0xb, 0xc, 0xd));
    });

    it('pixel objects have index, a, r, g, b from PALETTE', () => {
        const { images } = loadBMPResourceEntry(makeBMPEntry());
        const p0 = spritePixelReader(images[0]!)(0)!;
        expect(p0.index).toBe(0xa);
        expect(p0.a).toBe(PALETTE[0xa]!.a);
        expect(p0.r).toBe(PALETTE[0xa]!.r);
        expect(p0.g).toBe(PALETTE[0xa]!.g);
        expect(p0.b).toBe(PALETTE[0xa]!.b);
    });

    it('returns name and type from the entry', () => {
        const result = loadBMPResourceEntry(makeBMPEntry());
        expect(result.name).toBe('TEST.BMP');
        expect(result.type).toBe('BMP');
    });

    it('throws an Error instance when the BMP header is wrong', () => {
        const entry = makeBMPEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 0, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadBMPResourceEntry(bad)).toThrowError(Error);
        expect(() => loadBMPResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting header type BMP/);
    });

    it('throws when the INF block tag is wrong', () => {
        const entry = makeBMPEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 8, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadBMPResourceEntry(bad)).toThrowError(Error);
        expect(() => loadBMPResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type INF/);
    });

    it('throws when the BIN block tag is wrong', () => {
        const entry = makeBMPEntry();
        const arr = new Uint8Array(entry.buffer);
        ws(arr, 22, 'XXX');
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadBMPResourceEntry(bad)).toThrowError(Error);
        expect(() => loadBMPResourceEntry(bad)).toThrow(/Invalid Type XXX: expecting block type BIN/);
    });

    it('carries the low nibble from a three-pixel frame into the next frame', () => {
        const arr = new Uint8Array(41);
        ws(arr, 0, 'BMP');
        ws(arr, 8, 'INF');
        u16(arr, 16, 2); // 2 images
        u16(arr, 18, 3); // img 0 width = 3
        u16(arr, 20, 1); // img 1 width = 1
        u16(arr, 22, 1); // img 0 height = 1 (3 pixels -> odd cursor)
        u16(arr, 24, 1); // img 1 height = 1 (consumes low nibble of byte 1)
        ws(arr, 26, 'BIN');
        u32(arr, 30, 7);
        arr[34] = 0; // uncompressed
        u32(arr, 35, 2);
        arr.set([0x12, 0x34], 39);
        const entry: ResourceEntry = {
            name: 'ODD.BMP',
            type: 'BMP',
            size: arr.byteLength,
            offset: 0,
            compressedSize: arr.byteLength,
            data: new DataView(arr.buffer),
            buffer: arr.buffer,
        };
        const { images } = loadBMPResourceEntry(entry);
        expect(images[0]!.buffer).toEqual(Uint8Array.of(1, 2, 3));
        expect(images[1]!.buffer).toEqual(Uint8Array.of(4));
        expect(Object.isFrozen(images)).toBe(true);
        expect(Object.isFrozen(images[0])).toBe(true);
        expect(Object.isFrozen(images[1])).toBe(true);
        expect(Object.isFrozen(images[0]!.pixels)).toBe(true);
        expect(Object.isFrozen(images[0]!.pixels[0])).toBe(true);
    });

    it('checks indexed sprite visibility without reading the legacy pixel array', () => {
        const [frame] = loadBMPResourceEntry(makeBMPEntry()).images;
        const readLegacyPixels = vi.fn(() => frame!.pixels);
        const image = {
            width: 1,
            height: 1,
            buffer: Uint8Array.of(0),
            palette: frame!.palette,
            get pixels() {
                return readLegacyPixels();
            },
        };

        expect(hasOpaquePixel(image)).toBe(false);
        image.buffer[0] = 1;
        expect(hasOpaquePixel(image)).toBe(true);
        expect(readLegacyPixels).not.toHaveBeenCalled();
        expect(hasOpaquePixel({ width: 1, height: 1, pixels: [PALETTE[1]!] })).toBe(true);
    });

    it('throws on unsupported compression type', () => {
        const entry = makeBMPEntry();
        const arr = new Uint8Array(entry.buffer);
        arr[30] = 99;
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadBMPResourceEntry(bad)).toThrow(/Unsupported compression type: 99/);
    });

    it('throws RangeError when RLE pixel payload is truncated for the declared dimensions', () => {
        const arr = new Uint8Array(36);
        ws(arr, 0, 'BMP');
        ws(arr, 8, 'INF');
        u16(arr, 16, 1);
        u16(arr, 18, 4); // width = 4
        u16(arr, 20, 1); // height = 1 -> needs 2 packed bytes
        ws(arr, 22, 'BIN');
        u32(arr, 26, 6); // 5 + 1 payload byte
        arr[30] = 1; // RLE
        u32(arr, 31, 2);
        arr[35] = 0x82; // repeat 2 bytes, missing repeat value byte

        const entry: ResourceEntry = {
            name: 'TEST.BMP',
            type: 'BMP',
            size: arr.byteLength,
            offset: 0,
            compressedSize: arr.byteLength,
            data: new DataView(arr.buffer),
            buffer: arr.buffer,
        };
        expect(() => loadBMPResourceEntry(entry)).toThrow(RangeError);
        expect(() => loadBMPResourceEntry(entry)).toThrow(/Truncated pixel data for TEST\.BMP/);
    });

    it('rejects BIN blockSize < 5 with RangeError', () => {
        const entry = makeBMPEntry();
        const arr = new Uint8Array(entry.buffer);
        u32(arr, 26, 4);
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadBMPResourceEntry(bad)).toThrow(RangeError);
    });

    it('rejects non-positive BMP frame dimensions (0x0, 0x2, 2x0) with RangeError', () => {
        for (const [w, h] of [
            [0, 0],
            [0, 2],
            [2, 0],
        ] as const) {
            const entry = makeBMPEntry();
            const arr = new Uint8Array(entry.buffer);
            u16(arr, 18, w);
            u16(arr, 20, h);
            const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
            expect(() => loadBMPResourceEntry(bad)).toThrow(RangeError);
            expect(() => loadBMPResourceEntry(bad)).toThrow(/Invalid BMP frame 0 dimensions/);
        }
    });

    it('rejects BMP frames whose total pixel count exceeds MAX_TOTAL_IMAGE_PIXELS before buffer allocation', () => {
        const entry = makeBMPEntry();
        const arr = new Uint8Array(entry.buffer);
        u16(arr, 18, 2048);
        u16(arr, 20, 2049);
        const bad = { ...entry, data: new DataView(arr.buffer), buffer: arr.buffer };
        expect(() => loadBMPResourceEntry(bad)).toThrow(RangeError);
        expect(() => loadBMPResourceEntry(bad)).toThrow(/Image pixel count .* exceeds limit/);
    });
});
