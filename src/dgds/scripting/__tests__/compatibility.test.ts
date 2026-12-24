import { describe, expect, it, vi } from 'vitest';
import { createBrowserPresentationPolicy } from '../../hosts/browser-presentation-policy.ts';
import { cacheSpriteCanvas } from '../../hosts/canvas-graphics.ts';
import { drawBackground } from '../../hosts/background-renderer.ts';
import { createFrameBoundary } from '../frame-timing.ts';
import { createTimingCompatibility } from '../timing-compatibility.ts';
import { loadOcean, loadScreen } from '../background-resources.ts';
import type { BackgroundResourceStateLike } from '../background-resources.ts';
import type { DgdsRuntimeState } from '../runtime.ts';
import { johnnyCastaway } from '../../../games/johnny/manifest.ts';
import { resolveJohnnyBackgroundState } from '../../../games/johnny/title-state.ts';

describe('browser presentation policy', () => {
    it('reads settings with a fallback', () => {
        const storage = { getItem: (key: string) => (key === 'enabled' ? 'on' : null) };
        const policy = createBrowserPresentationPolicy({ storage });

        expect(policy.setting('enabled', 'off')).toBe('on');
        expect(policy.setting('missing', 'off')).toBe('off');
    });

    it('survives unavailable browser storage', () => {
        const storage = {
            getItem: () => {
                throw new Error('blocked');
            },
        };
        const policy = createBrowserPresentationPolicy({ storage });
        expect(policy.setting('anything', 'fallback')).toBe('fallback');
    });
});

describe('frame timing compatibility', () => {
    it('keeps the authored delay on the original 16 ms game clock', () => {
        const timing = createTimingCompatibility();

        expect(timing.mapFrameBoundary(createFrameBoundary(9))).toMatchObject({
            authoredDelayTicks: 9,
            holdTicks: 9,
        });
        expect(timing.mapFrameBoundary(createFrameBoundary(0))).toMatchObject({
            authoredDelayTicks: 0,
            holdTicks: 0,
        });
    });

    it('maps negative ADS ADD deadlines from the original 16ms clock', () => {
        const timing = createTimingCompatibility();
        expect(timing.mapTimeLimit(3)).toBe(3);
        expect(timing.mapTimeLimit(180)).toBe(144);
        expect(timing.mapTimeLimit(230)).toBe(184);
    });

    it('applies named compatibility patches outside the faithful directive', () => {
        const timing = createTimingCompatibility({
            profile: 'test-double-speed',
            patches: [{ name: 'halve-holds', map: (ticks) => Math.ceil(ticks / 2) }],
        });
        const boundary = createFrameBoundary(9);

        expect(timing.mapFrameBoundary(boundary)).toEqual({
            authoredDelayTicks: 9,
            holdTicks: 5,
            profile: 'test-double-speed',
            patches: ['halve-holds'],
        });
        expect(boundary.delayTicks).toBe(9);
    });
});

