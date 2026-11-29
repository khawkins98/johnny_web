// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as PreviewRuntime from '../preview-runtime.ts';

const {
    createPreviewCanvasMock,
    createJohnnyPreviewRuntimeMock,
    setDefaultPreviewRuntimeMocks,
    resetPreviewRuntimeMocks,
} = vi.hoisted(() => {
    const createPreviewCanvasMock = vi.fn();
    const createJohnnyPreviewRuntimeMock = vi.fn();
    let defaultCreatePreviewCanvas:
        | ((
              ...args: Parameters<typeof PreviewRuntime.createPreviewCanvas>
          ) => ReturnType<typeof PreviewRuntime.createPreviewCanvas>)
        | null = null;
    let defaultCreateJohnnyPreviewRuntime:
        | ((
              ...args: Parameters<typeof PreviewRuntime.createJohnnyPreviewRuntime>
          ) => ReturnType<typeof PreviewRuntime.createJohnnyPreviewRuntime>)
        | null = null;

    const resetPreviewRuntimeMocks = () => {
        createPreviewCanvasMock.mockReset();
        createJohnnyPreviewRuntimeMock.mockReset();
        if (defaultCreatePreviewCanvas) {
            createPreviewCanvasMock.mockImplementation(defaultCreatePreviewCanvas);
        }
        if (defaultCreateJohnnyPreviewRuntime) {
            createJohnnyPreviewRuntimeMock.mockImplementation(defaultCreateJohnnyPreviewRuntime);
        }
    };

    const setDefaultPreviewRuntimeMocks = (original: typeof PreviewRuntime) => {
        defaultCreatePreviewCanvas = (...args) => original.createPreviewCanvas(...args);
        defaultCreateJohnnyPreviewRuntime = (...args) => original.createJohnnyPreviewRuntime(...args);
        resetPreviewRuntimeMocks();
    };

    return {
        createPreviewCanvasMock,
        createJohnnyPreviewRuntimeMock,
        setDefaultPreviewRuntimeMocks,
        resetPreviewRuntimeMocks,
    };
});

vi.mock('../preview-runtime.ts', async (importOriginal) => {
    const original = await importOriginal<typeof PreviewRuntime>();
    setDefaultPreviewRuntimeMocks(original);
    return {
        ...original,
        createPreviewCanvas: createPreviewCanvasMock,
        createJohnnyPreviewRuntime: createJohnnyPreviewRuntimeMock,
    };
});

import { createMemoryStorage, createPreferencesStore } from '../../state/preferences-store.ts';
import {
    IMAGE_HEIGHT,
    IMAGE_WIDTH,
    createCardFaceQueue,
    cropWindow,
    deleteCardFaceCache,
    familyOf,
    paintCardFace,
    type CardFaceImage,
} from '../story-card-faces.ts';

const testPreferences = () => createPreferencesStore({ storage: createMemoryStorage() });

beforeEach(() => {
    resetPreviewRuntimeMocks();
});

