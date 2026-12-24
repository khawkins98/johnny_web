import { expect, it } from 'vitest';
import { createPreviewRouteStepper } from '../../hosts/preview-route-stepper.ts';
import { DgdsRuntime } from '../runtime.ts';
import { createSoftwareSurface } from '../surface.ts';
import { DGDS_TICK_MS } from '../timing.ts';
import { createTimingCompatibility } from '../timing-compatibility.ts';

const op = (opcode: number, ...params: number[]) => ({ opcode, params });
const UPDATE = op(0x0ff0);
const PURGE = op(0x0110);
const END = op(0xffff);
const ifPlayed = (tag: number, ...body: ReturnType<typeof op>[]) => [op(0x1350, 1, tag), ...body, op(0x1510)];
const add = (tag: number) => op(0x2005, 1, tag, 0, 1);

/** Joins a gag at child 1:42 and returns the seconds until it completes, or null after `limit`. */
const secondsToComplete = (script: ReturnType<typeof op>[], limit = 120): number | null => {
    const child = (tagId: number, ...ops: ReturnType<typeof op>[]) => ({ tagId, script: ops });
    const ttm = {
        name: 'T.TTM',
        tags: [],
        scenes: [child(0), child(42, UPDATE, PURGE, UPDATE), child(43, UPDATE, PURGE, UPDATE)],
    };
    const runtime = new DgdsRuntime({
        type: 'ADS',
        adsSceneTag: 1,
        singleAdsScene: true,
        hostManagedTransitions: true,
        backgroundId: 0,
        random: () => 0,
        timingCompatibility: createTimingCompatibility(),
        surfaceFactory: createSoftwareSurface,
        resourceProvider: { resolve: () => ttm },
        data: { name: 't', resources: [{ id: 1, name: 'T.TTM' }], scenes: [{ tagId: { id: 1 }, script }] },
        previewRouteStepper: createPreviewRouteStepper({ slot: 1, tag: 42, continueAds: true }).step,
    } as never);
    const ticks = (limit * 1000) / DGDS_TICK_MS;
    for (let tick = 1; tick <= ticks; tick++) {
        if (runtime.tick(DGDS_TICK_MS).completed) return (tick * DGDS_TICK_MS) / 1000;
    }
    return null;
};

it('ends a gag whose own ending was skipped by joining it part-way', () => {
    expect(secondsToComplete([...ifPlayed(99, op(0xf010)), END])).toBeLessThan(3);
});

it('ends a gag that only replays the same child', () => {
    const seconds = secondsToComplete([...ifPlayed(42, add(43)), ...ifPlayed(43, add(43)), END]);
    expect(seconds).toBeGreaterThan(55);
    expect(seconds).toBeLessThan(70);
});
