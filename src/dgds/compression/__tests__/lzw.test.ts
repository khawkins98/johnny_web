import { describe, it, expect } from 'vitest';
import { decompressLZW } from '../lzw.ts';

const dv = (...bytes: number[]) => new DataView(new Uint8Array(bytes).buffer);

const pack9BitCodes = (codes: number[], padBitsAfterIndex?: { index: number; bits: number }): Uint8Array => {
    const bits: number[] = [];
    for (let i = 0; i < codes.length; i++) {
        const code = codes[i]!;
        for (let b = 0; b < 9; b++) {
            bits.push((code >> b) & 1);
        }
        if (padBitsAfterIndex && i === padBitsAfterIndex.index) {
            for (let p = 0; p < padBitsAfterIndex.bits; p++) {
                bits.push(0);
            }
        }
    }
    const bytes = new Uint8Array(Math.ceil(bits.length / 8));
    for (let i = 0; i < bits.length; i++) {
        if (bits[i]) bytes[i >> 3]! |= 1 << (i & 7);
    }
    return bytes;
};

describe('decompressLZW', () => {
    it('decompresses a single-byte literal stream to [0x41]', () => {
        const data = dv(0x41, 0x00);
        const result = decompressLZW(data, 0, 1);
        expect(result).toEqual(Uint8Array.of(0x41));
    });

    it('does not throw on an empty / all-zero stream (returns partial data)', () => {
        const data = dv(0x00, 0x00, 0x00, 0x00);
        expect(() => decompressLZW(data, 0, 4)).not.toThrow();
    });

    it('does not throw on a stream shorter than expected (malformed input)', () => {
        const data = dv(0x41);
        expect(() => decompressLZW(data, 0, 100)).not.toThrow();
    });

    it('returns a byte array for malformed input without throwing', () => {
        const data = dv(0xde, 0xad, 0xbe, 0xef, 0xff, 0xff);
        let result: Uint8Array | undefined;
        expect(() => {
            result = decompressLZW(data, 0, 6);
        }).not.toThrow();
        expect(result).toBeInstanceOf(Uint8Array);
    });

    it('handles the clear-code (256) reset path without throwing', () => {
        const data = dv(0x41, 0x00, 0x80);
        expect(() => decompressLZW(data, 0, 3)).not.toThrow();
        const result = decompressLZW(data, 0, 3);
        expect(result[0]).toBe(0x41);
    });

    it('returns an empty byte array on 0-byte, zero-length, or out-of-bounds offset inputs', () => {
        expect(decompressLZW(dv(), 0, 0)).toEqual(Uint8Array.of());
        expect(decompressLZW(dv(0x41, 0x00), 0, 0)).toEqual(Uint8Array.of());
        expect(decompressLZW(dv(0x41, 0x00), 2, 1)).toEqual(Uint8Array.of());
        expect(decompressLZW(dv(0x41, 0x00), -1, 2)).toEqual(Uint8Array.of());
    });

    it('terminates immediately on crafted 13-byte double-clear-code cycle stream and never emits >= 256', () => {
        const bytes = pack9BitCodes([256, 66, 257, 256, 257, 257], { index: 3, bits: 45 });
        expect(bytes.byteLength).toBe(13);
        const result = decompressLZW(new DataView(bytes.buffer), 0, bytes.byteLength);
        expect(result).toEqual(Uint8Array.of(66, 66, 66));
    });

    it('does not emit non-byte codes (>= 256) when stream starts with 256 or > 256', () => {
        // Initial 9-bit code 256 (0x00, 0x01 in LSB-first bit order)
        expect(decompressLZW(dv(0x00, 0x01), 0, 2)).toEqual(Uint8Array.of());
        // Initial 9-bit code 257
        expect(decompressLZW(dv(0x01, 0x01), 0, 2)).toEqual(Uint8Array.of());
    });

    it('decodes valid mid-stream clear-code (256) reset and respects offset > 0 with byte length', () => {
        // [0x41, 0x42, 256, <align to 72-bit boundary: 54 bits>, 0x43, 0x44, 257]
        // At code 2 (index 2, third code): bitPos before clear = 18 -> numSkip = 72 - ((18-1)%72) - 1 = 54
        const payload = pack9BitCodes([0x41, 0x42, 256, 0x43, 0x44, 257], { index: 2, bits: 54 });
        expect(decompressLZW(new DataView(payload.buffer), 0, payload.byteLength)).toEqual(
            Uint8Array.of(0x41, 0x42, 0x43, 0x44, 0x43, 0x44),
        );

        const prefixed = new Uint8Array(3 + payload.byteLength);
        prefixed.set([0xff, 0xff, 0xff], 0);
        prefixed.set(payload, 3);
        expect(decompressLZW(new DataView(prefixed.buffer), 3, payload.byteLength)).toEqual(
            Uint8Array.of(0x41, 0x42, 0x43, 0x44, 0x43, 0x44),
        );
    });

    it('stops before reading a trailing 11-bit code when only 10 bits remain across byte boundary', () => {
        // 256 x 9-bit 0x41 codes -> freeEntry=512 (numBits=10)
        // 512 x 10-bit 0x41 codes -> freeEntry=1024 (numBits=11)
        // 2 x 11-bit 0x41 codes -> 7446 bits consumed (nextBit=6, 2 bits left in current byte)
        // Append 10 zero bits (932 bytes total: offset=931 < 932, remaining=10 < 11).
        const bits: number[] = [];
        const pushCode = (code: number, width: number) => {
            for (let b = 0; b < width; b++) bits.push((code >> b) & 1);
        };
        for (let i = 0; i < 256; i++) pushCode(0x41, 9);
        for (let i = 0; i < 512; i++) pushCode(0x41, 10);
        for (let i = 0; i < 2; i++) pushCode(0x41, 11);
        for (let b = 0; b < 10; b++) bits.push(0);

        const bytes = new Uint8Array(Math.ceil(bits.length / 8));
        for (let i = 0; i < bits.length; i++) {
            if (bits[i]) bytes[i >> 3]! |= 1 << (i & 7);
        }
        const out = decompressLZW(new DataView(bytes.buffer), 0, bytes.byteLength);
        expect(out).toHaveLength(770);
        expect(out.every((value) => value === 0x41)).toBe(true);
    });
});
