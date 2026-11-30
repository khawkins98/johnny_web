import { describe, expect, it, vi } from 'vitest';
import { createBrowserFramePresenter } from '../browser-frame-presenter.ts';
import type { BrowserPresentationPolicy } from '../browser-presentation-policy.ts';
import { cacheSpriteCanvas } from '../canvas-graphics.ts';
import type { DgdsRuntimeState } from '../../scripting/runtime.ts';

const createContext = () =>
    ({
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        createImageData: vi.fn((width: number, height: number) => ({
            width,
            height,
            data: new Uint8ClampedArray(width * height * 4),
        })),
        putImageData: vi.fn(),
        fillRect: vi.fn(),
        fillStyle: '',
    }) as unknown as CanvasRenderingContext2D;

const presentationPolicy: BrowserPresentationPolicy = {
    now: () => 0,
    currentHour: () => 12,
    random: () => 0,
    backgroundState: () => ({
        cloudElapsed: 0,
        cloudX: 0,
        cloudOriginX: 0,
        cloudY: 0,
        waveElapsed: 0,
        waveFrame: 0,
    }),
    setting: () => 'off',
};

const createState = () =>
    ({
        scenes: [],
        ttmEnvironments: new Map(),
        ttmSequenceOrder: [],
        bkgScreen: null,
        bkgOcean: [],
        surface: {
            clear: vi.fn(),
            width: 2,
            height: 1,
            bounds: undefined as { x: number; y: number; width: number; height: number } | null | undefined,
            revision: 0,
            pixels: new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0]),
        },
        backgroundId: 0,
        fadingOut: false,
        fadingIn: false,
        fadeOpacity: 0,
        frameDelta: 1000 / 60,
    }) as unknown as DgdsRuntimeState;

