import { spritePixelReader } from '../pixel-unpack.ts';
import { describe, it, expect } from 'vitest';
import { loadBMPResourceEntry } from '../bmp.ts';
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
    u16(arr, off, val & 0xffff);
    u16(arr, off + 2, val >>> 16);
}

const PAYLOAD = [0x05, 0x0f];

function makeSCR(): ResourceEntry {
    const arr = new Uint8Array(36);
    ws(arr, 0, 'SCR');
    ws(arr, 8, 'DIM');
    u32(arr, 12, 4);
    u16(arr, 16, 2);
    u16(arr, 18, 2);
    ws(arr, 20, 'BIN');
    u32(arr, 24, 8);
    arr[28] = 1;
    u32(arr, 29, 2);
    arr[33] = 0x02;
    arr.set(PAYLOAD, 34);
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

function makeBMP(): ResourceEntry {
    const arr = new Uint8Array(38);
    ws(arr, 0, 'BMP');
    ws(arr, 8, 'INF');
    u16(arr, 16, 1);
    u16(arr, 18, 2);
    u16(arr, 20, 2);
    ws(arr, 22, 'BIN');
    u32(arr, 26, 8);
    arr[30] = 1;
    u32(arr, 31, 2);
    arr[35] = 0x02;
    arr.set(PAYLOAD, 36);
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

describe('palette index 0: opaque on screens, transparent on sprites', () => {
    it('an SCR draws index-0 pixels opaque in palette colour 0', () => {
        const [image] = loadSCRResourceEntry(makeSCR()).images;
        expect(image!.buffer).toEqual(Uint8Array.of(0, 5, 0, 15));
        for (const p of [spritePixelReader(image!)(0), spritePixelReader(image!)(2)]) {
            expect(p).toMatchObject({ index: 0, a: 255, r: PALETTE[0]!.r, g: PALETTE[0]!.g, b: PALETTE[0]!.b });
        }
        expect(spritePixelReader(image!)(0)).toMatchObject({ r: 168, g: 0, b: 168 });
        expect(image!.pixels.some((p) => p.a !== 255)).toBe(false);
    });

    it('a BMP sprite keeps index 0 transparent', () => {
        const [image] = loadBMPResourceEntry(makeBMP()).images;
        expect(image!.buffer).toEqual(Uint8Array.of(0, 5, 0, 15));
        expect(spritePixelReader(image!)(0)!.a).toBe(0);
        expect(spritePixelReader(image!)(2)!.a).toBe(0);
        expect(spritePixelReader(image!)(1)!.a).toBe(255);
        expect(spritePixelReader(image!)(3)!.a).toBe(255);
    });
});
