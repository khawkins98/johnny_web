// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSpriteCanvas, cacheSpriteCanvas, drawScreen, type SpriteImageLike } from '../canvas-graphics.ts';
import { unpack4BitImages } from '../../resources/pixel-unpack.ts';

function makePaletteColor(r: number, g: number, b: number, a = 255, index = 1) {
    return { index, r, g, b, a };
}

function makeMock2dContext(canvasRef: { width: number; height: number }) {
    const createImageData = vi.fn((width: number, height: number) => ({
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
    }));
    const putImageData = vi.fn();
    return {
        canvas: canvasRef,
        fillStyle: '',
        fillRect: vi.fn(),
        createImageData,
        putImageData,
        drawImage: vi.fn(),
    };
}

describe('canvas-graphics', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns null and caches null when 2D canvas context is unavailable', () => {
        const createSpy = vi.spyOn(document, 'createElement');
        const image: SpriteImageLike = {
            width: 2,
            height: 1,
            pixels: [makePaletteColor(10, 20, 30), makePaletteColor(40, 50, 60)],
        };

        expect(buildSpriteCanvas(image)).toBeNull();
        expect(buildSpriteCanvas(image)).toBeNull();
        expect(createSpy).toHaveBeenCalledTimes(1);
    });

    it('repaints a cached sprite after the browser restores its lost canvas', () => {
        const mockCtx = makeMock2dContext({ width: 0, height: 0 });
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx as never);
        const canvas = buildSpriteCanvas({ width: 1, height: 1, pixels: [makePaletteColor(10, 20, 30)] })!;
        expect(mockCtx.putImageData).toHaveBeenCalledTimes(1);
        canvas.dispatchEvent(new Event('contextrestored'));
        expect(mockCtx.putImageData).toHaveBeenCalledTimes(2);
    });

    it('builds RGBA pixels (skipping sparse entries) and caches the resulting canvas', () => {
        const mockCtx = makeMock2dContext({ width: 0, height: 0 });
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx as never);
        const createSpy = vi.spyOn(document, 'createElement');
        const image: SpriteImageLike = {
            width: 2,
            height: 1,
            pixels: [makePaletteColor(10, 20, 30, 255), undefined as never],
        };

        const built = buildSpriteCanvas(image);
        expect(built).not.toBeNull();
        expect(built?.width).toBe(2);
        expect(built?.height).toBe(1);
        expect(mockCtx.createImageData).toHaveBeenCalledWith(2, 1);
        expect(mockCtx.putImageData).toHaveBeenCalledTimes(1);

        const [imageData, x, y] = mockCtx.putImageData.mock.calls[0] as [ImageData, number, number];
        expect(x).toBe(0);
        expect(y).toBe(0);
        expect(Array.from(imageData.data)).toEqual([10, 20, 30, 255, 0, 0, 0, 0]);

        expect(buildSpriteCanvas(image)).toBe(built);
        expect(createSpy).toHaveBeenCalledTimes(1);
    });

    it('seeds and clears cached canvases via cacheSpriteCanvas', () => {
        const createSpy = vi.spyOn(document, 'createElement');
        const image: SpriteImageLike = {
            width: 1,
            height: 1,
            pixels: [makePaletteColor(1, 2, 3)],
        };
        const fakeCanvas = { width: 1, height: 1 } as HTMLCanvasElement;

        expect(cacheSpriteCanvas(image, fakeCanvas)).toBe(fakeCanvas);
        expect(buildSpriteCanvas(image)).toBe(fakeCanvas);
        expect(createSpy).not.toHaveBeenCalled();

        expect(cacheSpriteCanvas(image, null)).toBeNull();
        expect(buildSpriteCanvas(image)).toBeNull();
        expect(createSpy).not.toHaveBeenCalled();
    });

    it('drawScreen resizes canvas to 640x480, fills black backdrop, and draws images[0] when present', () => {
        const emptyCtx = makeMock2dContext({ width: 10, height: 10 });
        drawScreen({ images: [] }, emptyCtx as unknown as CanvasRenderingContext2D);
        expect(emptyCtx.canvas.width).toBe(640);
        expect(emptyCtx.canvas.height).toBe(480);
        expect(emptyCtx.fillStyle).toBe('black');
        expect(emptyCtx.fillRect).toHaveBeenCalledWith(0, 0, 640, 480);
        expect(emptyCtx.putImageData).not.toHaveBeenCalled();

        const [first] = unpack4BitImages(
            Uint8Array.of(0x01),
            [{ width: 2, height: 1 }],
            [makePaletteColor(255, 128, 64, 255), makePaletteColor(1, 2, 3, 200)],
        );
        const legacyPixels = vi.fn(() => first!.pixels);
        const indexedImage = {
            width: first!.width,
            height: first!.height,
            buffer: first!.buffer,
            palette: first!.palette,
            get pixels() {
                return legacyPixels();
            },
        };
        const second: SpriteImageLike = {
            width: 1,
            height: 1,
            pixels: [makePaletteColor(99, 99, 99, 255)],
        };
        const imageCtx = makeMock2dContext({ width: 10, height: 10 });
        drawScreen({ images: [indexedImage, second] }, imageCtx as unknown as CanvasRenderingContext2D);

        expect(imageCtx.canvas.width).toBe(640);
        expect(imageCtx.canvas.height).toBe(480);
        expect(imageCtx.fillStyle).toBe('black');
        expect(imageCtx.fillRect).toHaveBeenCalledWith(0, 0, 640, 480);
        expect(imageCtx.fillRect.mock.invocationCallOrder[0]).toBeLessThan(
            imageCtx.putImageData.mock.invocationCallOrder[0]!,
        );
        expect(imageCtx.createImageData).toHaveBeenCalledTimes(1);
        expect(imageCtx.createImageData).toHaveBeenCalledWith(2, 1);
        expect(imageCtx.putImageData).toHaveBeenCalledTimes(1);
        expect(legacyPixels).not.toHaveBeenCalled();

        const [imgData, posX, posY] = imageCtx.putImageData.mock.calls[0] as [ImageData, number, number];
        expect(posX).toBe(0);
        expect(posY).toBe(0);
        expect(Array.from(imgData.data)).toEqual([255, 128, 64, 255, 1, 2, 3, 200]);
    });
});
