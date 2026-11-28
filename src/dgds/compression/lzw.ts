/**
 * LZW decompressor for DGDS resource data.
 *
 * This is a variant of LZW used by the DGDS engine. Key notes:
 *  - Code 256 is the clear/reset signal (not end-of-data).
 *  - Initial freeEntry is 257; after a reset, oldCode is cleared so the first
 *    post-reset literal re-establishes the root before writing codeTable[257]
 *    (equivalent for valid DGDS streams without exposing a stale oldCode).
 *  - NOTE: The entire decompression loop is wrapped in a try/catch. Any error returns
 *    partial (possibly corrupt) pixel data silently — callers have no way to detect truncation.
 *  - getBits reads across byte boundaries using a running current byte + nextBit cursor.
 */
interface CodeEntry {
    prefix: number;
    append: number;
}

const getBits = (
    data: DataView,
    offset: number,
    numBits: number,
    current: number,
    nextBit: number,
    endOffset: number,
) => {
    let value = 0,
        innerOffset = 0;
    if (numBits === 0) {
        return { value: 0, innerOffset: 0, c: current, nb: nextBit };
    }
    for (let b = 0; b < numBits; b++) {
        if ((current & (1 << nextBit)) !== 0) {
            value += 1 << b;
        }
        nextBit++;
        if (nextBit > 7) {
            if (offset + innerOffset >= endOffset) {
                current = 0;
            } else {
                current = data.getUint8(offset + innerOffset);
                innerOffset++;
            }
            nextBit = 0;
        }
    }
    return { value, innerOffset, c: current, nb: nextBit };
};

export const decompressLZW = (data: DataView, offset: number, length: number): number[] => {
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

    const first = getBits(data, offset, numBits, current, nextBit, endOffset);
    let oldCode = first.value;
    nextBit = first.nb;
    current = first.c;
    offset += first.innerOffset;
    let lastByte = 0;

    if (oldCode === 256) {
        oldCode = -1;
    } else if (oldCode > 256) {
        return pdata;
    } else {
        lastByte = oldCode;
        pdata.push(oldCode);
    }

    try {
        while (offset < endOffset) {
            const { value, innerOffset, c, nb } = getBits(data, offset, numBits, current, nextBit, endOffset);
            const newCode = value;
            nextBit = nb;
            current = c;
            offset += innerOffset;
            bitPos += numBits;
            if (newCode === 256) {
                const numBits3 = numBits << 3;
                const numSkip = numBits3 - ((bitPos - 1) % numBits3) - 1;
                const skipped = getBits(data, offset, numSkip, current, nextBit, endOffset);
                nextBit = skipped.nb;
                current = skipped.c;
                offset += skipped.innerOffset;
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
    } catch (error) {
        console.error(error);
    }
    return pdata;
};