describe('browser frame presenter', () => {
    it('owns final composition and Canvas presentation', () => {
        const context = createContext();
        const mainContext = createContext();
        const presenter = createBrowserFramePresenter({ context, mainContext, presentationPolicy });
        const state = createState();

        presenter.present(state, {
            clearForeground: true,
            backgroundOnly: false,
            compose: true,
        });

        expect(context.clearRect).toHaveBeenCalledWith(0, 0, 640, 480);
        expect(mainContext.clearRect).toHaveBeenCalledWith(0, 0, 640, 480);
        expect(context.createImageData).toHaveBeenCalledWith(2, 1);
        expect(context.putImageData).toHaveBeenCalledWith(
            expect.objectContaining({ data: state.surface.pixels }),
            0,
            0,
        );
    });

    it('does not compose when the runtime directive only clears', () => {
        const context = createContext();
        const mainContext = createContext();
        const presenter = createBrowserFramePresenter({ context, mainContext, presentationPolicy });
        const state = createState();

        presenter.present(state, {
            clearForeground: true,
            backgroundOnly: false,
            compose: false,
        });

        expect(context.clearRect).toHaveBeenCalledOnce();
        expect(state.surface.clear).not.toHaveBeenCalled();
        expect(mainContext.clearRect).not.toHaveBeenCalled();
    });

    it('retains the uploaded foreground across controller-only ticks', () => {
        const context = createContext();
        const presenter = createBrowserFramePresenter({
            context,
            mainContext: createContext(),
            presentationPolicy,
        });
        const state = createState();

        presenter.present(state, { clearForeground: false, backgroundOnly: false, compose: true });
        presenter.present(state, { clearForeground: false, backgroundOnly: false, compose: false });

        expect(context.clearRect).toHaveBeenCalledOnce();
        expect(context.putImageData).toHaveBeenCalledOnce();
    });

    it('preserves an interlude frame until the new runtime has visible pixels', () => {
        const context = createContext();
        const state = createState();
        (state.surface as { bounds: null | { x: number; y: number; width: number; height: number } }).bounds = null;
        state.scenes = [{ sceneIdx: 1, tagId: 1, runState: 'running', state: { layerRevision: 0 } } as never];
        const presenter = createBrowserFramePresenter({
            context,
            mainContext: createContext(),
            presentationPolicy,
            preserveInitialForeground: true,
        });

        presenter.present(state, { clearForeground: false, backgroundOnly: false, compose: true });
        expect(context.clearRect).not.toHaveBeenCalled();
        expect(context.putImageData).not.toHaveBeenCalled();

        (state.surface as { bounds: null | { x: number; y: number; width: number; height: number } }).bounds = {
            x: 1,
            y: 1,
            width: 1,
            height: 1,
        };
        state.scenes[0]!.state.layerRevision = 1;
        presenter.present(state, { clearForeground: false, backgroundOnly: false, compose: true });
        expect(context.clearRect).toHaveBeenCalledOnce();
        expect(context.putImageData).toHaveBeenCalledOnce();
    });

    it('reuses an unchanged retained composition', () => {
        const context = createContext();
        const mainContext = createContext();
        const presenter = createBrowserFramePresenter({ context, mainContext, presentationPolicy });
        const state = createState();
        const directive = {
            clearForeground: true,
            backgroundOnly: false,
            compose: true,
        };

        presenter.present(state, directive);
        presenter.present(state, directive);

        expect(context.putImageData).toHaveBeenCalledOnce();
        expect(mainContext.clearRect).toHaveBeenCalledTimes(2);
    });

    it('owns fade rendering and fade-in progression', () => {
        const context = createContext();
        const presenter = createBrowserFramePresenter({
            context,
            mainContext: createContext(),
            presentationPolicy,
        });
        const state = {
            ...createState(),
            fadingIn: true,
            fadeOpacity: 0.5,
            frameDelta: 100,
        };

        presenter.present(state, {
            clearForeground: false,
            backgroundOnly: false,
            compose: true,
        });

        expect(context.fillRect).toHaveBeenCalledWith(0, 0, 640, 480);
        expect(state.fadeOpacity).toBeCloseTo(0.25);
    });

    it('keeps a completed fade-out drawn until the ADS controller advances', () => {
        const context = createContext();
        const presenter = createBrowserFramePresenter({ context, mainContext: createContext(), presentationPolicy });
        const state = { ...createState(), fadingOut: true, fadeOpacity: 1 };
        const directive = { clearForeground: false, backgroundOnly: false, compose: true };
        presenter.present(state, directive);
        presenter.present(state, directive);
        expect(context.fillRect).toHaveBeenCalledTimes(2);
        expect(state.fadingOut).toBe(true);
        expect(state.fadeOpacity).toBe(1);
    });

    it('decorates the background after drawing it', () => {
        const mainContext = createContext();
        const backgroundDecorator = vi.fn();
        const presenter = createBrowserFramePresenter({
            context: createContext(),
            mainContext,
            presentationPolicy,
            backgroundDecorator,
        });
        const state = createState();

        presenter.presentBackground(state);

        expect(backgroundDecorator).toHaveBeenCalledWith(state, mainContext);
    });

    it('resolves a single-source title state once per traced frame and reports one cloud count', () => {
        const clouds = [
            { frame: 0, x: 0, y: 0 },
            { frame: 0, x: 10, y: 0 },
        ];
        // A non-idempotent resolver: two clouds on its first call, none after.
        const resolveState = vi.fn().mockReturnValueOnce({ layoutId: 1, driftingSprites: clouds }).mockReturnValue({
            layoutId: 1,
            driftingSprites: [],
        });
        const records: Array<[string, Record<string, unknown>]> = [];
        const state = Object.assign(createState(), {
            game: {
                background: {
                    layouts: { 1: { x: 0 } },
                    driftingSprite: { source: 'bkgRes', frames: [0] },
                    resolveState,
                },
            },
            titleState: {},
            trace: { record: (kind: string, data: Record<string, unknown>) => records.push([kind, data]) },
        }) as unknown as DgdsRuntimeState;
        const presenter = createBrowserFramePresenter({
            context: createContext(),
            mainContext: createContext(),
            presentationPolicy,
        });

        presenter.present(state, { clearForeground: false, backgroundOnly: false, compose: true });

        expect(resolveState).toHaveBeenCalledOnce();
        const [, record] = records.find(([kind]) => kind === 'browser-presentation')!;
        expect(record.cloudCount).toBe(2);
        expect((record.background as { cloudCount: number }).cloudCount).toBe(2);
    });

    it.each([
        ['traced', true],
        ['untraced', false],
    ])('resolves a child TTM background sharing the parent game and title state once (%s)', (_label, traced) => {
        const clouds = [
            { frame: 0, x: 0, y: 0 },
            { frame: 0, x: 10, y: 0 },
        ];
        // A non-idempotent resolver: two clouds on its first call, none after.
        const resolveState = vi.fn().mockReturnValueOnce({ layoutId: 1, driftingSprites: clouds }).mockReturnValue({
            layoutId: 1,
            driftingSprites: [],
        });
        const game = {
            background: { layouts: { 1: { x: 0 } }, driftingSprite: { source: 'bkgRes', frames: [0] }, resolveState },
        };
        const titleState = {};
        const cloudImage = { width: 1, height: 1, pixels: [] };
        cacheSpriteCanvas(cloudImage, { name: 'cloud' } as unknown as HTMLCanvasElement);
        const child = {
            game,
            titleState,
            layerRevision: 0,
            bkgScreen: { images: [] },
            bkgOcean: [],
            bkgRes: { images: [cloudImage] },
        };
        const records: Array<[string, Record<string, unknown>]> = [];
        const state = Object.assign(createState(), {
            game,
            titleState,
            scenes: [{ sceneIdx: 1, tagId: 1, runState: 'running', state: child }],
            trace: traced
                ? { record: (kind: string, data: Record<string, unknown>) => records.push([kind, data]) }
                : undefined,
        }) as unknown as DgdsRuntimeState;
        const mainContext = createContext();
        const presenter = createBrowserFramePresenter({ context: createContext(), mainContext, presentationPolicy });

        presenter.present(state, { clearForeground: false, backgroundOnly: false, compose: true });

        expect(resolveState).toHaveBeenCalledOnce();
        expect(mainContext.drawImage).toHaveBeenCalledTimes(2);
        if (traced) {
            const [, record] = records.find(([kind]) => kind === 'browser-presentation')!;
            expect(record.cloudCount).toBe(2);
            expect((record.background as { cloudCount: number }).cloudCount).toBe(2);
        }
    });
});
