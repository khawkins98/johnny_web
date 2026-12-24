// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createCrtPresentation, type CrtPresentationController } from './presentation.ts';
import { trackCanvasWrites, WRITERS } from './canvas-writes.ts';

const gpu = vi.hoisted(() => ({ draw: null as ((...args: unknown[]) => void) | null }));
const lostCallbacks = vi.hoisted(() => [] as Array<(message: string) => void>);
vi.mock('./renderer.ts', () => ({
    createCrt: (_canvas: HTMLCanvasElement, onLost: (message: string) => void) => {
        lostCallbacks.push(onLost);
        return { maxOutputSize: 4096, draw: (...args: unknown[]) => gpu.draw?.(...args), dispose() {} };
    },
}));

const settings = { model: 'creative' as const, bypass: false };
let controller: CrtPresentationController;
let rect: { left: number; top: number; width: number; height: number };
let game: { drawImage: () => void };
const frames = (count = 3): void => {
    for (let i = 0; i < count; i++) vi.advanceTimersToNextFrame();
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    gpu.draw = vi.fn();
    // jsdom has no 2D canvas; give each canvas one stable stand-in context, as browsers do.
    const contexts = new WeakMap<object, Record<string, () => void>>();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        if (!contexts.has(this)) {
            contexts.set(this, { fillRect() {}, clearRect() {}, drawImage() {}, putImageData() {} });
        }
        return contexts.get(this) as unknown as RenderingContext;
    });
    document.body.innerHTML =
        '<div id="root"><canvas id="mainCanvas" width="640" height="480"></canvas><canvas id="canvas" width="640" height="480"></canvas></div>';
    rect = { left: 10, top: 20, width: 640, height: 480 };
    vi.spyOn(document.getElementById('mainCanvas')!, 'getBoundingClientRect').mockImplementation(() => rect as DOMRect);
    game = (document.getElementById('canvas') as HTMLCanvasElement).getContext('2d') as unknown as {
        drawImage: () => void;
    };
    controller = createCrtPresentation({ root: document.getElementById('root') });
});

afterEach(() => {
    controller.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.replaceChildren();
});

it('redraws only when the game layers, geometry or settings change', () => {
    controller.update(true, settings);
    frames();
    expect(gpu.draw).toHaveBeenCalledTimes(1);

    game.drawImage();
    frames();
    expect(gpu.draw).toHaveBeenCalledTimes(2);

    (document.getElementById('mainCanvas') as HTMLCanvasElement).getContext('2d')!.clearRect(0, 0, 1, 1);
    frames();
    expect(gpu.draw).toHaveBeenCalledTimes(3);

    rect = { ...rect, width: 800, height: 600 };
    frames();
    expect(gpu.draw).toHaveBeenCalledTimes(4);

    controller.update(true, { ...settings });
    frames();
    expect(gpu.draw).toHaveBeenCalledTimes(5);
});

it('draws again after the normal picture was shown in between', () => {
    controller.update(true, settings);
    frames();
    controller.update(true, { ...settings, bypass: true });
    frames();
    expect(document.getElementById('root')?.classList.contains('jc-crt-active')).toBe(false);
    controller.update(true, settings);
    frames();
    expect(gpu.draw).toHaveBeenCalledTimes(2);
    expect(document.getElementById('root')?.classList.contains('jc-crt-active')).toBe(true);
});

it('comes back after the GPU context is lost and restored while bypassed', () => {
    const active = () => document.getElementById('root')?.classList.contains('jc-crt-active');
    controller.update(true, settings);
    frames();
    controller.update(true, { ...settings, bypass: true });
    lostCallbacks.at(-1)!('Graphics context lost');
    document.getElementById('johnny-crt-output')!.dispatchEvent(new Event('webglcontextrestored'));
    expect(active()).toBe(false);
    controller.update(true, settings);
    frames();
    expect(active()).toBe(true);
});

it('reports whether a CRT look is wanted and usable', () => {
    const active = vi.fn();
    const other = createCrtPresentation({ root: document.getElementById('root'), onActiveChange: active });
    other.update(true, settings);
    other.update(true, { ...settings, bypass: true });
    other.update(false, settings);
    gpu.draw = vi.fn(() => {
        throw Error('GPU fault');
    });
    other.update(true, settings);
    frames(1);
    expect(active.mock.calls.flat()).toEqual([true, false, true, false]);
    other.dispose();
});

it('counts every pixel-changing call without altering it, and never claims an unobservable canvas is unchanged', () => {
    const native = vi.fn(() => 'result');
    const context = { drawImage: native, measureText: vi.fn() };
    const count = trackCanvasWrites({ getContext: () => context });
    expect(count()).toBe(0);
    expect((context.drawImage as unknown as (a: number, b: number) => string)(1, 2)).toBe('result');
    expect(native).toHaveBeenCalledWith(1, 2);
    context.measureText('x');
    expect(count()).toBe(1);

    // Every listed method is wrapped, and nothing else is.
    const all = Object.fromEntries([...WRITERS, 'getImageData', 'save'].map((name) => [name, vi.fn()])) as Record<
        string,
        (...args: unknown[]) => unknown
    >;
    const total = trackCanvasWrites({ getContext: () => all });
    WRITERS.forEach((name, index) => {
        all[name]?.();
        expect(total()).toBe(index + 1);
    });
    all.getImageData?.();
    all.save?.();
    expect(total()).toBe(WRITERS.length);

    const blind = trackCanvasWrites({ getContext: () => null });
    expect(blind()).not.toBe(blind());
});

