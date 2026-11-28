import { describe, expect, it } from 'vitest';
import { beginSceneFrame } from '../scene-frame.ts';
import type { BeginSceneFrameStateLike } from '../scene-frame.ts';
import { createRecordingSurface } from '../surface.ts';
import { createTraceRecorder } from '../trace.ts';
import { presentSurfaceFrameOperation } from '../surface-frame-presenter.ts';
import type { FrameOperation } from '../frame-operation.ts';

describe('logical scene frames', () => {
    it('starts a fresh frame: resets the scene draw list + emits boundary/trace, never touches the raster', () => {
        const surface = createRecordingSurface();
        const trace = createTraceRecorder();
        const state = {
            surface,
            frameOps: [{ type: 'fill-rect', x: 0, y: 0, width: 1, height: 1 }],
            trace,
            sceneIdx: 5,
            tagId: 21,
            frameOperations: [] as FrameOperation[],
            presentFrameOperation: presentSurfaceFrameOperation as never,
            root: undefined as unknown,
        };
        state.root = state;

        beginSceneFrame(state as unknown as BeginSceneFrameStateLike, 0);

        expect(surface.commands).toEqual([]);
        expect(state.frameOps).toEqual([]);
        expect(trace.snapshot()[0]).toMatchObject({
            type: 'scene-frame-begin',
            sceneIdx: 5,
            tagId: 21,
            restoreSlot: 0,
        });
        expect(state.frameOperations).toMatchObject([
            {
                type: 'begin-scene-frame',
                restoreSlot: 0,
                sceneIdx: 5,
                tagId: 21,
            },
        ]);
    });

    it('does nothing to the raster when the slot has no saved region', () => {
        const surface = createRecordingSurface();
        const state = {
            surface,
            layerRevision: 4,
            frameOperations: [] as FrameOperation[],
            presentFrameOperation: presentSurfaceFrameOperation as never,
            root: undefined as unknown,
        };
        state.root = state;

        beginSceneFrame(state as unknown as BeginSceneFrameStateLike, 0);

        expect(surface.commands).toEqual([]);
        expect(state.layerRevision).toBe(5);
    });
});
