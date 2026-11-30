/**
 * LZW decompressor for DGDS resource data.
 *
 * This is a variant of LZW used by the DGDS engine. Key notes:
 *  - Code 256 is the clear/reset signal (not end-of-data).
 *  - Initial freeEntry is 257; after a reset, oldCode is cleared so the first
 *    post-reset literal re-establishes the root before writing codeTable[257]
 *    (equivalent for valid DGDS streams without exposing a stale oldCode).
 *  - All reads and dictionary/stack indices are bounds-checked so truncated or
 *    corrupt streams terminate cleanly without throwing.
 *  - readBits reads across byte boundaries using a running current byte + nextBit cursor.
 */
import { assertDecompressedLimit, assertValidDecompressionLimit, DEFAULT_MAX_DECOMPRESSED_BYTES } from './limits.ts';

export const decompressLZW = (
    data: DataView,
    offset: number,
    length: number,
    maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES,
): Uint8Array<ArrayBuffer> => {
    assertValidDecompressionLimit(maxOutputBytes, 'LZW');
    if (offset < 0 || length <= 0 || offset >= data.byteLength) {
        return new Uint8Array(0);
    }
    const endOffset = Math.min(data.byteLength, offset + length);
    const decodeStack = new Uint8Array(4096);
    const prefixes = new Uint16Array(4096);
    const suffixes = new Uint8Array(4096);
    let output = new Uint8Array(Math.min(maxOutputBytes, 2 * (endOffset - offset)));
    let outLen = 0;
    const ensureCapacity = (required: number) => {
        assertDecompressedLimit(required, maxOutputBytes, 'LZW');
        if (required <= output.length) return;
        const next = new Uint8Array(Math.min(maxOutputBytes, Math.max(required, output.length * 2)));
        next.set(output);
        output = next;
    };
    let numBits = 9;
    let freeEntry = 257;
    let nextBit = 0,
        stackIndex = 0,
        bitPos = 0;

    let current = data.getUint8(offset++);

    const readBits = (count: number): number => {
        if (count === 0) {
            return 0;
        }
        let value = 0;
        for (let b = 0; b < count; b++) {
            if ((current & (1 << nextBit)) !== 0) {
                value += 1 << b;
            }
            nextBit++;
            if (nextBit > 7) {
                if (offset >= endOffset) {
                    current = 0;
                } else {
                    current = data.getUint8(offset);
                    offset++;
                }
                nextBit = 0;
            }
        }
        return value;
    };

    let oldCode = readBits(numBits);
    let lastByte = 0;

    if (oldCode === 256) {
        oldCode = -1;
    } else if (oldCode > 256) {
        return new Uint8Array(0);
    } else {
        ensureCapacity(1);
        lastByte = oldCode;
        output[outLen++] = oldCode;
    }

    while (offset < endOffset && (endOffset - offset) * 8 + (8 - nextBit) >= numBits) {
        const newCode = readBits(numBits);
        bitPos += numBits;
        if (newCode === 256) {
            const numBits3 = numBits << 3;
            const numSkip = numBits3 - ((bitPos - 1) % numBits3) - 1;
            readBits(numSkip);
            numBits = 9;
            freeEntry = 257;
            oldCode = -1;
            lastByte = 0;
            bitPos = 0;
        } else {
            let code = newCode;
            if (code >= freeEntry) {
                if (code > freeEntry || oldCode < 0 || stackIndex >= 4096) {
                    break;
                }
                decodeStack[stackIndex] = lastByte;
                stackIndex++;
                code = oldCode;
            }
            while (code >= 256) {
                // freeEntry bounds the current dictionary, including after a clear.
                if (code === 256 || code >= freeEntry || stackIndex >= 4096) {
                    break;
                }
                decodeStack[stackIndex] = suffixes[code]!;
                stackIndex++;
                code = prefixes[code]!;
            }
            if (code >= 256 || code < 0 || stackIndex >= 4096) {
                stackIndex = 0;
                break;
            }
            decodeStack[stackIndex] = code;
            stackIndex++;
            lastByte = code;
            ensureCapacity(outLen + stackIndex);
            while (stackIndex > 0) {
                stackIndex--;
                output[outLen++] = decodeStack[stackIndex]!;
            }
            if (oldCode >= 0 && freeEntry < 4096) {
                prefixes[freeEntry] = oldCode;
                suffixes[freeEntry] = lastByte;
                freeEntry++;
                if (freeEntry >= 1 << numBits && numBits < 12) {
                    numBits++;
                    bitPos = 0;
                }
            }
            oldCode = newCode;
        }
    }
    return outLen === output.length ? output : output.slice(0, outLen);
};