it('resamples the plain picture on request while no CRT look is on, and releases the GPU canvas afterwards', () => {
    const status = vi.fn();
    const plain = createCrtPresentation({ root: document.getElementById('root'), onStatus: status });
    plain.update(false, { ...settings, model: 'vga', blur: 1 });
    expect(document.getElementById('johnny-crt-output')).toBeNull();

    plain.setResample(true);
    frames();
    // Effects off and even-block sampling, on the Creative renderer whatever model is remembered.
    expect(gpu.draw).toHaveBeenCalledTimes(1);
    const drawMock = gpu.draw as ReturnType<typeof vi.fn>;
    expect(drawMock.mock.calls[0]?.[3]).toMatchObject({ blur: 0, scanlines: 0, curvature: 0 });
    expect(drawMock.mock.calls[0]?.[4]).toBe(2);
    expect(document.getElementById('root')?.classList.contains('jc-crt-active')).toBe(true);
    expect(status.mock.calls.flat()).not.toContain('CRT enabled.');

    plain.setResample(false);
    frames();
    expect(document.getElementById('johnny-crt-output')).toBeNull();
    expect(document.getElementById('root')?.classList.contains('jc-crt-active')).toBe(false);
    plain.dispose();
});

it('hands over from resampling to a CRT look and back', () => {
    controller.setResample(true);
    controller.update(false, settings);
    frames();
    controller.update(true, { ...settings, blur: 1 });
    frames();
    const drawMock = gpu.draw as ReturnType<typeof vi.fn>;
    expect(drawMock.mock.calls.at(-1)?.[3]).toMatchObject({ blur: 1 });
    expect(drawMock.mock.calls.at(-1)?.[4]).toBe(0);
    controller.update(false, settings);
    frames();
    expect(drawMock.mock.calls.at(-1)?.[4]).toBe(2);
});

it('places the output on device pixels at its backing size', () => {
    vi.stubGlobal('devicePixelRatio', 2);
    rect = { left: 10.3, top: 20.2, width: 613.07, height: 459.8 };
    controller.update(true, settings);
    frames();
    const output = document.getElementById('johnny-crt-output')!;
    const drawMock = gpu.draw as ReturnType<typeof vi.fn>;
    expect(drawMock.mock.calls[0]?.slice(1, 3)).toEqual([1226, 920]);
    expect(output.style).toMatchObject({ left: '10.5px', top: '20px', width: '613px', height: '460px' });
    vi.unstubAllGlobals();
});

it('recovers resampling after a lost context was discarded with its canvas', () => {
    const original = gpu.draw;
    controller.dispose();
    const plain = createCrtPresentation({ root: document.getElementById('root') });
    plain.update(false, settings);
    plain.setResample(true);
    frames();
    expect(original).toHaveBeenCalledTimes(1);
    // The renderer reports a loss through the callback it was built with.
    lostCallbacks.at(-1)?.('WebGL context lost');
    plain.setResample(false);
    plain.setResample(true);
    frames();
    expect(original).toHaveBeenCalledTimes(2);
    expect(document.getElementById('root')?.classList.contains('jc-crt-active')).toBe(true);
    plain.dispose();
});

it('reports inactive when disposed while a look is showing', () => {
    const active = vi.fn();
    const other = createCrtPresentation({ root: document.getElementById('root'), onActiveChange: active });
    other.update(true, settings);
    other.dispose();
    expect(active.mock.calls.flat()).toEqual([true, false]);
});

it('ignores update() and setResample() calls after dispose()', () => {
    const active = vi.fn();
    const status = vi.fn();
    const disposedCtrl = createCrtPresentation({
        root: document.getElementById('root'),
        onActiveChange: active,
        onStatus: status,
    });
    disposedCtrl.update(true, settings);
    disposedCtrl.dispose();
    active.mockClear();
    status.mockClear();
    (gpu.draw as ReturnType<typeof vi.fn>).mockClear();

    disposedCtrl.update(true, { model: 'creative', bypass: false });
    disposedCtrl.update(false, settings);
    disposedCtrl.setResample(true);
    frames();

    expect(document.getElementById('johnny-crt-output')).toBeNull();
    expect(document.getElementById('root')?.classList.contains('jc-crt-active')).toBe(false);
    expect(active).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
    expect(gpu.draw).not.toHaveBeenCalled();
});

it('isolates #johnny-crt-output and visibility listeners to a secondary owning document', () => {
    const childDoc = document.implementation.createHTMLDocument('child');
    childDoc.body.innerHTML =
        '<div id="root"><canvas id="mainCanvas" width="640" height="480"></canvas><canvas id="canvas" width="640" height="480"></canvas></div>';
    const childRoot = childDoc.getElementById('root')!;
    const childMain = childDoc.getElementById('mainCanvas')!;
    vi.spyOn(childMain, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        width: 640,
        height: 480,
    } as DOMRect);

    let childHidden = false;
    Object.defineProperty(childDoc, 'hidden', { configurable: true, get: () => childHidden });

    const childCtrl = createCrtPresentation({ root: childRoot });
    try {
        childCtrl.update(true, settings);
        frames();

        const childOutput = childDoc.getElementById('johnny-crt-output');
        expect(childOutput).not.toBeNull();
        expect(childOutput?.ownerDocument).toBe(childDoc);
        expect(document.getElementById('johnny-crt-output')).toBeNull();
        expect(childOutput?.hidden).toBe(false);
        expect(gpu.draw).toHaveBeenCalled();

        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
        expect(childOutput?.hidden).toBe(false);
        Reflect.deleteProperty(document, 'hidden');

        childHidden = true;
        childDoc.dispatchEvent(new Event('visibilitychange'));
        expect(childOutput?.hidden).toBe(true);
    } finally {
        Reflect.deleteProperty(document, 'hidden');
        childCtrl.dispose();
    }
    expect(childDoc.getElementById('johnny-crt-output')).toBeNull();
});
