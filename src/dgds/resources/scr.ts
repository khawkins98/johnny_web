/**
 * SCR (background screen) resource parser.
 */
import { getString } from '../utils/string.ts';
import { decompress } from '../compression.ts';
import { PALETTE } from '../palette.ts';
import type { ResourceEntry } from '../resource.ts';
import type { SpriteImage } from './bmp.ts';

export interface LoadedScrResource {
    name: string;
    type: string;
    totalSize: number;
    flags: number;
    width: number;
    height: number;
    numImages: number;
    images: SpriteImage[];
}

export const loadSCRResourceEntry = (entry: ResourceEntry): LoadedScrResource => {
    let offset = 0;
    const type = getString(entry.data, offset, 3);
    if (type !== 'SCR') {
        throw `Invalid Type ${type}: expecting header type SCR`;
    }
    const totalSize = entry.data.getUint16(offset + 4, true);
    const flags = entry.data.getUint16(offset + 6, true);
    offset += 8;

    let block = getString(entry.data, offset, 3);
    if (block !== 'DIM') {
        throw `Invalid Type ${block}: expecting block type DIM`;
    }
    let blockSize = entry.data.getUint32(offset + 4, true);
    const width = entry.data.getUint16(offset + 8, true);
    const height = entry.data.getUint16(offset + 10, true);
    offset += 12;

    block = getString(entry.data, offset, 3);
    if (block !== 'BIN') {
        throw `Invalid Type ${block}: expecting block type BIN`;
    }
    blockSize = entry.data.getUint32(offset + 4, true);
    const compressionType = entry.data.getUint8(offset + 8);
    /* const uncompressedSize = */ entry.data.getUint32(offset + 9, true);
    offset += 13;
    blockSize -= 5; // take type and size out of the block

    const compressedData = new DataView(entry.buffer.slice(offset, offset + blockSize));
    const data = decompress(compressionType, compressedData, 0, compressedData.byteLength);

    const numImages = 1;
    const image: SpriteImage = {
        width,
        height,
        buffer: [],
        pixels: [],
    };
    const images: SpriteImage[] = [image];
    let dataIndex = 0;
    let pixelIndex = 0;
    for (let h = 0; h < height; h += 1) {
        for (let w = 0; w < width; w += 1) {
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
                a: 255,
                r: pal.r,
                g: pal.g,
                b: pal.b,
            };
            pixelIndex += 1;
        }
    }

    return {
        name: entry.name,
        type,
        totalSize,
        flags,
        width,
        height,
        numImages,
        images,
    };
};
