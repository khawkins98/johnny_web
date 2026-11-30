import { describe, it, expect } from 'vitest';
import { decompress } from '../../compression.ts';

const dv = (...bytes: number[]) => new DataView(new Uint8Array(bytes).buffer);

describe('decompress', () => {
    it('treats length consistently as byte length from offset > 0 for type 0 (None), 1 (RLE), and 2 (LZW)', () => {
        expect(decompress(0, dv(0x99, 0x99, 0x0a, 0x0b, 0x0c), 2, 3)).toEqual(Uint8Array.of(0x0a, 0x0b, 0x0c));
        expect(decompress(1, dv(0x00, 0x00, 0x01, 0xaa, 0x01, 0xbb), 2, 4)).toEqual(Uint8Array.of(0xaa, 0xbb));
        expect(decompress(2, dv(0xff, 0xff, 0x41, 0x00), 2, 2)).toEqual(Uint8Array.of(0x41));
    });

    it('returns an empty byte array for empty or out-of-bounds offset on uncompressed data', () => {
        expect(decompress(0, dv(0x01, 0x02), 5, 2)).toEqual(Uint8Array.of());
        expect(decompress(0, dv(0x01, 0x02), -1, 2)).toEqual(Uint8Array.of());
        expect(decompress(0, dv(0x01, 0x02), 0, 0)).toEqual(Uint8Array.of());
    });

    it('throws RangeError for unsupported compression types', () => {
        expect(() => decompress(99, dv(0x00), 0, 1)).toThrow(RangeError);
    });

    it('enforces maxOutputBytes across uncompressed, RLE, and LZW modes', () => {
        expect(() => decompress(0, dv(1, 2, 3, 4), 0, 4, 3)).toThrow(RangeError);
        expect(() => decompress(1, dv(0x84, 0xaa), 0, 2, 3)).toThrow(RangeError);
        expect(() => decompress(2, dv(0x41, 0x42, 0x80), 0, 3, 1)).toThrow(RangeError);
        expect(() => decompress(0, dv(1), 0, 1, -1)).toThrow(RangeError);
    });
});