describe('deterministic background compatibility', () => {
    it('resolves screen behavior from injected game metadata', () => {
        const state: BackgroundResourceStateLike = {
            game: {
                background: {
                    screens: { 'CUSTOM.SCR': 7 },
                    assets: [],
                    oceans: [],
                },
            },
            resourceProvider: { resolve: () => undefined },
            bkgScreen: null,
            bkgOcean: [],
            random: () => 0,
        };

        loadScreen(state, 'CUSTOM.SCR');

        expect(state.backgroundId).toBe(7);
    });

    it('advances clouds and waves from injected time and settings', () => {
        let now = 1000;
        const policy = createBrowserPresentationPolicy({
            storage: { getItem: (key) => (key === 'jc-clouds' || key === 'jc-waves' ? 'on' : null) },
            now: () => now,
            random: () => 0.5,
        });
        const state = {
            game: johnnyCastaway,
            backgroundId: 1,
            bkgScreen: null,
            bkgOcean: [],
            bkgRes: null,
            cloudElapsed: 900,
            cloudX: 10,
            waveElapsed: 900,
            waveFrame: 2,
        } as unknown as DgdsRuntimeState;

        drawBackground(state, {} as CanvasRenderingContext2D, policy);
        now = 1801;
        drawBackground(state, {} as CanvasRenderingContext2D, policy);

        expect(policy.backgroundState(state)).toMatchObject({
            cloudX: 9,
            cloudOriginX: 10,
            cloudElapsed: 2121,
            waveRegions: [0, 0, 2],
            waveStart: 1000,
            waveStepClock: 48,
        });
        expect(state).toMatchObject({
            cloudX: 10,
            cloudElapsed: 900,
            waveFrame: 2,
            waveElapsed: 900,
        });
    });

    it('starts animated waves on the bake frames and steps one counter per expired countdown (FUN_1010_0e74)', () => {
        let now = 1000;
        const policy = createBrowserPresentationPolicy({
            storage: { getItem: (key) => (key === 'jc-waves' ? 'on' : null) },
            now: () => now,
            random: () => 0.5,
        });
        const run = (lowTide: boolean) => {
            const presentationKey = {};
            const state = {
                game: johnnyCastaway,
                backgroundId: 1,
                bkgScreen: null,
                bkgOcean: [],
                bkgRes: null,
                titleState: { presentationKey, island: true, islandLayoutId: 1, clouds: [], waves: true, lowTide },
            } as unknown as DgdsRuntimeState;
            const seen: Array<[number, number[]]> = [];
            for (let ms = 0; ms <= 600; ms += 20) {
                now = 1000 + ms;
                drawBackground(state, {} as CanvasRenderingContext2D, policy);
                const regions = policy.backgroundState(presentationKey).waveRegions ?? [];
                if (seen.length === 0 || seen.at(-1)![1].join() !== regions.join()) seen.push([ms, [...regions]]);
            }
            return seen;
        };

        expect(run(false)).toEqual([
            [0, [0, 2, 2]],
            [120, [0, 0, 2]],
            [180, [0, 0, 0]],
            [280, [1, 0, 0]],
            [400, [1, 1, 0]],
            [500, [1, 1, 1]],
            [560, [2, 1, 1]],
        ]);
        expect(run(true).slice(0, 4)).toEqual([
            [0, [0, 2, 2, 0]],
            [120, [0, 0, 2, 0]],
            [180, [0, 0, 0, 0]],
            [280, [1, 0, 0, 1]],
        ]);
    });

    it('holds the waves on their bake frames when the batch stills them (titleState.waves false)', () => {
        let now = 1000;
        const policy = createBrowserPresentationPolicy({
            storage: { getItem: (key) => (key === 'jc-waves' ? 'on' : null) },
            now: () => now,
            random: () => 0.5,
        });
        const presentationKey = {};
        const state = {
            game: johnnyCastaway,
            backgroundId: 1,
            bkgScreen: null,
            bkgOcean: [],
            bkgRes: null,
            titleState: { presentationKey, island: true, islandLayoutId: 1, clouds: [], waves: false, lowTide: true },
        } as unknown as DgdsRuntimeState;

        drawBackground(state, {} as CanvasRenderingContext2D, policy);
        now = 5000;
        drawBackground(state, {} as CanvasRenderingContext2D, policy);

        expect(policy.backgroundState(presentationKey)).toMatchObject({ waveRegions: [0, 2, 2, 0] });
    });

    it('keeps persistent cloud drift independent of each ADS runtime random origin', () => {
        let now = 1000;
        const presentationKey = {};
        const policy = createBrowserPresentationPolicy({
            storage: { getItem: (key) => (key === 'jc-clouds' ? 'on' : null) },
            now: () => now,
            random: () => 0,
        });
        const makeState = (cloudX: number) =>
            ({
                game: johnnyCastaway,
                backgroundId: 1,
                bkgScreen: null,
                bkgOcean: [],
                bkgRes: null,
                cloudElapsed: 900,
                cloudX,
                titleState: { presentationKey, island: true, islandLayoutId: 1, clouds: [] },
            }) as unknown as DgdsRuntimeState;

        const first = drawBackground(makeState(100), {} as CanvasRenderingContext2D, policy);
        now = 1001;
        const second = drawBackground(makeState(500), {} as CanvasRenderingContext2D, policy);

        expect(first.cloudDrift).toBe(0);
        expect(second.cloudDrift).toBe(-1);
        expect(policy.backgroundState(presentationKey)).toMatchObject({ cloudOriginX: 0, cloudX: -1 });
    });

    it.each([false, true])('drifts clouds with the wind and wraps each one alone (blowing right: %s)', (flipX) => {
        let now = 1000;
        const policy = createBrowserPresentationPolicy({
            storage: { getItem: (key) => (key === 'jc-clouds' ? 'on' : null) },
            now: () => now,
            random: () => 0,
        });
        const width = 128;
        const image = { width, height: 36, pixels: [] };
        cacheSpriteCanvas(image, {} as HTMLCanvasElement);
        const images: unknown[] = [];
        images[15] = image;
        const starts = [0, 200, 500];
        const state = {
            game: johnnyCastaway,
            backgroundId: 1,
            bkgScreen: null,
            bkgOcean: [],
            bkgRes: { images },
            titleState: {
                presentationKey: {},
                island: true,
                islandLayoutId: 1,
                clouds: starts.map((x) => ({ frame: 15, x, y: 5, flipX })),
            },
        } as unknown as DgdsRuntimeState;
        let xs: number[] = [];
        // Mirrored sprites are placed by translate(), plain ones by drawImage(); clouds are drawn first.
        const context = {
            save() {},
            restore() {},
            scale() {},
            translate: (x: number) => xs.push(x - width - 1),
            drawImage: (_canvas: unknown, ...args: number[]) => {
                if (args.length === 8) xs.push(args[4]!);
            },
        } as unknown as CanvasRenderingContext2D;
        let previous: number[] | null = null;
        let everEmpty = false;
        for (let step = 0; step < 4000; step++) {
            xs = [];
            drawBackground(state, context, policy);
            const clouds = xs.slice(0, starts.length);
            clouds.forEach((x, i) => {
                const moved = previous ? x - previous[i]! : 0;
                // One pixel with the wind, or a hop between the two off-screen edges.
                if (Math.abs(moved) > 1)
                    expect([previous![i]!, x].map((v) => v <= 1 - width || v >= 639)).toEqual([true, true]);
                else expect(moved * (flipX ? 1 : -1)).toBeGreaterThanOrEqual(0);
            });
            if (clouds.every((x) => x <= -width || x >= 640)) everEmpty = true;
            previous = clouds;
            now += 1;
        }
        expect(everEmpty).toBe(false);
    });

    it('draws static clouds, a mirrored one a pixel right of its slot x', () => {
        const policy = createBrowserPresentationPolicy({
            storage: { getItem: () => null },
            now: () => 0,
            random: () => 0,
        });
        const calls: unknown[][] = [];
        const context = {
            save: () => calls.push(['save']),
            restore: () => calls.push(['restore']),
            translate: (x: number, y: number) => calls.push(['translate', x, y]),
            scale: (x: number, y: number) => calls.push(['scale', x, y]),
            drawImage: (canvas: { id: string }, ...args: unknown[]) => calls.push(['drawImage', canvas.id, ...args]),
        } as unknown as CanvasRenderingContext2D;
        const sprite = (id: string, width: number, height: number) => {
            const img = { width, height, pixels: [] };
            cacheSpriteCanvas(img, { id } as unknown as HTMLCanvasElement);
            return img;
        };
        const images: unknown[] = [];
        images[15] = sprite('small', 128, 36);
        images[16] = sprite('medium', 192, 57);
        const state = {
            game: johnnyCastaway,
            backgroundId: 1,
            bkgScreen: null,
            bkgOcean: [],
            bkgRes: { images },
            titleState: {
                presentationKey: {},
                island: true,
                islandLayoutId: 1,
                clouds: [
                    { frame: 15, x: 322, y: 55, flipX: true },
                    { frame: 16, x: 10, y: 5, flipX: false },
                ],
            },
        } as unknown as DgdsRuntimeState;

        drawBackground(state, context, policy);

        expect(calls.slice(0, 6)).toEqual([
            ['save'],
            ['translate', 322 + 1 + 128, 55],
            ['scale', -1, 1],
            ['drawImage', 'small', 0, 0],
            ['restore'],
            ['drawImage', 'medium', 0, 0, 192, 57, 10, 5, 192, 57],
        ]);
    });

    it('selects deterministic authored day and night oceans', () => {
        const oceans = ['day-0', 'day-1', 'day-2', 'night'];
        const state = {
            game: johnnyCastaway,
            resourceProvider: { resolve: () => undefined },
            bkgOcean: oceans,
            random: () => 0.5,
            isNightMode: false,
            bkgScreen: null,
        } as unknown as BackgroundResourceStateLike;

        loadOcean(state);
        expect(state.bkgScreen).toBe('day-1');

        state.isNightMode = true;
        loadOcean(state);
        expect(state.bkgScreen).toBe('night');
    });

    it('applies local time as a non-mutating presentation override', () => {
        const dayCanvas = { name: 'day' } as unknown as HTMLCanvasElement;
        const nightCanvas = { name: 'night' } as unknown as HTMLCanvasElement;
        const dayImg = { width: 1, height: 1, pixels: [] };
        const nightImg = { width: 1, height: 1, pixels: [] };
        cacheSpriteCanvas(dayImg, dayCanvas);
        cacheSpriteCanvas(nightImg, nightCanvas);
        const day = { images: [dayImg] };
        const night = { images: [nightImg] };
        const context = { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
        const state = {
            game: johnnyCastaway,
            bkgScreen: day,
            bkgOcean: [day, day, day, night],
            dayOceanIndex: 0,
            backgroundId: 0,
        } as unknown as DgdsRuntimeState;
        const policy = createBrowserPresentationPolicy({
            storage: { getItem: (key) => (key === 'jc-time' ? 'local' : null) },
            currentHour: () => 22,
        });

        drawBackground(state, context, policy);

        expect(context.drawImage).toHaveBeenCalledWith(nightCanvas, 0, 0);
        expect(state.bkgScreen).toBe(day);
    });

    it.each([
        ['original', 21, null, false, false],
        ['local', 21, null, false, true],
        ['local', 12, 'night', true, true],
        ['local', 21, 'early', false, false],
        ['local', 12, 'early', true, true],
        ['local', 5, null, false, true],
        ['local', 6, null, false, false],
        ['local', 17, null, false, false],
        ['local', 18, null, false, true],
    ])('renders mode %s at %i with timeline band %s', (mode, hour, band, nightSky, expectedNight) => {
        const dayCanvas = { name: 'day' } as unknown as HTMLCanvasElement;
        const nightCanvas = { name: 'night' } as unknown as HTMLCanvasElement;
        const dayImg = { width: 1, height: 1, pixels: [] };
        const nightImg = { width: 1, height: 1, pixels: [] };
        cacheSpriteCanvas(dayImg, dayCanvas);
        cacheSpriteCanvas(nightImg, nightCanvas);
        const day = { images: [dayImg] };
        const night = { images: [nightImg] };
        const context = { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
        const state = {
            game: johnnyCastaway,
            bkgScreen: day,
            bkgOcean: [day, day, day, night],
            backgroundId: 0,
            titleState: { band, night: nightSky, forceNight: band === 'early' && nightSky },
        } as unknown as DgdsRuntimeState;
        drawBackground(
            state,
            context,
            createBrowserPresentationPolicy({
                storage: { getItem: () => mode },
                currentHour: () => hour,
            }),
        );
        expect(context.drawImage).toHaveBeenCalledWith(expectedNight ? nightCanvas : dayCanvas, 0, 0);
    });

    it('keeps host-owned island placement independent of a child TTM background id', () => {
        const islandCanvas = { name: 'island' } as unknown as HTMLCanvasElement;
        const islandImg = { width: 10, height: 10, pixels: [] };
        cacheSpriteCanvas(islandImg, islandCanvas);
        const island = { images: [islandImg] };
        const context = { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
        const state = {
            game: {
                background: {
                    layouts: { 1: { x: 288 }, 2: { x: 16 } },
                    layers: [{ source: 'bkgRes', frame: 0, x: 0, y: 279 }],
                    settings: { driftingSprites: 'clouds', animatedLayers: 'waves', time: 'time' },
                    resolveState: resolveJohnnyBackgroundState,
                },
            },
            bkgOcean: [],
            bkgRes: island,
            backgroundId: 2,
            titleState: { island: true, islandLayoutId: 1, x: -272, presentationKey: {}, clouds: [] },
        } as unknown as DgdsRuntimeState;

        drawBackground(state, context, createBrowserPresentationPolicy({ storage: null, random: () => 0 }));

        expect(context.drawImage).toHaveBeenCalledWith(islandCanvas, 0, 0, 10, 10, 16, 279, 10, 10);
    });
});