afterEach(() => {
    resetPreviewRuntimeMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const fakeStore = (entries: Record<string, unknown> = {}) => {
    const puts: [string, unknown][] = [];
    return {
        puts,
        get: vi.fn(async (key: string) => {
            const hit = Object.entries(entries).find(([suffix]) => key.endsWith(suffix));
            return (hit ? hit[1] : undefined) as never;
        }),
        put: vi.fn(async (key: string, value: unknown) => {
            puts.push([key, value]);
        }),
    };
};

describe('card face queue', () => {
    it('serves a stored picture without running the gag', async () => {
        const picture = { width: 268, height: 220 };
        const resolveEntry = vi.fn();
        const store = fakeStore({ 'FISHING.ADS:1': picture });
        const queue = createCardFaceQueue({ resolveEntry, preferences: testPreferences(), store });
        const onReady = vi.fn();
        queue.request({ script: 'FISHING.ADS', tagId: 1 }, onReady);
        await vi.waitFor(() => expect(onReady).toHaveBeenCalledWith(picture));
        expect(resolveEntry).not.toHaveBeenCalled();

        // Then it is served from memory.
        const again = vi.fn();
        queue.request({ script: 'FISHING.ADS', tagId: 1 }, again);
        expect(again).toHaveBeenCalledWith(picture);
        expect(store.get).toHaveBeenCalledTimes(1);
    });

    it('renders an uncached gag once and stores the result, even when asked twice', async () => {
        // jsdom has no 2D canvas, so the offscreen run yields "no usable frame" (null).
        const store = fakeStore();
        const queue = createCardFaceQueue({ resolveEntry: () => null, preferences: testPreferences(), store });
        const first = vi.fn();
        const second = vi.fn();
        queue.request({ script: 'BUILDING.ADS', tagId: 2 }, first);
        queue.request({ script: 'BUILDING.ADS', tagId: 2 }, second);
        await vi.waitFor(() => expect(second).toHaveBeenCalledWith(null));
        expect(first).toHaveBeenCalledWith(null);
        expect(store.puts).toHaveLength(1);
        expect(store.puts[0]![0]).toMatch(/BUILDING\.ADS:2$/);
    });

    it('drops requests for cards that are no longer on screen', async () => {
        const store = fakeStore();
        const queue = createCardFaceQueue({ resolveEntry: () => null, preferences: testPreferences(), store });
        // Occupy the queue so the next request waits its turn.
        queue.request({ script: 'BUILDING.ADS', tagId: 1 }, () => {});
        const gone = vi.fn();
        queue.request({ script: 'MARY.ADS', tagId: 2 }, gone, { wanted: () => false });
        await flush();
        await vi.waitFor(() =>
            expect(store.puts.map(([key]) => key).some((key) => key.endsWith('BUILDING.ADS:1'))).toBe(true),
        );
        await flush();
        expect(gone).not.toHaveBeenCalled();
        expect(store.get.mock.calls.some(([key]) => key.endsWith('MARY.ADS:2'))).toBe(false);
    });

    it('gives pauses no picture', () => {
        const queue = createCardFaceQueue({
            resolveEntry: () => null,
            preferences: testPreferences(),
            store: fakeStore(),
        });
        const onReady = vi.fn();
        queue.request({ script: 'POSE', tagId: 1 }, onReady);
        expect(onReady).toHaveBeenCalledWith(null);
    });
});

describe('family icons', () => {
    it('maps scripts to an icon family', () => {
        expect(familyOf('FISHING.ADS')).toBe('FISHING');
        expect(familyOf('SUZY.ADS')).toBe('SUZY');
        expect(familyOf('POSE')).toBe('PAUSE');
        expect(familyOf('STAND.ADS')).toBe('PAUSE');
        expect(familyOf('UNKNOWN.ADS')).toBe('MISCGAG');
    });
});

describe('picture crop', () => {
    const action = { minX: 300, minY: 360, maxX: 340, maxY: 400 };

    it('centres on the action and stays inside the 640x480 frame', () => {
        const window = cropWindow(action);
        expect(window).toMatchObject({ width: IMAGE_WIDTH, height: IMAGE_HEIGHT });
        expect(window.x).toBe(320 - IMAGE_WIDTH / 2);
        expect(window.y + IMAGE_HEIGHT).toBe(480);
    });

    it('stays inside a framed scene that is big enough', () => {
        // Suzy's beach: a smaller picture with black around it.
        const frame = { minX: 132, minY: 52, maxX: 503, maxY: 318 };
        const window = cropWindow({ minX: 140, minY: 280, maxX: 200, maxY: 310 }, frame);
        expect(window.x).toBe(132);
        expect(window.y + IMAGE_HEIGHT - 1).toBe(318);
    });

    it('ignores a lit area too small to hold the picture', () => {
        const tiny = { minX: 300, minY: 200, maxX: 340, maxY: 240 };
        expect(cropWindow(action, tiny)).toEqual(cropWindow(action));
    });
});

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

function makeMockPaintContext() {
    return {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        imageSmoothingEnabled: true,
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        fillText: vi.fn(),
        measureText: vi.fn((text: string) => ({ width: text.length * 20 })),
        drawImage: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
    };
}

describe('card face queue prioritization, destruction, and default store', () => {
    it('prioritizes a queued gag ahead of older pending requests', async () => {
        const firstGate = createDeferred<null | undefined>();
        const getOrder: string[] = [];
        const store = {
            get: vi.fn(async (key: string) => {
                getOrder.push(key);
                if (key.endsWith('A.ADS:1')) return firstGate.promise;
                return null;
            }),
            put: vi.fn(async () => {}),
        };
        const queue = createCardFaceQueue({ resolveEntry: () => null, preferences: testPreferences(), store });

        queue.request({ script: 'A.ADS', tagId: 1 }, vi.fn());
        queue.request({ script: 'B.ADS', tagId: 2 }, vi.fn());
        queue.request({ script: 'C.ADS', tagId: 3 }, vi.fn());
        queue.prioritize({ script: 'C.ADS', tagId: 3 });

        await vi.waitFor(() => expect(getOrder).toHaveLength(1));
        firstGate.resolve(null);

        await vi.waitFor(() => expect(getOrder).toHaveLength(3));
        expect(getOrder[0]).toMatch(/A\.ADS:1$/);
        expect(getOrder[1]).toMatch(/C\.ADS:3$/);
        expect(getOrder[2]).toMatch(/B\.ADS:2$/);
    });

    it('cancels pending work when destroy() is called', async () => {
        const firstGate = createDeferred<null | undefined>();
        const store = {
            get: vi.fn(async () => firstGate.promise),
            put: vi.fn(async () => {}),
        };
        const queue = createCardFaceQueue({ resolveEntry: () => null, preferences: testPreferences(), store });
        const onA = vi.fn();
        const onB = vi.fn();

        queue.request({ script: 'A.ADS', tagId: 1 }, onA);
        queue.request({ script: 'B.ADS', tagId: 2 }, onB);
        await vi.waitFor(() => expect(store.get).toHaveBeenCalledTimes(1));

        queue.destroy();
        firstGate.resolve(null);
        await flush();

        expect(store.get).toHaveBeenCalledTimes(1);
        expect(onA).not.toHaveBeenCalled();
        expect(onB).not.toHaveBeenCalled();
    });

    it('degrades gracefully when default indexedDB is unavailable', async () => {
        const queue = createCardFaceQueue({ resolveEntry: () => null, preferences: testPreferences() });
        const onReady = vi.fn();
        queue.request({ script: 'FISHING.ADS', tagId: 9 }, onReady);
        await vi.waitFor(() => expect(onReady).toHaveBeenCalledWith(null));
    });

    it('round-trips none sentinels and image blobs through default indexedDB face store', async () => {
        const records = new Map<string, unknown>();
        const makeRequest = <T>(run: () => T) => {
            const req: {
                result?: T;
                onsuccess: (() => void) | null;
                onerror: (() => void) | null;
                onblocked: (() => void) | null;
                onupgradeneeded: (() => void) | null;
            } = {
                onsuccess: null,
                onerror: null,
                onblocked: null,
                onupgradeneeded: null,
            };
            queueMicrotask(() => {
                req.result = run();
                req.onsuccess?.();
            });
            return req;
        };
        const fakeDb = {
            transaction: () => ({
                objectStore: () => ({
                    get: (key: string) => makeRequest(() => records.get(key)),
                    put: (value: unknown, key: string) =>
                        makeRequest(() => {
                            records.set(key, value);
                            return key;
                        }),
                }),
            }),
        };
        const fakeOpen = vi.fn(() => {
            const req: {
                result: { createObjectStore: ReturnType<typeof vi.fn> } & typeof fakeDb;
                onsuccess: (() => void) | null;
                onerror: (() => void) | null;
                onblocked: (() => void) | null;
                onupgradeneeded: (() => void) | null;
            } = {
                result: { ...fakeDb, createObjectStore: vi.fn() },
                onsuccess: null,
                onerror: null,
                onblocked: null,
                onupgradeneeded: null,
            };
            queueMicrotask(() => {
                req.onupgradeneeded?.();
                req.onsuccess?.();
            });
            return req;
        });
        vi.stubGlobal('indexedDB', { open: fakeOpen });

        const fakeBitmap = { width: IMAGE_WIDTH, height: IMAGE_HEIGHT } as unknown as ImageBitmap;
        vi.stubGlobal(
            'createImageBitmap',
            vi.fn(async () => fakeBitmap),
        );

        // 1) Cache miss -> capture returns null -> stores 'none' sentinel.
        const queue1 = createCardFaceQueue({ resolveEntry: () => null, preferences: testPreferences() });
        const missReady = vi.fn();
        queue1.request({ script: 'BUILDING.ADS', tagId: 4 }, missReady);
        await vi.waitFor(() => expect(missReady).toHaveBeenCalledWith(null));
        const storedEntries = [...records.entries()];
        expect(storedEntries).toHaveLength(1);
        expect(storedEntries[0]![1]).toBe('none');

        // 2) New queue reads 'none' sentinel -> resolves null without running resolveEntry.
        const resolveNone = vi.fn(() => null);
        const queue2 = createCardFaceQueue({ resolveEntry: resolveNone, preferences: testPreferences() });
        const noneReady = vi.fn();
        queue2.request({ script: 'BUILDING.ADS', tagId: 4 }, noneReady);
        await vi.waitFor(() => expect(noneReady).toHaveBeenCalledWith(null));
        expect(resolveNone).not.toHaveBeenCalled();

        // 3) Blob entry round-trips via createImageBitmap.
        const blobKey = storedEntries[0]![0].replace('BUILDING.ADS:4', 'FISHING.ADS:5');
        records.set(blobKey, new Blob(['png'], { type: 'image/png' }));
        const bitmapReady = vi.fn();
        queue2.request({ script: 'FISHING.ADS', tagId: 5 }, bitmapReady);
        await vi.waitFor(() => expect(bitmapReady).toHaveBeenCalledWith(fakeBitmap));
    });
});

describe('paintCardFace', () => {
    it('paints a live, final, key-day, sealed card with an image and wrapped ellipsis text', () => {
        const ctx = makeMockPaintContext();
        const image = { width: 268, height: 220 } as CardFaceImage;

        paintCardFace(ctx as unknown as CanvasRenderingContext2D, {
            name: 'Johnny builds a gigantic sandcastle on the beach today',
            kicker: 'day 3',
            image,
            final: true,
            keyDay: 3,
            sealed: true,
            live: true,
        });

        expect(ctx.imageSmoothingEnabled).toBe(false);
        expect(ctx.drawImage).toHaveBeenCalledWith(image, 26, 56);
        const texts = ctx.fillText.mock.calls.map(([value]) => String(value));
        expect(texts).toContain('DAY 3');
        expect(texts).toContain('☾');
        expect(texts).toContain('✦3');
        expect(texts).toContain('SEALED');
        expect(texts.some((t) => t.endsWith('…'))).toBe(true);
    });

    it('falls back to pixel family icon when image is null', () => {
        const ctx = makeMockPaintContext();
        paintCardFace(ctx as unknown as CanvasRenderingContext2D, {
            name: 'Gone Fishing',
            script: 'FISHING.ADS',
        });

        expect(ctx.drawImage).not.toHaveBeenCalled();
        expect(ctx.fillRect.mock.calls.length).toBeGreaterThan(5);
        const texts = ctx.fillText.mock.calls.map(([value]) => String(value));
        expect(texts).toContain('GONE FISHING');
    });
});

describe('captureGagFrame via createCardFaceQueue', () => {
    it('selects a lit foreground frame, crops it, and stores it in the face store', async () => {
        const litBack = new Uint8ClampedArray(640 * 480 * 4);
        const darkFront = new Uint8ClampedArray(640 * 480 * 4);
        const brightFront = new Uint8ClampedArray(640 * 480 * 4);
        for (let i = 0; i < litBack.length; i += 4) {
            litBack[i] = 100;
            litBack[i + 1] = 120;
            litBack[i + 2] = 140;
            litBack[i + 3] = 255;
        }
        // darkFront: 100x100 opaque block (count=10000 >= MIN_OPAQUE) with 60% dark pixels (darkShare=0.6 > MAX_DARK)
        // and 40% bright pixels over litBack (litFraction >= 0.89 >= MIN_LIT), isolating the MAX_DARK guard.
        for (let y = 100; y < 200; y++) {
            for (let x = 200; x < 300; x++) {
                const idx = (y * 640 + x) * 4;
                if (y >= 160) {
                    darkFront[idx] = 200;
                    darkFront[idx + 1] = 180;
                    darkFront[idx + 2] = 60;
                }
                darkFront[idx + 3] = 255;
            }
        }
        // brightFront: smaller 80x80 bright block (count=6400 < darkFront's 10000), so it only wins if darkFront is rejected.
        for (let y = 100; y < 180; y++) {
            for (let x = 200; x < 280; x++) {
                const idx = (y * 640 + x) * 4;
                brightFront[idx] = 200;
                brightFront[idx + 1] = 180;
                brightFront[idx + 2] = 60;
                brightFront[idx + 3] = 255;
            }
        }

        let tickCount = 0;
        const drawnAtTicks: number[] = [];
        const makeCanvasPair = (getData: () => Uint8ClampedArray, tag: string) => ({
            canvas: { tag } as unknown as HTMLCanvasElement,
            context: {
                getImageData: vi.fn(() => ({ data: getData() })),
                clearRect: vi.fn(),
                drawImage: vi.fn(),
            } as unknown as CanvasRenderingContext2D,
        });
        const bgPair = makeCanvasPair(() => litBack, 'bg');
        const fgPair = makeCanvasPair(() => (tickCount <= 1 ? darkFront : brightFront), 'fg');
        const bestPair = makeCanvasPair(() => new Uint8ClampedArray(0), 'best');
        (bestPair.context.drawImage as ReturnType<typeof vi.fn>).mockImplementation((source: unknown) => {
            if (source === fgPair.canvas) drawnAtTicks.push(tickCount);
        });
        const croppedCanvas = {
            width: IMAGE_WIDTH,
            height: IMAGE_HEIGHT,
            cropped: true,
        } as unknown as HTMLCanvasElement;

        createPreviewCanvasMock
            .mockReturnValueOnce(bgPair)
            .mockReturnValueOnce(fgPair)
            .mockReturnValueOnce(bestPair)
            .mockReturnValueOnce({
                canvas: croppedCanvas,
                context: { drawImage: vi.fn() } as unknown as CanvasRenderingContext2D,
            });

        createJohnnyPreviewRuntimeMock.mockReturnValueOnce({
            runtime: {
                state: {},
                tick: vi.fn(() => {
                    tickCount += 1;
                    // Tick 0 (tickCount=1): dark frame (rejected by MAX_DARK); Tick 15 (tickCount=16): lit frame + completed.
                    return {
                        completed: tickCount >= 16,
                        presentation: { clearForeground: false, backgroundOnly: false, compose: false },
                    };
                }),
            },
            presenter: { present: vi.fn(), clear: vi.fn() },
            routeStepper: null,
        });

        const store = fakeStore();
        const queue = createCardFaceQueue({ resolveEntry: () => ({}), preferences: testPreferences(), store });
        const onReady = vi.fn();
        queue.request({ script: 'FISHING.ADS', tagId: 11 }, onReady);

        await vi.waitFor(() => expect(onReady).toHaveBeenCalledWith(croppedCanvas));
        expect(drawnAtTicks).toEqual([16]);
        expect(store.puts).toHaveLength(1);
        expect(store.puts[0]![1]).toBe(croppedCanvas);
    });

    it('aborts captureGagFrame without calling store.put when queue is destroyed mid-capture', async () => {
        let scheduledSlice: (() => void) | null = null;
        vi.stubGlobal(
            'requestIdleCallback',
            vi.fn((callback: () => void) => {
                scheduledSlice = callback;
                return 1;
            }),
        );

        const pair = {
            canvas: {} as HTMLCanvasElement,
            context: {
                getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(640 * 480 * 4) })),
                clearRect: vi.fn(),
                drawImage: vi.fn(),
            } as unknown as CanvasRenderingContext2D,
        };
        createPreviewCanvasMock.mockReturnValueOnce(pair).mockReturnValueOnce(pair).mockReturnValueOnce(pair);
        const tick = vi.fn();
        createJohnnyPreviewRuntimeMock.mockReturnValueOnce({
            runtime: { state: {}, tick },
            presenter: { present: vi.fn(), clear: vi.fn() },
            routeStepper: null,
        });

        const store = fakeStore();
        const queue = createCardFaceQueue({ resolveEntry: () => ({}), preferences: testPreferences(), store });
        const onReady = vi.fn();
        queue.request({ script: 'FISHING.ADS', tagId: 12 }, onReady);

        await vi.waitFor(() => expect(scheduledSlice).not.toBeNull());
        expect(createJohnnyPreviewRuntimeMock).toHaveBeenCalledTimes(1);

        queue.destroy();
        if (!scheduledSlice) throw new Error('Expected slice callback to be scheduled');
        (scheduledSlice as () => void)();
        await flush();

        expect(tick).not.toHaveBeenCalled();
        expect(store.puts).toHaveLength(0);
        expect(onReady).not.toHaveBeenCalled();
    });

    it('wires onversionchange/onclose, closes cached ImageBitmaps on destroy(), and supports deleteCardFaceCache()', async () => {
        const closeDb = vi.fn();
        const closeBitmap = vi.fn();
        let activeDb: {
            close: () => void;
            onclose: (() => void) | null;
            onversionchange: (() => void) | null;
            transaction: () => unknown;
            createObjectStore: () => void;
        } | null = null;
        let openCount = 0;

        const open = vi.fn(() => {
            openCount += 1;
            const req: {
                result: typeof activeDb;
                onsuccess: (() => void) | null;
                onerror: null;
                onblocked: null;
                onupgradeneeded: (() => void) | null;
            } = {
                result: null,
                onsuccess: null,
                onerror: null,
                onblocked: null,
                onupgradeneeded: null,
            };
            activeDb = {
                close: closeDb,
                onclose: null,
                onversionchange: null,
                createObjectStore: vi.fn(),
                transaction: () => ({
                    objectStore: () => ({
                        get: () => {
                            const r = {
                                result: new Blob(['png']),
                                onsuccess: null as (() => void) | null,
                                onerror: null,
                            };
                            queueMicrotask(() => r.onsuccess?.());
                            return r;
                        },
                        put: () => {
                            const r = { result: 'ok', onsuccess: null as (() => void) | null, onerror: null };
                            queueMicrotask(() => r.onsuccess?.());
                            return r;
                        },
                    }),
                }),
            };
            req.result = activeDb;
            queueMicrotask(() => req.onsuccess?.());
            return req;
        });
        const deleteDatabase = vi.fn((_name: string) => {
            const req = { onsuccess: null as (() => void) | null, onerror: null, onblocked: null };
            queueMicrotask(() => req.onsuccess?.());
            return req;
        });
        vi.stubGlobal('indexedDB', { open, deleteDatabase });
        vi.stubGlobal(
            'createImageBitmap',
            vi.fn(async () => ({ width: IMAGE_WIDTH, height: IMAGE_HEIGHT, close: closeBitmap })),
        );

        const queue = createCardFaceQueue({ resolveEntry: () => null, preferences: testPreferences() });
        const onReady = vi.fn();
        queue.request({ script: 'FISHING.ADS', tagId: 1 }, onReady);
        await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce());

        // Triggering onversionchange closes DB and clears cached opening promise
        activeDb!.onversionchange?.();
        expect(closeDb).toHaveBeenCalledOnce();

        queue.request({ script: 'MARY.ADS', tagId: 2 }, onReady);
        await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
        expect(openCount).toBe(2);

        queue.destroy();
        expect(closeBitmap).toHaveBeenCalledTimes(2);

        await deleteCardFaceCache();
        expect(deleteDatabase).toHaveBeenCalledWith('jc-card-faces');
    });
});
