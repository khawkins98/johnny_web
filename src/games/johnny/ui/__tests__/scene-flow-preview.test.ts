// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const { getDebugStateMock, createPreviewCanvasMock, createJohnnyPreviewRuntimeMock } = vi.hoisted(() => ({
    getDebugStateMock: vi.fn(() => null),
    createPreviewCanvasMock: vi.fn(),
    createJohnnyPreviewRuntimeMock: vi.fn(),
}));

vi.mock('../../../dgds/hosts/browser-process.ts', () => ({
    __DEBUG__: {
        getState: getDebugStateMock,
    },
}));

vi.mock('../preview-runtime.ts', () => ({
    createPreviewCanvas: createPreviewCanvasMock,
    createJohnnyPreviewRuntime: createJohnnyPreviewRuntimeMock,
}));

import { mountSceneFlowPreview, sceneFlowPreviewTitleState } from '../scene-flow-preview.ts';
import { createMemoryStorage, createPreferencesStore } from '../../state/preferences-store.ts';

const testPreferences = () => createPreferencesStore({ storage: createMemoryStorage() });

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
});

describe('embedded scene preview clock context', () => {
    const setup = () => {
        const live = {
            data: { name: 'MISCGAG.ADS', scenes: [{ tagId: { id: 1 } }] },
            currentScene: 0,
            titleState: { storyDay: 2, tidePhase: 0, band: null, night: false },
        };
        const titleState = { storyDay: 2, tidePhase: 12, band: 'night', night: true };
        const sequenceTools = { preview: vi.fn(() => ({ titleState })) };
        return { live, sequenceTools, titleState, script: 'MISCGAG.ADS', gagTag: 1, storyDay: 2 };
    };

    it('does not reuse the daytime live sky when the same gag is browsed at Night', () => {
        const options = setup();
        expect(sceneFlowPreviewTitleState({ ...options, band: 'night' } as never)).toBe(options.titleState);
        expect(options.sequenceTools.preview).toHaveBeenCalledWith('MISCGAG.ADS', 1, { storyDay: 2, band: 'night' });
        expect(options.live.titleState.night).toBe(false);
    });

    it('reuses the live island in the same day and phase band', () => {
        const options = setup();
        const state = sceneFlowPreviewTitleState({ ...options, band: 'early' } as never);
        expect(state).toEqual({ ...options.live.titleState, band: 'early' });
        expect(options.live.titleState.band).toBeNull();
        expect(options.sequenceTools.preview).not.toHaveBeenCalled();
    });

    it('pins a reused Late day sky even when the configured local clock would show night', () => {
        const options = setup();
        options.live.titleState.tidePhase = 8; // 21:00 with the default 09:00 offset.
        const state = sceneFlowPreviewTitleState({ ...options, band: 'late' } as never);
        expect(state).toMatchObject({ band: 'late', night: false, tidePhase: 8 });
        expect(options.live.titleState.band).toBeNull();
        expect(options.sequenceTools.preview).not.toHaveBeenCalled();
    });

    it('does not reuse the same gag on a different browsing day', () => {
        const options = setup();
        sceneFlowPreviewTitleState({ ...options, storyDay: 3, band: 'early' } as never);
        expect(options.sequenceTools.preview).toHaveBeenCalledWith('MISCGAG.ADS', 1, { storyDay: 3, band: 'early' });
    });
});

function setupPreviewDom() {
    const host = document.createElement('div');
    document.body.append(host);

    const frames = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const raf = vi.fn((cb: FrameRequestCallback) => {
        const id = nextId++;
        frames.set(id, cb);
        return id;
    });
    const caf = vi.fn((id: number) => {
        frames.delete(id);
    });
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', caf);

    const makeLayerContext = (alphaCount = 0) => {
        const data = new Uint8ClampedArray(640 * 480 * 4);
        for (let i = 0; i < alphaCount; i++) data[i * 4 + 3] = 255;
        return {
            clearRect: vi.fn(),
            drawImage: vi.fn(),
            getImageData: vi.fn(() => ({ data })),
        };
    };

    const bgCtx = makeLayerContext(0);
    const heldCtx = makeLayerContext(0);
    const fgCtx = makeLayerContext(0);
    const contexts = [bgCtx, heldCtx, fgCtx];
    let created = 0;

    createPreviewCanvasMock.mockImplementation(
        ({ host: targetHost, ariaHidden }: { host?: HTMLElement | null; ariaHidden?: boolean } = {}) => {
            const canvas = document.createElement('canvas');
            if (ariaHidden) canvas.setAttribute('aria-hidden', 'true');
            targetHost?.append(canvas);
            const context = contexts[created++] ?? makeLayerContext(0);
            return { canvas, context };
        },
    );

    return {
        host,
        bgCtx,
        heldCtx,
        fgCtx,
        raf,
        caf,
        runNextFrame: (now: number) => {
            const next = frames.entries().next();
            if (next.done) return false;
            const [id, cb] = next.value;
            frames.delete(id);
            cb(now);
            return true;
        },
        pendingFrameCount: () => frames.size,
    };
}

