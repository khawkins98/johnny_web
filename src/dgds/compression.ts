import { decompressRLE } from './compression/rle.ts';
import { decompressLZW } from './compression/lzw.ts';

type DecompressCallback = (data: DataView, offset: number, length: number) => number[];

interface CompressionSpec {
    readonly index: number;
    readonly type: string;
    readonly callback: DecompressCallback | null;
}

const CompressionType: readonly CompressionSpec[] = [
    { index: 0, type: 'None', callback: null },
    { index: 1, type: 'RLE', callback: decompressRLE },
    { index: 2, type: 'LZW', callback: decompressLZW },
];

export const decompress = (type: number, data: DataView, offset: number, length: number): number[] => {
    if (!type) {
        if (offset < 0 || length <= 0 || offset >= data.byteLength) {
            return [];
        }
        const available = Math.min(length, data.byteLength - offset);
        return Array.from(new Uint8Array(data.buffer, data.byteOffset + offset, available));
    }
    const spec = CompressionType[type];
    if (!spec?.callback) {
        throw new RangeError(`Unsupported compression type: ${type}`);
    }
    return spec.callback(data, offset, length);
};
