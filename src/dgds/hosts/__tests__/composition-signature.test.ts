import { describe, expect, it } from 'vitest';
import { getCompositionRevision } from '../composition-signature.ts';
import type { DgdsRuntimeState } from '../../scripting/runtime.ts';

describe('host composition signature', () => {
    it('is a content signature that changes only when the composed frame changes', () => {
        const scene = {
            sceneIdx: 1,
            tagId: 2,
            sequenceKey: '1:2',
            runState: 'running',
            state: { layerRevision: 5 },
        };
        const state = {
            scenes: [scene],
            ttmSequenceOrder: [],
            ttmEnvironments: new Map(),
            titleState: { sceneOffset: { x: 0, y: 0 } },
        } as unknown as DgdsRuntimeState;

        const initial = getCompositionRevision(state);
        expect(getCompositionRevision(state)).toBe(initial);

        scene.state.layerRevision = 6;
        const advanced = getCompositionRevision(state);
        expect(advanced).not.toBe(initial);

        state.titleState!.sceneOffset = { x: 4, y: 0 };
        expect(getCompositionRevision(state)).not.toBe(advanced);

        scene.runState = 'finished';
        expect(getCompositionRevision(state)).toBe('#@4,0');
    });

    it('is a stable signature even with no scenes or raster', () => {
        expect(getCompositionRevision({} as unknown as DgdsRuntimeState)).toBe('#@0,0');
    });
});
