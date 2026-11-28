import type { PaletteColor } from '../palette.ts';

export interface SpriteImageLike {
    width: number;
    height: number;
    pixels: readonly PaletteColor[];
}

const spriteCanvasCache = new WeakMap<object, HTMLCanvasElement | null>();

/** Seed or clear the offscreen canvas cache for a sprite image (primarily for Node tests). */
export const cacheSpriteCanvas = (image: object, canvas: HTMLCanvasElement | null): HTMLCanvasElement | null => {
    spriteCanvasCache.set(image, canvas);
    return canvas;
};

/**
 * Pre-build and cache an offscreen canvas for a sprite image.
 * Called once per unique image object; subsequent calls return the cached canvas.
 */
export const buildSpriteCanvas = (image: SpriteImageLike): HTMLCanvasElement | null => {
    const cached = spriteCanvasCache.get(image);
    if (cached !== undefined) return cached;
    const c = document.createElement('canvas');
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext('2d');
    if (!ctx) {
        spriteCanvasCache.set(image, null);
        return null;
    }
    const img = ctx.createImageData(image.width, image.height);
    for (let p = 0; p < image.pixels.length; p += 1) {
        const px = image.pixels[p];
        if (!px) continue;
        img.data[p * 4] = px.r;
        img.data[p * 4 + 1] = px.g;
        img.data[p * 4 + 2] = px.b;
        img.data[p * 4 + 3] = px.a;
    }
    ctx.putImageData(img, 0, 0);
    spriteCanvasCache.set(image, c);
    return c;
};

const drawImage = (image: SpriteImageLike, context: CanvasRenderingContext2D, posX: number, posY: number): void => {
    const img = context.createImageData(image.width, image.height);
    for (let p = 0; p < image.pixels.length; p += 1) {
        const px = image.pixels[p];
        if (!px) continue;
        img.data[p * 4 + 0] = px.r;
        img.data[p * 4 + 1] = px.g;
        img.data[p * 4 + 2] = px.b;
        img.data[p * 4 + 3] = px.a;
    }

    context.putImageData(img, posX, posY);
};

export const drawScreen = (data: { images: readonly SpriteImageLike[] }, context: CanvasRenderingContext2D): void => {
    context.fillStyle = 'black';
    context.fillRect(0, 0, 640, 480);

    context.canvas.width = 640;
    context.canvas.height = 480;

    const first = data.images[0];
    if (first) drawImage(first, context, 0, 0);
};

export const getPaletteColor = (c: Pick<PaletteColor, 'r' | 'g' | 'b'>): string => `rgb(${c.r},${c.g},${c.b})`;
