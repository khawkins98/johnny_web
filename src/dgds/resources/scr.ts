/**
 * SCR (background screen) resource parser.
 *
 * SCR files contain a single full-screen indexed-color image, packed identically to BMP:
 * 4-bit nibbles, 2 pixels per byte, decompressed before unpacking.
 *
 * PERF: Each pixel is stored as a plain JS object `{index, a, r, g, b}` for parity with
 * existing consumers and goldens.
 *
 * NOTE: The DIM block reports the image dimensions. The top-level SCR header's `totalSize` and `flags`
 * fields appear to be unused / unreliable ("weird values" per BMP comment in sibling file).
 *
 * NOTE: `PALETTE` is hardcoded in `palette.ts` rather than loaded from the PAL resource; see
 * `src/dgds/palette.ts` for palette semantics.
 */
import { getString } from '../utils/string.ts';
import { decompress } from '../compression.ts';
import { OPAQUE_INDEXED_PALETTE_COLORS } from '../palette.ts';
import type { ResourceEntry } from '../resource.ts';
import type { SpriteImage } from './bmp.ts';
import { resolvePixelDecompressionLimit, unpack4BitImages } from './pixel-unpack.ts';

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
        throw new Error(`Invalid Type ${type}: expecting header type SCR`);
    }
    // info does not seem to be used - also has weird values
    const totalSize = entry.data.getUint16(offset + 4, true);
    const flags = entry.data.getUint16(offset + 6, true);
    offset += 8;

    let block = getString(entry.data, offset, 3);
    if (block !== 'DIM') {
        throw new Error(`Invalid Type ${block}: expecting block type DIM`);
    }
    const width = entry.data.getUint16(offset + 8, true);
    const height = entry.data.getUint16(offset + 10, true);
    if (width <= 0 || height <= 0) {
        throw new RangeError(`Invalid SCR dimensions ${width}x${height} in ${entry.name}`);
    }
    offset += 12;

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
        width * height,
        entry.name,
    );

    const data = decompress(compressionType, entry.data, offset, blockSize, maxOutputBytes);

    const numImages = 1;
    const image: SpriteImage = {
        width,
        height,
        buffer: [],
        pixels: [],
    };
    const images: SpriteImage[] = [image];
    // A screen is copied opaque. PALETTE[0].a = 0 is the sprite colour key
    // (BMPs blit with a mask that drops index 0); the original copies a whole
    // screen as is, so index 0 here is the colour (168,0,168). The day
    // OCEAN0x.SCR cloud reflections are drawn in it.
    unpack4BitImages(data, images, OPAQUE_INDEXED_PALETTE_COLORS, entry.name);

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
