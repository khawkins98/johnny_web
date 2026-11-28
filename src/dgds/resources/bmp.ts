/**
 * BMP sprite sheet resource parser.
 *
 * BMP files contain one or more indexed-color images packed as 4-bit nibbles (2 pixels per byte).
 * The INF block lists per-image widths then heights. The BIN block contains the compressed pixel
 * data for all images concatenated.
 */
import { getString } from '../utils/string.ts';
import { decompress } from '../compression.ts';
import { PALETTE } from '../palette.ts';
import type { PaletteColor } from '../palette.ts';
import type { ResourceEntry } from '../resource.ts';

export interface SpriteImage {
    width: number;
    height: number;
    pixels: PaletteColor[];
    buffer: number[];
}

export interface LoadedBmpResource {
    name: string;
    type: string;
    width: number;
    height: number;
    numImages: number;
    images: SpriteImage[];
}

export const loadBMPResourceEntry = (entry: ResourceEntry): LoadedBmpResource => {
    let offset = 0;
    const type = getString(entry.data, offset, 3);
    if (type !== 'BMP') {
        throw `Invalid Type ${type}: expecting header type BMP`;
    }
    const width = entry.data.getUint16(offset + 4, true);
    const height = entry.data.getUint16(offset + 6, true);
    offset += 8;

    let block = getString(entry.data, offset, 3);
    if (block !== 'INF') {
        throw `Invalid Type ${block}: expecting block type INF`;
    }
    const numImages = entry.data.getUint16(offset + 8, true);
    offset += 10;

    const images: SpriteImage[] = [];
    for (let i = 0; i < numImages; i += 1) {
        const w = entry.data.getUint16(offset, true);
        offset += 2;
        images.push({ width: w, height: 0, pixels: [], buffer: [] });
    }
    for (let i = 0; i < numImages; i += 1) {
        const h = entry.data.getUint16(offset, true);
        offset += 2;
        images[i]!.height = h;
    }
    block = getString(entry.data, offset, 3);
    if (block !== 'BIN') {
        throw `Invalid Type ${block}: expecting block type BIN`;
    }
    let blockSize = entry.data.getUint32(offset + 4, true);
    const compressionType = entry.data.getUint8(offset + 8);
    /* const uncompressedSize = */ entry.data.getUint32(offset + 9, true);
    offset += 13;
    blockSize -= 5; // take type and size out of the block
    const compressedData = new DataView(entry.buffer.slice(offset, offset + blockSize));
    const data = decompress(compressionType, compressedData, 0, compressedData.byteLength);
    let dataIndex = 0;
    let pixelIndex = 0;
    for (let i = 0; i < numImages; i += 1) {
        const image = images[i]!;
        for (let h = 0; h < image.height; h += 1) {
            for (let w = 0; w < image.width; w += 1) {
                let c = data[dataIndex] ?? 0;
                if (pixelIndex % 2 === 0) {
                    c >>= 4;
                } else {
                    c &= 0x0f;
                    dataIndex += 1;
                }
                const pal = PALETTE[c] ?? PALETTE[0]!;
                image.buffer[w + image.width * h] = c;
                image.pixels[w + image.width * h] = {
                    index: c,
                    a: pal.a,
                    r: pal.r,
                    g: pal.g,
                    b: pal.b,
                };
                pixelIndex += 1;
            }
        }
    }

    return {
        name: entry.name,
        type,
        width,
        height,
        numImages,
        images,
    };
};
