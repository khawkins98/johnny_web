import { assertDecompressedLimit, assertValidDecompressionLimit, DEFAULT_MAX_DECOMPRESSED_BYTES } from './limits.ts';

export const decompressRLE = (
    data: DataView,
    offset: number,
    length: number,
    maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES,
): Uint8Array<ArrayBuffer> => {
    assertValidDecompressionLimit(maxOutputBytes, 'RLE');
    if (offset < 0 || length <= 0 || offset >= data.byteLength) {
        return new Uint8Array(0);
    }
    const endOffset = Math.min(data.byteLength, offset + length);
    let output = new Uint8Array(Math.min(maxOutputBytes, (endOffset - offset) * 2));
    let outLen = 0;
    const ensureCapacity = (length: number) => {
        assertDecompressedLimit(outLen + length, maxOutputBytes, 'RLE');
        const required = outLen + Math.ceil(length);
        if (required <= output.length) return;
        const next = new Uint8Array(Math.max(required, Math.min(maxOutputBytes, output.length * 2)));
        next.set(output);
        output = next;
    };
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
            ensureCapacity(len);
            output.fill(value, outLen, outLen + len);
            outLen += len;
        } else {
            const runLen = Math.min(control, endOffset - offset);
            ensureCapacity(runLen);
            for (let i = 0; i < runLen; i += 1) {
                output[outLen++] = data.getUint8(offset);
                offset += 1;
            }
            if (runLen < control) {
                break;
            }
        }
    }
    return outLen === output.length ? output : output.slice(0, outLen);
};
