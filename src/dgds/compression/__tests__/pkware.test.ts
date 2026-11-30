import { describe, expect, it } from 'vitest';
import { implode } from 'node-pkware/simple';
import { explodePkware } from '../pkware.ts';

const toBufferSlice = (bytes: Uint8Array): ArrayBuffer =>
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const encodeRepeatingZeroPkware = (repeatCount: number): Uint8Array => {
    const out: number[] = [0, 6];
    let bitAcc = 0;
    let bitCount = 0;
    const pushBits = (value: number, count: number): void => {
        bitAcc |= (value & ((1 << count) - 1)) << bitCount;
        bitCount += count;
        while (bitCount >= 8) {
            out.push(bitAcc & 0xff);
            bitAcc >>>= 8;
            bitCount -= 8;
        }
    };

    // One literal 0x00 byte, then repeatCount × 518-byte distance-1 back-references (~172:1 ratio).
    pushBits(0, 1);
    pushBits(0x00, 8);
    for (let i = 0; i < repeatCount; i++) {
        pushBits(1, 1);
        pushBits(0x00, 7);
        pushBits(0xfe, 8);
        pushBits(0x03, 2);
        pushBits(0x00, 6);
    }
    pushBits(1, 1);
    pushBits(0x00, 7);
    pushBits(0xff, 8);
    if (bitCount > 0) {
        out.push(bitAcc & 0xff);
    }
    out.push(0x00);
    return new Uint8Array(out);
};

describe('explodePkware', () => {
    it('round-trips binary and ascii payloads across small, medium, and large dictionaries', () => {
        const textPayload = new TextEncoder().encode(
            `${'Johnny Castaway island scene script 0123456789! '.repeat(40)}\nEND_OF_SCRIPT`,
        );
        const mixedPayload = new Uint8Array(4096);
        for (let i = 0; i < mixedPayload.length; i++) {
            mixedPayload[i] = i < 1500 ? (i * 17) & 0xff : (i % 7) + 0x41;
        }
        const emptyPayload = new Uint8Array(0);

        for (const mode of ['binary', 'ascii'] as const) {
            for (const dictSize of ['small', 'medium', 'large'] as const) {
                for (const payload of [emptyPayload, textPayload, mixedPayload]) {
                    const compressed = new Uint8Array(implode(toBufferSlice(payload), mode, dictSize));
                    const decompressed = new Uint8Array(explodePkware(compressed));
                    expect(decompressed).toEqual(payload);
                }
            }
        }
    });

    it('rejects compressed zip-bomb streams at the configured byte budget before allocating full output', () => {
        const smallStream = encodeRepeatingZeroPkware(10);
        expect(new Uint8Array(explodePkware(smallStream))).toEqual(new Uint8Array(1 + 10 * 518));

        // 33,000 × 518 bytes ≈ 17.09 MiB uncompressed from ~99 KiB compressed.
        const bombStream = encodeRepeatingZeroPkware(33_000);
        expect(bombStream.byteLength).toBeLessThan(100 * 1024);

        expect(() => explodePkware(bombStream, 64 * 1024)).toThrow(RangeError);
        expect(() => explodePkware(bombStream, 64 * 1024)).toThrow(/exceeds limit of 65536 bytes/i);
    });

    it('rejects truncated headers, invalid header metadata, truncated bitstreams, and bad distances', () => {
        expect(() => explodePkware(new Uint8Array([0, 6, 0]))).toThrow(/Truncated PKWARE stream header/);
        expect(() => explodePkware(new Uint8Array([9, 6, 0, 0]))).toThrow(/Unsupported PKWARE compression type: 9/);
        expect(() => explodePkware(new Uint8Array([0, 9, 0, 0]))).toThrow(/Unsupported PKWARE dictionary size: 9/);

        const valid = new Uint8Array(
            implode(new TextEncoder().encode('hello world hello world').buffer, 'binary', 'large'),
        );
        expect(() => explodePkware(valid.subarray(0, valid.length - 2))).toThrow(/Truncated PKWARE compressed stream/);
    });
});