describe('mountSceneFlowPreview', () => {
    it('mounts 3 aria-hidden canvases, passes resolved titleState, and cleans up on destroy()', () => {
        const dom = setupPreviewDom();
        const titleState = { storyDay: 4, tidePhase: 2, band: 'early', night: false };
        getDebugStateMock.mockReturnValue(null);
        createJohnnyPreviewRuntimeMock.mockReturnValue({
            runtime: {
                state: { surface: { bounds: null } },
                tick: vi.fn(() => ({ completed: false, presentation: {} })),
            },
            presenter: { present: vi.fn(), clear: vi.fn() },
            routeStepper: null,
        });

        const handle = mountSceneFlowPreview({
            host: dom.host,
            resolveEntry: () => ({}),
            sequenceTools: { preview: () => ({ titleState }) },
            preferences: testPreferences(),
            script: 'FISHING.ADS',
            gagTag: 2,
            slot: 1,
            tag: 10,
            storyDay: 4,
            band: 'early',
        });

        expect(dom.host.children).toHaveLength(3);
        for (const child of [...dom.host.children]) {
            expect(child.tagName).toBe('CANVAS');
            expect(child.getAttribute('aria-hidden')).toBe('true');
        }
        expect(createJohnnyPreviewRuntimeMock).toHaveBeenCalledWith(
            expect.objectContaining({
                script: 'FISHING.ADS',
                adsSceneTag: 2,
                titleState,
                previewRoute: { slot: 1, tag: 10, route: undefined },
            }),
        );
        expect(dom.raf).toHaveBeenCalledTimes(1);

        handle.destroy();
        expect(dom.caf).toHaveBeenCalledWith(1);
        expect(dom.host.children).toHaveLength(0);
    });

    it('replays prefix route segments, captures heldFrame, and hides heldFrame once foreground draws', () => {
        const dom = setupPreviewDom();
        let stepperIndex = 0;
        let prefixCalls = 0;
        const tick = vi.fn(() => {
            prefixCalls += 1;
            if (prefixCalls === 1) stepperIndex = 1;
            return { completed: false, presentation: {} };
        });
        const present = vi.fn();
        const clear = vi.fn();
        const state = { surface: { bounds: { x: 0, y: 0, width: 10, height: 10 } } };
        createJohnnyPreviewRuntimeMock.mockReturnValue({
            runtime: { state, tick },
            presenter: { present, clear },
            routeStepper: {
                routeLength: 2,
                index: () => stepperIndex,
            },
        });

        const handle = mountSceneFlowPreview({
            host: dom.host,
            resolveEntry: () => ({}),
            preferences: testPreferences(),
            script: 'BUILDING.ADS',
            gagTag: 5,
            slot: 2,
            tag: 20,
            route: [
                { slot: 1, tag: 10 },
                { slot: 2, tag: 20 },
            ],
            storyDay: 1,
        });

        // Prefix loop ran 1 tick, captured held pose, and cleared presenter before rAF.
        expect(tick).toHaveBeenCalledTimes(1);
        expect(dom.heldCtx.clearRect).toHaveBeenCalledWith(0, 0, 640, 480);
        expect(dom.heldCtx.drawImage).toHaveBeenCalledWith(dom.host.children[2], 0, 0);
        expect(clear).toHaveBeenCalledTimes(1);

        const heldFrame = dom.host.children[1] as HTMLCanvasElement;
        expect(heldFrame.style.visibility).toBe('');

        // Frame 1 establishes lastTime; Frame 2 advances with opaque foreground pixels (> 400).
        const fgPixels = new Uint8ClampedArray(640 * 480 * 4);
        for (let i = 0; i < 405; i++) fgPixels[i * 4 + 3] = 255;
        dom.fgCtx.getImageData.mockReturnValue({ data: fgPixels });

        expect(dom.runNextFrame(1000)).toBe(true);
        expect(dom.runNextFrame(1020)).toBe(true);
        expect(heldFrame.style.visibility).toBe('hidden');
        handle.destroy();
    });

    it('caps per-frame ticks at 5 and stops scheduling when completed', () => {
        const dom = setupPreviewDom();
        let count = 0;
        const tick = vi.fn(() => {
            count += 1;
            return { completed: count >= 7, presentation: {} };
        });
        createJohnnyPreviewRuntimeMock.mockReturnValue({
            runtime: { state: { surface: { bounds: null } }, tick },
            presenter: { present: vi.fn(), clear: vi.fn() },
            routeStepper: null,
        });

        mountSceneFlowPreview({
            host: dom.host,
            resolveEntry: () => ({}),
            preferences: testPreferences(),
            script: 'MARY.ADS',
            gagTag: 3,
            slot: 1,
            tag: 3,
            storyDay: 2,
        });

        dom.runNextFrame(1000);
        expect(tick).not.toHaveBeenCalled();

        // Large delta (1000ms) is clamped to 100ms -> max 5 ticks of 20ms.
        dom.runNextFrame(2000);
        expect(tick).toHaveBeenCalledTimes(5);
        expect(dom.pendingFrameCount()).toBe(1);

        // Next frame finishes on tick 7 and stops scheduling further rAF callbacks.
        dom.runNextFrame(2100);
        expect(tick).toHaveBeenCalledTimes(7);
        expect(dom.pendingFrameCount()).toBe(0);
    });

    it('invokes onError and halts animation loop if runtime.tick throws', () => {
        const dom = setupPreviewDom();
        const onError = vi.fn();
        createJohnnyPreviewRuntimeMock.mockReturnValue({
            runtime: {
                state: { surface: { bounds: null } },
                tick: vi.fn(() => {
                    throw new Error('boom');
                }),
            },
            presenter: { present: vi.fn(), clear: vi.fn() },
            routeStepper: null,
        });

        mountSceneFlowPreview({
            host: dom.host,
            resolveEntry: () => ({}),
            preferences: testPreferences(),
            script: 'SUZY.ADS',
            gagTag: 1,
            slot: 1,
            tag: 1,
            storyDay: 1,
            onError,
        });

        dom.runNextFrame(100);
        dom.runNextFrame(140);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(dom.pendingFrameCount()).toBe(0);
    });
});
