import { describe, expect, it } from 'vitest';
import { composeTtmFrame, pruneEnvironmentBackground } from '../composition.ts';
import type { CompositionStateLike } from '../composition.ts';
import { FrameOperationType } from '../frame-operation.ts';
import type { FrameOperation } from '../frame-operation.ts';
import { createRecordingSurface } from '../surface.ts';

describe('DGDS frame composition', () => {
    it('clears the raster then replays each ACTIVE scene frame in z-order; finished scenes vanish', () => {
        const surface = createRecordingSurface();
        const fill = (x: number): FrameOperation => ({
            type: FrameOperationType.FILL_RECT,
            x,
            y: 10,
            width: 5,
            height: 5,
            color: 'white',
            tick: null,
            sceneIdx: null,
            tagId: null,
        });
        const state = {
            surface,
            scenes: [
                {
                    sceneIdx: 1,
                    tagId: 2,
                    sequenceKey: '1:2',
                    runState: 'running',
                    state: { surface, saveBkg: [], res: [], frameOps: [fill(10)] },
                },
                {
                    sceneIdx: 1,
                    tagId: 3,
                    sequenceKey: '1:3',
                    runState: 'finished',
                    state: { surface, saveBkg: [], res: [], frameOps: [fill(50)] },
                },
            ],
        } as unknown as CompositionStateLike;

        composeTtmFrame(state);

        expect(surface.commands[0]!.operation).toBe('clear');
        expect(surface.commands.filter((command) => command.operation === 'fillRect')).toEqual([
            { operation: 'fillRect', x: 10, y: 10, width: 5, height: 5, color: 'white' },
        ]);
    });

    it('records a composition trace event only when tracing is active', () => {
        const events: Array<{ type: string; payload: Record<string, unknown> | undefined }> = [];
        const state: CompositionStateLike = {
            surface: createRecordingSurface(),
            tick: 7,
            trace: { active: true, record: (type, payload) => events.push({ type, payload }) },
        };

        composeTtmFrame(state);

        expect(events).toEqual([{ type: 'composition', payload: { tick: 7 } }]);
    });

    it('composeTtmFrame draws live STORE_AREA plates under the actors, skips pruned ones', () => {
        const surface = createRecordingSurface();
        const stored = createRecordingSurface();
        const other = createRecordingSurface();
        const state = {
            surface,
            scenes: [],
            ttmEnvironments: new Map([
                [3, { assets: { saveBkg: [{ canDraw: true, surface: stored }] } }],
                [4, { assets: { saveBkg: [{ canDraw: false, surface: other }] } }],
            ]),
        } as unknown as CompositionStateLike;
        composeTtmFrame(state);
        expect(surface.commands.some((c) => c.operation === 'clear')).toBe(true);
        expect(surface.commands.filter((c) => c.operation === 'drawSurface')).toEqual([
            { operation: 'drawSurface', source: stored, rect: undefined },
        ]);
    });

    it('prune clears the environment background canDraw flag', () => {
        const stored = {
            canDraw: true,
            surface: createRecordingSurface(),
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            revision: 0,
        };
        const state: CompositionStateLike = { ttmEnvironments: new Map([[3, { assets: { saveBkg: [stored] } }]]) };
        pruneEnvironmentBackground(state, 3);
        expect(stored.canDraw).toBe(false);
    });
});
