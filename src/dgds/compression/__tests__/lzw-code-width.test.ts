import { describe, expect, it } from 'vitest';
import { decompressLZW } from '../lzw.ts';

/**
 * Packs literals and dictionary codes, optionally with clear codes, and returns the expected output
 * alongside. Padding after a clear code is all ones, so a wrong skip length changes the output.
 */
const encode = (codeCount: number, clearBefore: readonly number[] = []) => {
    const bytes: number[] = [];
    const expected: number[] = [];
    const widths = new Set<number>();
    const spans = new Set<number>();
    let bit = 0;
    const push = (code: number, count: number) => {
        spans.add(((bit + count - 1) >> 3) - (bit >> 3) + 1);
        for (let b = 0; b < count; b++, bit++)
            bytes[bit >> 3] = (bytes[bit >> 3] ?? 0) | (((code >> b) & 1) << (bit & 7));
    };

    let table: number[][] = [];
    let previous: number[] | null = null;
    let width = 9;
    let blockBits = 0;
    for (let i = 0; i < codeCount; i++) {
        if (clearBefore.includes(i)) {
            push(256, width);
            blockBits += width;
            widths.add(width);
            while (blockBits % (width * 8) !== 0) {
                push(1, 1);
                blockBits++;
            }
            table = [];
            previous = null;
            width = 9;
            blockBits = 0;
        }
        // Every third code is the newest dictionary entry, whose high bits exercise the full width.
        const useEntry = i % 3 === 2 && table.length > 0;
        const text: number[] = useEntry ? table.at(-1)! : [(i * 7) & 0xff];
        push(useEntry ? 256 + table.length : text[0]!, width);
        // The decoder does not count the stream's first code towards the clear-code block.
        if (i > 0) blockBits += width;
        expected.push(...text);
        if (previous && 257 + table.length < 4096) {
            table.push([...previous, text[0]!]);
            if (257 + table.length >= 1 << width && width < 12) {
                width++;
                blockBits = 0;
            }
        }
        previous = text;
    }
    return { packed: Uint8Array.from(bytes), expected: Uint8Array.from(expected), widths, spans };
};

describe('decompressLZW code widths', () => {
    it('decodes literal and dictionary codes from 9 to 12 bits, including ones spanning three bytes', () => {
        const { packed, expected, spans } = encode(6000);
        expect(spans).toContain(3);
        expect(decompressLZW(new DataView(packed.buffer), 0, packed.length)).toEqual(expected);
    });

    it('skips clear-code padding at every code width', () => {
        const { packed, expected, widths } = encode(5000, [100, 500, 1500, 4500]);
        expect([...widths].sort((a, b) => a - b)).toEqual([9, 10, 11, 12]);
        expect(decompressLZW(new DataView(packed.buffer), 0, packed.length)).toEqual(expected);
    });

    it('handles repeated clear codes at one width, including one that ends its block exactly', () => {
        const { packed, expected } = encode(60, [10, 20, 27]);
        expect(decompressLZW(new DataView(packed.buffer), 0, packed.length)).toEqual(expected);
    });

    it('reads only its own bytes when the stream sits inside a larger buffer', () => {
        const { packed, expected } = encode(1500);
        const buffer = new Uint8Array(packed.length + 12).fill(0xff);
        // Zeros after the stream would decode as extra output if the reader ran past its end.
        buffer.fill(0, 7);
        buffer.set(packed, 7);
        expect(decompressLZW(new DataView(buffer.buffer, 3), 4, packed.length)).toEqual(expected);
    });
});
