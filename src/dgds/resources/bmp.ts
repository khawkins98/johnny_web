/**
 * BMP sprite sheet resource parser.
 *
 * BMP files contain one or more indexed-color images packed as 4-bit nibbles (2 pixels per byte).
 * The INF block lists per-image widths then heights. The BIN block contains the compressed pixel
 * data for all images concatenated.
 *
 * NOTE: 4-bit pixel unpacking lives in `pixel-unpack.ts`: even pixelIndex reads the high
 * nibble (`>> 4`); odd reads the low nibble (`& 0x0f`).
 */
import { getString } from '../utils/string.ts';
import { decompress } from '../compression.ts';
import { INDEXED_PALETTE_COLORS } from '../palette.ts';
import type { PaletteColor } from '../palette.ts';
import type { ResourceEntry } from '../resource.ts';
import { resolvePixelDecompressionLimit, unpack4BitImages } from './pixel-unpack.ts';

export interface SpriteImage {
    readonly width: number;
    readonly height: number;
    readonly buffer: Uint8Array;
    readonly palette: readonly PaletteColor[];
    /** Legacy color-array view. Rasterizers use buffer and palette directly. */
    readonly pixels: readonly PaletteColor[];
}

export interface LoadedBmpResource {
    name: string;
    type: string;
    width: number;
    height: number;
    numImages: number;
    readonly images: readonly SpriteImage[];
}

export const loadBMPResourceEntry = (entry: ResourceEntry): LoadedBmpResource => {
    let offset = 0;
    const type = getString(entry.data, offset, 3);
    if (type !== 'BMP') {
        throw new Error(`Invalid Type ${type}: expecting header type BMP`);
    }
    // info does not seem to be used - also has weird values
    const width = entry.data.getUint16(offset + 4, true);
    const height = entry.data.getUint16(offset + 6, true);
    offset += 8;

    let block = getString(entry.data, offset, 3);
    if (block !== 'INF') {
        throw new Error(`Invalid Type ${block}: expecting block type INF`);
    }
    const numImages = entry.data.getUint16(offset + 8, true);
    offset += 10;

    // get width value for all images
    const dimensions: { width: number; height: number }[] = [];
    for (let i = 0; i < numImages; i += 1) {
        const w = entry.data.getUint16(offset, true);
        offset += 2;
        dimensions.push({ width: w, height: 0 });
    }
    // get height value for all images
    let totalPixels = 0;
    for (let i = 0; i < numImages; i += 1) {
        const h = entry.data.getUint16(offset, true);
        offset += 2;
        const image = dimensions[i]!;
        if (image.width <= 0 || h <= 0) {
            throw new RangeError(`Invalid BMP frame ${i} dimensions ${image.width}x${h} in ${entry.name}`);
        }
        image.height = h;
        totalPixels += image.width * h;
    }
    block = getString(entry.data, offset, 3);
    if (block !== 'BIN') {
        throw new Error(`Invalid Type ${block}: expecting block type BIN`);
    }
    let blockSize = entry.data.getUint32(offset + 4, true);
    const compressionType = entry.data.getUint8(offset + 8);
    const uncompressedSize = entry.data.getUint32(offset + 9, true);
    offset += 13;
    if (blockSize < 5) {
        throw new RangeError(`Invalid BIN block size ${blockSize} in ${entry.name}`);
    }
    blockSize -= 5; // take type and size out of the block
    const maxOutputBytes = resolvePixelDecompressionLimit(
        compressionType,
        blockSize,
        uncompressedSize,
        totalPixels,
        entry.name,
    );
    const data = decompress(compressionType, entry.data, offset, blockSize, maxOutputBytes);
    const images = unpack4BitImages(data, dimensions, INDEXED_PALETTE_COLORS, entry.name);

    return {
        name: entry.name,
        type,
        width,
        height,
        numImages,
        images,
    };
};
