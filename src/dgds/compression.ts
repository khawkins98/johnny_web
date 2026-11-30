import { decompressRLE } from './compression/rle.ts';
import { decompressLZW } from './compression/lzw.ts';
import { assertDecompressedLimit, DEFAULT_MAX_DECOMPRESSED_BYTES } from './compression/limits.ts';

export { DEFAULT_MAX_DECOMPRESSED_BYTES };

const COMPRESSION_NONE = 0;
const COMPRESSION_RLE = 1;
const COMPRESSION_LZW = 2;

export const decompress = (
    type: number,
    data: DataView,
    offset: number,
    length: number,
    maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES,
): Uint8Array<ArrayBuffer> => {
    assertDecompressedLimit(0, maxOutputBytes, 'Compression');
    switch (type) {
        case COMPRESSION_NONE: {
            if (offset < 0 || length <= 0 || offset >= data.byteLength) {
                return new Uint8Array(0);
            }
            const available = Math.min(length, data.byteLength - offset);
            assertDecompressedLimit(available, maxOutputBytes, 'Uncompressed');
            return new Uint8Array(data.buffer, data.byteOffset + offset, available).slice();
        }
        case COMPRESSION_RLE:
            return decompressRLE(data, offset, length, maxOutputBytes);
        case COMPRESSION_LZW:
            return decompressLZW(data, offset, length, maxOutputBytes);
        default:
            throw new RangeError(`Unsupported compression type: ${type}`);
    }
};
