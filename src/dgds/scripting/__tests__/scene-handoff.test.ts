import { describe, expect, it } from 'vitest';
import { DgdsRuntime } from '../runtime.ts';
import { createTimingCompatibility } from '../timing-compatibility.ts';
import { getSceneState } from '../scene-factory.ts';
import { createSoftwareSurface } from '../surface.ts';
import { composeTtmFrame } from '../composition.ts';

// Faithful scene-handoff behaviour (RE: phase4-stopped-scene-handoff.md).
// The original engine hands one gag sub-scene off to the next with ZERO
// background-only frames: the finishing scene's last frame is still shown the
// tick it finishes, and its successor draws its first frame the same tick the
// finished one drops. The immediate-mode port used to blank for two ticks
// (finished scene dropped the tick it finished; successor drawn a tick late).

import type { DgdsRuntimeInitialState } from '../runtime.ts';
import type { DgdsSurface } from '../surface.ts';

const RED = 12;
const litPixels = (surface: DgdsSurface) => {
    let n = 0;
    const pixels = surface.pixels!;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 0) n++;
    return n;
};
const litAt = (surface: DgdsSurface, x: number, y: number) => surface.pixels![(y * surface.width! + x) * 4 + 3] !== 0;

const drawFrame = (x: number) => [
    { opcode: 0x2000, params: [RED, 0] },
    { opcode: 0xa100, params: [x, 100, 10, 10] },
    { opcode: 0x0ff0, params: [] },
];

const createRuntime = (overrides: Partial<DgdsRuntimeInitialState> & Record<string, unknown>) =>
    new DgdsRuntime({
        type: 'ADS',
        singleAdsScene: true,
        random: () => 0,
        timingCompatibility: createTimingCompatibility(),
        surfaceFactory: () => createSoftwareSurface(),
        resourceProvider: { resolve: () => undefined },
        data: {
            name: 'handoff',
            resources: [{ id: 1, name: 'SCENES.TTM' }],
            scenes: [{ tagId: { id: 1, description: '' }, script: [{ opcode: 0xffff, params: [] }] }],
        } as never,
        ...overrides,
    });

describe('faithful scene handoff: no background-only frame between sub-scenes', () => {
    it('shows a scene’s final frame the tick it finishes, then ages it out within a bounded tick', () => {
        // A ONCE scene: draws one frame at x=100, then its TTM completes.
        const ttm = {
            tags: [{ id: 5, description: 'actor' }],
            scenes: [
                { tagId: 0, script: [] },
                { tagId: 5, script: [...drawFrame(100), { opcode: 0x1120, params: [] }] },
            ],
        };
        const runtime = createRuntime({ resourceProvider: { resolve: () => ttm as never } });
        const actor = getSceneState(runtime.state, 1, 5, 0, 1)!;
        runtime.state.scenes.push(actor);

        const shownWhileFinishing: boolean[] = [];
        let finishTick = -1;
        for (let tick = 0; tick < 12; tick++) {
            runtime.tick(20);
            composeTtmFrame(runtime.state);
            const lit = litAt(runtime.state.surface, 105, 105);
            if (actor.runState === 'finished' && finishTick === -1) {
                finishTick = tick;
                shownWhileFinishing.push(lit); // the tick it finished: must still be shown
            } else if (finishTick !== -1 && tick <= finishTick + 2) {
                shownWhileFinishing.push(lit);
            }
        }

        expect(finishTick).toBeGreaterThanOrEqual(0);
        // The tick it finishes, its final frame is STILL composed (age-out is
        // one tick later, not the same tick) -- no dropped final frame.
        expect(shownWhileFinishing[0]).toBe(true);
        // But it does age out (never frozen): a later tick clears it.
        expect(shownWhileFinishing.some((shown) => shown === false)).toBe(true);
    });

    it('never composes an empty frame across a finish -> stop -> add -> draw handoff', () => {
        // Predecessor 1:1 draws at x=100 then finishes; the ADS reacts to it
        // being played by adding successor 1:2, which draws at x=200.
        const ttm = {
            tags: [
                { id: 1, description: 'predecessor' },
                { id: 2, description: 'successor' },
            ],
            scenes: [
                { tagId: 0, script: [] },
                // PURGE ends this thread before the following SET_SCENE. A
                // bare UPDATE would intentionally fall through into tag 2.
                {
                    tagId: 1,
                    script: [
                        { opcode: 0x2000, params: [RED, 0] },
                        { opcode: 0xa100, params: [100, 100, 10, 10] },
                        { opcode: 0x0110, params: [] },
                        { opcode: 0x0ff0, params: [] },
                    ],
                },
                { tagId: 2, script: [...drawFrame(200), { opcode: 0x1200, params: [1] }] },
            ],
        };
        const runtime = createRuntime({
            adsSceneTag: 1,
            resourceProvider: { resolve: () => ttm as never },
            wmTimerMs: 50,
            data: {
                name: 'handoff-2',
                resources: [{ id: 1, name: 'SCENES.TTM' }],
                scenes: [
                    {
                        tagId: { id: 1, description: '' },
                        script: [
                            { opcode: 0x1350, params: [1, 1] },
                            { opcode: 0x2005, params: [1, 2, 1, 1] },
                            { opcode: 0x1510, params: [] },
                            { opcode: 0xffff, params: [] },
                        ],
                    },
                ],
            } as never,
        });
        const predecessor = getSceneState(runtime.state, 1, 1, 1, 1)!;
        runtime.state.scenes.push(predecessor);

        const counts: Array<{ tick: number; n: number; everDrawn: boolean; successorActive: boolean }> = [];
        let everDrawn = false;
        for (let tick = 0; tick < 16; tick++) {
            runtime.tick(20);
            composeTtmFrame(runtime.state);
            const n = litPixels(runtime.state.surface);
            if (n > 0) everDrawn = true;
            const successorActive = runtime.state.scenes.some((s) => s.tagId === 2);
            counts.push({ tick, n, everDrawn, successorActive });
        }

        // The successor must eventually be running and drawing.
        expect(counts.some((c) => c.successorActive && c.n > 0)).toBe(true);

        // No background-only frame once drawing has started and before the
        // successor has taken over: every tick from first-draw through the
        // successor being active must have a non-empty composite.
        const firstDrawn = counts.findIndex((c) => c.n > 0);
        const successorShown = counts.findIndex((c) => c.successorActive && c.n > 0);
        const gap = counts.slice(firstDrawn, successorShown + 1).filter((c) => c.n === 0);
        expect(gap).toEqual([]);
    });
});
