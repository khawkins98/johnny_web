import { assertDecompressedLimit, assertValidDecompressionLimit, DEFAULT_MAX_DECOMPRESSED_BYTES } from './limits.ts';

export const decompressRLE = (
    data: DataView,
    offset: number,
    length: number,
    maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES,
): number[] => {
    assertValidDecompressionLimit(maxOutputBytes, 'RLE');
    const pdata: number[] = [];
    if (offset < 0 || length <= 0 || offset >= data.byteLength) {
        return pdata;
    }
    const endOffset = Math.min(data.byteLength, offset + length);
    while (offset < endOffset) {
        const control = data.getUint8(offset);
        offset += 1;
        if ((control & 0x80) === 0x80) {
            const len = control & 0x7f;
            if (offset >= endOffset) {
                break;
            }
            const value = data.getUint8(offset);
            offset += 1;
            assertDecompressedLimit(pdata.length + len, maxOutputBytes, 'RLE');
            for (let i = 0; i < len; i += 1) {
                pdata.push(value);
            }
        } else {
            const runLen = Math.min(control, endOffset - offset);
            assertDecompressedLimit(pdata.length + runLen, maxOutputBytes, 'RLE');
            for (let i = 0; i < runLen; i += 1) {
                pdata.push(data.getUint8(offset));
                offset += 1;
            }
            if (runLen < control) {
                break;
            }
        }
    }
    return pdata;
};
