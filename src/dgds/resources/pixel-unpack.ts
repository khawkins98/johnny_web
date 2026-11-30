import { DEFAULT_MAX_DECOMPRESSED_BYTES } from '../compression.ts';
import type { PaletteColor } from '../palette.ts';
import type { SpriteImage } from './bmp.ts';

interface SpriteDimensions {
    readonly width: number;
    readonly height: number;
}

export type SpriteImageLike = SpriteDimensions &
    (Pick<SpriteImage, 'buffer' | 'palette'> | { readonly pixels: readonly PaletteColor[] });

/** Select the pixel representation once before traversing an image. */
export const spritePixelReader = (image: SpriteImageLike): ((index: number) => PaletteColor | undefined) => {
    if ('palette' in image) {
        const { buffer, palette } = image;
        return (index) => {
            const color = buffer[index];
            return color === undefined ? undefined : (palette[color] ?? palette[0]);
        };
    }
    const { pixels } = image;
    return (index) => pixels?.[index];
};

export const hasOpaquePixel = (image: SpriteImageLike): boolean => {
    if ('palette' in image) {
        const { buffer, palette } = image;
        return buffer.some((index) => ((palette[index] ?? palette[0])?.a ?? 0) > 0);
    }
    return image.pixels?.some((pixel) => (pixel?.a ?? 0) > 0) ?? false;
};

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
    data: ArrayLike<number>,
    dimensions: readonly SpriteDimensions[],
    palette: readonly PaletteColor[],
    resourceName?: string,
): readonly SpriteImage[] => {
    let totalPixels = 0;
    for (const image of dimensions) {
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
    const indices = new Uint8Array(totalPixels);
    for (let i = 0, p = 0; p < totalPixels; i++, p += 2) {
        const byte = data[i] ?? 0;
        indices[p] = byte >> 4;
        if (p + 1 < totalPixels) indices[p + 1] = byte & 0x0f;
    }

    let pixelIndex = 0;
    return Object.freeze(
        dimensions.map(({ width, height }) => {
            const nextIndex = pixelIndex + width * height;
            const buffer = indices.subarray(pixelIndex, nextIndex);
            pixelIndex = nextIndex;
            let colors: readonly PaletteColor[] | undefined;
            return Object.freeze({
                width,
                height,
                buffer,
                palette,
                get pixels() {
                    return (colors ??= Object.freeze(Array.from(buffer, (index) => palette[index] ?? palette[0]!)));
                },
            });
        }),
    );
};
