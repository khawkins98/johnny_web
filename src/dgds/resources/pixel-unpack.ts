import type { PaletteColor } from '../palette.ts';
import type { SpriteImage } from './bmp.ts';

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
