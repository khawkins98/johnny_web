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

interface CodeEntry {
    prefix: number;
    append: number;
}

export const decompressLZW = (
    data: DataView,
    offset: number,
    length: number,
    maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES,
): number[] => {
    assertValidDecompressionLimit(maxOutputBytes, 'LZW');
    const pdata: number[] = [];
    if (offset < 0 || length <= 0 || offset >= data.byteLength) {
        return pdata;
    }
    const endOffset = Math.min(data.byteLength, offset + length);
    const decodeStack: number[] = [];
    const codeTable: CodeEntry[] = [];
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
        return pdata;
    } else {
        assertDecompressedLimit(pdata.length + 1, maxOutputBytes, 'LZW');
        lastByte = oldCode;
        pdata.push(oldCode);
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
            codeTable.length = 0;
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
                if (code > 4095 || stackIndex >= 4096) {
                    break;
                }
                const entry = codeTable[code];
                if (!entry) {
                    break;
                }
                decodeStack[stackIndex] = entry.append;
                stackIndex++;
                code = entry.prefix;
            }
            if (code >= 256 || code < 0 || stackIndex >= 4096) {
                stackIndex = 0;
                break;
            }
            decodeStack[stackIndex] = code;
            stackIndex++;
            lastByte = code;
            assertDecompressedLimit(pdata.length + stackIndex, maxOutputBytes, 'LZW');
            while (stackIndex > 0) {
                stackIndex--;
                pdata.push(decodeStack[stackIndex]!);
            }
            if (oldCode >= 0 && freeEntry < 4096) {
                codeTable[freeEntry] = {
                    prefix: oldCode,
                    append: lastByte,
                };
                freeEntry++;
                if (freeEntry >= 1 << numBits && numBits < 12) {
                    numBits++;
                    bitPos = 0;
                }
            }
            oldCode = newCode;
        }
    }
    return pdata;
};
