import { spritePixelReader, type SpriteImageLike } from '../resources/pixel-unpack.ts';
export type { SpriteImageLike } from '../resources/pixel-unpack.ts';

const spriteCanvasCache = new WeakMap<object, HTMLCanvasElement | null>();

/** Seed or clear the offscreen canvas cache for a sprite image (primarily for Node tests). */
export const cacheSpriteCanvas = (image: object, canvas: HTMLCanvasElement | null): HTMLCanvasElement | null => {
    spriteCanvasCache.set(image, canvas);
    return canvas;
};

const putImagePixels = (image: SpriteImageLike, ctx: CanvasRenderingContext2D): void => {
    const img = ctx.createImageData(image.width, image.height);
    const readPixel = spritePixelReader(image);
    const count = 'palette' in image ? image.buffer.length : image.pixels.length;
    for (let p = 0; p < count; p += 1) {
        const px = readPixel(p);
        if (!px) continue;
        img.data[p * 4] = px.r;
        img.data[p * 4 + 1] = px.g;
        img.data[p * 4 + 2] = px.b;
        img.data[p * 4 + 3] = px.a;
    }
    ctx.putImageData(img, 0, 0);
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
    putImagePixels(image, ctx);
    // A GPU reset clears canvases; this one is painted only once, so paint it again.
    c.addEventListener?.('contextrestored', () => putImagePixels(image, ctx));
    spriteCanvasCache.set(image, c);
    return c;
};

export const drawScreen = (data: { images: readonly SpriteImageLike[] }, context: CanvasRenderingContext2D): void => {
    context.canvas.width = 640;
    context.canvas.height = 480;
    context.fillStyle = 'black';
    context.fillRect(0, 0, 640, 480);

    const first = data.images[0];
    if (first) putImagePixels(first, context);
};
