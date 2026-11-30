import { describe, it, expect } from 'vitest';
import { decompressRLE } from '../rle.ts';

const dv = (...bytes: number[]) => new DataView(new Uint8Array(bytes).buffer);

describe('decompressRLE', () => {
    it('returns empty array for empty input', () => {
        const data = dv();
        expect(decompressRLE(data, 0, 0)).toEqual(Uint8Array.of());
    });

    it('handles a single literal run (control=3, 3 bytes)', () => {
        const data = dv(0x03, 0x0a, 0x0b, 0x0c);
        expect(decompressRLE(data, 0, 4)).toEqual(Uint8Array.of(0x0a, 0x0b, 0x0c));
    });

    it('handles a single repeat run (control=0x83 → 3 copies of next byte)', () => {
        const data = dv(0x83, 0xff);
        expect(decompressRLE(data, 0, 2)).toEqual(Uint8Array.of(0xff, 0xff, 0xff));
    });

    it('handles a literal run followed by a repeat run', () => {
        const data = dv(0x02, 0x01, 0x02, 0x84, 0xaa);
        expect(decompressRLE(data, 0, 5)).toEqual(Uint8Array.of(0x01, 0x02, 0xaa, 0xaa, 0xaa, 0xaa));
    });

    it('handles max repeat run (control=0xFF → 127 copies)', () => {
        const data = dv(0xff, 0x5a);
        const result = decompressRLE(data, 0, 2);
        expect(result).toHaveLength(127);
        expect(result.every((v) => v === 0x5a)).toBe(true);
    });

    it('handles repeat of exactly 1 byte (control=0x81)', () => {
        const data = dv(0x81, 0x42);
        expect(decompressRLE(data, 0, 2)).toEqual(Uint8Array.of(0x42));
    });

    it('handles two consecutive repeat runs', () => {
        const data = dv(0x82, 0x11, 0x83, 0x22);
        expect(decompressRLE(data, 0, 4)).toEqual(Uint8Array.of(0x11, 0x11, 0x22, 0x22, 0x22));
    });

    it('handles two consecutive literal runs', () => {
        const data = dv(0x02, 0xaa, 0xbb, 0x02, 0xcc, 0xdd);
        expect(decompressRLE(data, 0, 6)).toEqual(Uint8Array.of(0xaa, 0xbb, 0xcc, 0xdd));
    });

    it('handles edge case: control=1 (single literal byte)', () => {
        const data = dv(0x01, 0x7f);
        expect(decompressRLE(data, 0, 2)).toEqual(Uint8Array.of(0x7f));
    });

    it('handles edge case: control=0x81 (repeat 1 time)', () => {
        const data = dv(0x81, 0x00);
        expect(decompressRLE(data, 0, 2)).toEqual(Uint8Array.of(0x00));
    });

    it('handles truncated repeat and literal runs without throwing RangeError', () => {
        expect(decompressRLE(dv(0x85), 0, 1)).toEqual(Uint8Array.of());
        expect(decompressRLE(dv(0x05, 0xaa, 0xbb), 0, 3)).toEqual(Uint8Array.of(0xaa, 0xbb));
        expect(decompressRLE(dv(0x02, 0x01, 0x02, 0x84), 0, 4)).toEqual(Uint8Array.of(0x01, 0x02));
    });

    it('treats length as byte count from offset > 0 and handles out-of-bounds safely', () => {
        const data = dv(0xff, 0xff, 0x01, 0xaa, 0x01, 0xbb);
        expect(decompressRLE(data, 2, 4)).toEqual(Uint8Array.of(0xaa, 0xbb));
        expect(decompressRLE(data, 10, 4)).toEqual(Uint8Array.of());
        expect(decompressRLE(data, -1, 4)).toEqual(Uint8Array.of());
    });
});
