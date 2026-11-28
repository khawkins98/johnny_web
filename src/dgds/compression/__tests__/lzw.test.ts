import { describe, it, expect } from 'vitest';
import { decompressLZW } from '../lzw.ts';

const dv = (...bytes: number[]) => new DataView(new Uint8Array(bytes).buffer);

describe('decompressLZW', () => {
    it('decompresses a single-byte literal stream to [0x41]', () => {
        const data = dv(0x41, 0x00);
        const result = decompressLZW(data, 0, 1);
        expect(result).toEqual([0x41]);
    });

    it('does not throw on an empty / all-zero stream (returns partial data)', () => {
        const data = dv(0x00, 0x00, 0x00, 0x00);
        expect(() => decompressLZW(data, 0, 4)).not.toThrow();
    });

    it('does not throw on a stream shorter than expected (malformed input)', () => {
        const data = dv(0x41);
        expect(() => decompressLZW(data, 0, 100)).not.toThrow();
    });

    it('returns an array for any input (never throws due to try/catch)', () => {
        const data = dv(0xde, 0xad, 0xbe, 0xef, 0xff, 0xff);
        let result: number[] | undefined;
        expect(() => {
            result = decompressLZW(data, 0, 6);
        }).not.toThrow();
        expect(Array.isArray(result)).toBe(true);
    });

    it('handles the clear-code (256) reset path without throwing', () => {
        const data = dv(0x41, 0x00, 0x80);
        expect(() => decompressLZW(data, 0, 3)).not.toThrow();
        const result = decompressLZW(data, 0, 3);
        expect(result[0]).toBe(0x41);
    });
});
