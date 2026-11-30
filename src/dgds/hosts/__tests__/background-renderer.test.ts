import { describe, expect, it, vi } from 'vitest';
import { drawBackground, resolveBackgroundRenderState } from '../background-renderer.ts';
import { createBrowserPresentationPolicy } from '../browser-presentation-policy.ts';
import { cacheSpriteCanvas } from '../canvas-graphics.ts';
import type { DgdsGameConfig, DgdsTitleState } from '../../scripting/runtime.ts';

const sprite = (name: string) => {
    const image = { width: 10, height: 10, pixels: [] };
    cacheSpriteCanvas(image, { name } as unknown as HTMLCanvasElement);
    return image;
};

describe('background renderer state resolution', () => {
    it('maps only generic title-state fields when the profile has no resolveState hook', () => {
        const titleState = {
            night: true,
            band: 'dusk',
            x: 4,
            y: 5,
            oceanIndex: 2,
            // Title-owned fields DGDS must not interpret on its own.
            islandLayoutId: 1,
            raft: 2,
        } as DgdsTitleState;
        expect(resolveBackgroundRenderState({ background: {} }, titleState)).toEqual({
            night: true,
            forceNight: undefined,
            band: 'dusk',
            oceanIndex: 2,
            x: 4,
            y: 5,
            presentationKey: undefined,
        });
    });

    it('passes the title state (or an empty one) to the profile resolveState hook', () => {
        const resolveState = vi.fn(() => ({ layoutId: 7 }));
        const game: DgdsGameConfig = { background: { resolveState } };
        expect(resolveBackgroundRenderState(game, null)).toEqual({ layoutId: 7 });
        expect(resolveState).toHaveBeenCalledWith({});
    });

    it('draws the prop and variant layers named by the resolved render state', () => {
        const base = sprite('base');
        const lowLayer = sprite('low-layer');
        const prop = sprite('prop');
        const context = { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
        const state = {
            game: {
                background: {
                    layouts: { 3: { x: 100 } },
                    layers: [{ source: 'bkgRes', frame: 0, x: 0, y: 10 }],
                    prop: { source: 'bkgRaft', positions: { low: { x: 5, y: 6 } } },
                    variants: {
                        low: { staticLayers: [{ source: 'bkgRes', frame: 1, x: 1, y: 2 }], animatedLayers: [] },
                    },
                    resolveState: () => ({ layoutId: 3, variant: 'low', propFrame: 1, y: 20 }),
                },
            },
            bkgOcean: [],
            bkgRes: { images: [base, lowLayer] },
            bkgRaft: { images: [prop] },
            titleState: {},
        } as unknown as Parameters<typeof drawBackground>[0];

        const report = drawBackground(state, context, createBrowserPresentationPolicy({ storage: null }));

        expect(report.layoutId).toBe(3);
        const placements = vi
            .mocked(context.drawImage)
            .mock.calls.map((call) => [(call[0] as unknown as { name: string }).name, call[5], call[6]]);
        expect(placements).toEqual([
            ['prop', 105, 26],
            ['base', 100, 30],
            ['low-layer', 101, 22],
        ]);
    });

    it('cycles a generic animated layer through every frame with the default cadence', () => {
        const frames = sprite('frame');
        let now = 1000;
        const policy = createBrowserPresentationPolicy({ storage: null, now: () => now });
        const presentationKey = {};
        const state = {
            game: {
                background: {
                    layouts: { 1: { x: 0 } },
                    animatedLayers: [{ source: 'bkgRes', frames: [10, 11, 12, 13], x: 0, y: 0 }],
                    resolveState: () => ({ layoutId: 1, presentationKey }),
                },
            },
            bkgOcean: [],
            bkgRes: { images: Array.from({ length: 14 }, () => frames) },
            titleState: {},
        } as unknown as Parameters<typeof drawBackground>[0];
        const context = { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;

        const seen: number[] = [];
        for (let ms = 0; ms <= 600; ms += 20) {
            now = 1000 + ms;
            drawBackground(state, context, policy);
            const counter = policy.backgroundState(presentationKey).waveRegions?.[0] ?? -1;
            if (seen.at(-1) !== counter) seen.push(counter);
        }
        expect(seen).toEqual([0, 1, 2, 3, 0, 1, 2]);
    });

    it('calls resolveState once when the caller passes the resolved view', () => {
        const resolveState = vi.fn(() => ({}));
        const state = { game: { background: { resolveState } }, bkgOcean: [], titleState: {} };
        const view = resolveBackgroundRenderState(state.game, state.titleState);
        drawBackground(
            state,
            { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D,
            createBrowserPresentationPolicy({ storage: null }),
            view,
        );
        expect(resolveState).toHaveBeenCalledOnce();
    });
});
