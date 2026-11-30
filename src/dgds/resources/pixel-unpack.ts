import { DEFAULT_MAX_DECOMPRESSED_BYTES } from '../compression.ts';
import type { PaletteColor } from '../palette.ts';
import type { SpriteImage } from './bmp.ts';

export const MAX_TOTAL_IMAGE_PIXELS = 4 * 1024 * 1024;

export const resolvePixelDecompressionLimit = (
    compressionType: number,
    blockSize: number,
    uncompressedSize: number,
    totalPixels: number,
    resourceName: string,
): number => {
    if (totalPixels > MAX_TOTAL_IMAGE_PIXELS) {
        throw new RangeError(
            `Image pixel count ${totalPixels} exceeds limit of ${MAX_TOTAL_IMAGE_PIXELS} pixels in ${resourceName}`,
        );
    }
    const requiredBytes = Math.ceil(totalPixels / 2);
    if (
        requiredBytes > DEFAULT_MAX_DECOMPRESSED_BYTES ||
        uncompressedSize > DEFAULT_MAX_DECOMPRESSED_BYTES ||
        blockSize > DEFAULT_MAX_DECOMPRESSED_BYTES
    ) {
        throw new RangeError(
            `Image buffer size exceeds limit of ${DEFAULT_MAX_DECOMPRESSED_BYTES} bytes in ${resourceName}`,
        );
    }
    return compressionType === 0 ? DEFAULT_MAX_DECOMPRESSED_BYTES : Math.max(uncompressedSize, requiredBytes);
};

export const unpack4BitImages = (
    data: readonly number[],
    images: readonly SpriteImage[],
    palette: readonly PaletteColor[],
    resourceName?: string,
): void => {
    let totalPixels = 0;
    for (let i = 0; i < images.length; i += 1) {
        const image = images[i]!;
        totalPixels += image.width * image.height;
    }
    if (totalPixels > MAX_TOTAL_IMAGE_PIXELS) {
        throw new RangeError(
            `Image pixel count ${totalPixels} exceeds limit of ${MAX_TOTAL_IMAGE_PIXELS} pixels${resourceName ? ` in ${resourceName}` : ''}`,
        );
    }
    const requiredBytes = Math.ceil(totalPixels / 2);
    if (data.length < requiredBytes) {
        throw new RangeError(
            `Truncated pixel data${resourceName ? ` for ${resourceName}` : ''}: decoded ${data.length} bytes, need ${requiredBytes} for ${totalPixels} pixels`,
        );
    }
    const fallback = palette[0]!;
    let dataIndex = 0;
    let pixelIndex = 0;
    for (let i = 0; i < images.length; i += 1) {
        const image = images[i]!;
        const total = image.width * image.height;
        image.buffer.length = total;
        image.pixels.length = total;
        let outIndex = 0;
        for (let h = 0; h < image.height; h += 1) {
            for (let w = 0; w < image.width; w += 1) {
                let c = data[dataIndex] ?? 0;
                if (pixelIndex % 2 === 0) {
                    c >>= 4;
                } else {
                    c &= 0x0f;
                    dataIndex += 1;
                }
                image.buffer[outIndex] = c;
                image.pixels[outIndex] = palette[c] ?? fallback;
                outIndex += 1;
                pixelIndex += 1;
            }
        }
    }
};
