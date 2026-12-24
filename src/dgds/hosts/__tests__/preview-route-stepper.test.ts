import { describe, expect, it, vi } from 'vitest';
import { createPreviewRouteStepper } from '../preview-route-stepper.ts';
import type { DgdsRuntimeState, PreviewRouteStepContext } from '../../scripting/runtime.ts';

function makeContext(
    overrides: Omit<Partial<PreviewRouteStepContext>, 'state'> & { state?: Partial<DgdsRuntimeState> } = {},
) {
    const state = {
        currentScene: 0,
        continue: false,
        data: null,
        ...overrides.state,
    } as unknown as DgdsRuntimeState;
    const addSceneNode = overrides.addSceneNode ?? vi.fn(() => true);
    const runTtmController = overrides.runTtmController ?? vi.fn();
    const isSceneFinished = overrides.isSceneFinished ?? vi.fn(() => false);
    const hasSceneLooped = overrides.hasSceneLooped ?? vi.fn(() => false);
    const stopScene = overrides.stopScene ?? vi.fn();
    const clearStepper = overrides.clearStepper ?? vi.fn();
    return {
        state,
        addSceneNode,
        runTtmController,
        isSceneFinished,
        hasSceneLooped,
        stopScene,
        clearStepper,
    };
}

describe('createPreviewRouteStepper', () => {
    it('falls back to a single-step route when route is omitted or empty', () => {
        const omitted = createPreviewRouteStepper({ slot: 2, tag: 5 });
        const empty = createPreviewRouteStepper({ slot: 2, tag: 5, route: [] });
        expect(omitted.routeLength).toBe(1);
        expect(omitted.index()).toBe(0);
        expect(empty.routeLength).toBe(1);
        expect(empty.index()).toBe(0);

        const ctx = makeContext({ isSceneFinished: vi.fn(() => true) });
        expect(omitted.step(ctx)).toBe(true);
        expect(ctx.addSceneNode).toHaveBeenCalledWith(2, 5, 0, 1);
    });

    it('returns true immediately without running TTM when addSceneNode returns false', () => {
        const stepper = createPreviewRouteStepper({ slot: 1, tag: 7 });
        const ctx = makeContext({
            addSceneNode: vi.fn(() => false),
        });

        expect(stepper.step(ctx)).toBe(true);
        expect(ctx.addSceneNode).toHaveBeenCalledTimes(1);
        expect(ctx.runTtmController).not.toHaveBeenCalled();
        expect(ctx.isSceneFinished).not.toHaveBeenCalled();

        // Subsequent step stays armed and short-circuits without re-adding the node.
        expect(stepper.step(ctx)).toBe(true);
        expect(ctx.addSceneNode).toHaveBeenCalledTimes(1);
        expect(ctx.runTtmController).not.toHaveBeenCalled();
    });

    it('resets state.continue to false and waits until isSceneFinished returns true', () => {
        const stepper = createPreviewRouteStepper({ slot: 2, tag: 9 });
        const isSceneFinished = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
        const ctx = makeContext({
            state: { continue: true },
            isSceneFinished,
        });

        expect(stepper.step(ctx)).toBe(false);
        expect(ctx.addSceneNode).toHaveBeenCalledTimes(1);
        expect(ctx.runTtmController).toHaveBeenCalledTimes(1);
        expect(ctx.state.continue).toBe(false);

        ctx.state.continue = true;
        expect(stepper.step(ctx)).toBe(true);
        expect(ctx.addSceneNode).toHaveBeenCalledTimes(1);
        expect(ctx.runTtmController).toHaveBeenCalledTimes(2);
        expect(ctx.state.continue).toBe(false);
        expect(ctx.clearStepper).not.toHaveBeenCalled();
    });

    it('advances across multi-step prefix routes and primes each segment', () => {
        const stepper = createPreviewRouteStepper({
            slot: 1,
            tag: 20,
            route: [
                { slot: 1, tag: 10 },
                { slot: 1, tag: 20 },
            ],
        });
        expect(stepper.routeLength).toBe(2);
        expect(stepper.index()).toBe(0);

        const isSceneFinished = vi.fn(() => true);
        const ctx = makeContext({ isSceneFinished });

        expect(stepper.step(ctx)).toBe(false);
        expect(ctx.addSceneNode).toHaveBeenNthCalledWith(1, 1, 10, 0, 1);
        expect(stepper.index()).toBe(1);

        expect(stepper.step(ctx)).toBe(true);
        expect(ctx.addSceneNode).toHaveBeenNthCalledWith(2, 1, 20, 0, 1);
        expect(ctx.clearStepper).not.toHaveBeenCalled();
    });

    it('uses authored 0x2005 params on the final segment and hands back to ADS when continueAds is true', () => {
        const stepper = createPreviewRouteStepper({
            slot: 3,
            tag: 40,
            route: [
                { slot: 1, tag: 10 },
                { slot: 3, tag: 40 },
            ],
            continueAds: true,
        });
        const ctx = makeContext({
            state: {
                currentScene: 0,
                data: {
                    scenes: [
                        {
                            tagId: 1,
                            script: [
                                { opcode: 0x2005, params: [1, 10, 9, 8] },
                                { opcode: 0x2005, params: [3, 40, 2, 5] },
                            ],
                        },
                    ],
                } as unknown as DgdsRuntimeState['data'],
            },
            isSceneFinished: vi.fn(() => true),
        });

        // Prefix segment ignores authored 0x2005 params and uses (0, 1).
        expect(stepper.step(ctx)).toBe(false);
        expect(ctx.addSceneNode).toHaveBeenNthCalledWith(1, 1, 10, 0, 1);

        // Final segment picks authored 0x2005 runCount/proportion and clears stepper to resume ADS.
        expect(stepper.step(ctx)).toBe(false);
        expect(ctx.addSceneNode).toHaveBeenNthCalledWith(2, 3, 40, 2, 5);
        expect(ctx.clearStepper).toHaveBeenCalledTimes(1);
    });

    it('stops an earlier child that only loops, and moves on', () => {
        const stepper = createPreviewRouteStepper({
            slot: 1,
            tag: 20,
            route: [
                { slot: 1, tag: 10 },
                { slot: 1, tag: 20 },
            ],
        });
        const ctx = makeContext({ hasSceneLooped: vi.fn().mockReturnValueOnce(false).mockReturnValue(true) });
        expect(stepper.step(ctx)).toBe(false);
        expect(stepper.index()).toBe(0);
        expect(stepper.step(ctx)).toBe(false);
        expect(ctx.stopScene).toHaveBeenCalledExactlyOnceWith(1, 10);
        expect(stepper.index()).toBe(1);
        // The silent preview shows the chosen child for as long as it is open, looping or not.
        for (let tick = 0; tick < 1000; tick++) expect(stepper.step(ctx)).toBe(false);
    });

    it('ends a chosen child that only loops after a while, so the visit can carry on', () => {
        const stepper = createPreviewRouteStepper({ slot: 1, tag: 20, continueAds: true });
        const ctx = makeContext({ hasSceneLooped: vi.fn(() => true) });
        let ticks = 1;
        while (!stepper.step(ctx) && ticks < 1000) ticks++;
        expect(ticks).toBe(400);
    });

    it('falls back to (0, 1) when continueAds is true but no matching 0x2005 opcode exists', () => {
        const stepper = createPreviewRouteStepper({ slot: 4, tag: 50, continueAds: true });
        const ctx = makeContext({
            state: {
                currentScene: 0,
                data: {
                    scenes: [{ tagId: 1, script: [{ opcode: 0x2005, params: [4, 99, 7, 3] }] }],
                } as unknown as DgdsRuntimeState['data'],
            },
            isSceneFinished: vi.fn(() => true),
        });

        expect(stepper.step(ctx)).toBe(false);
        expect(ctx.addSceneNode).toHaveBeenCalledWith(4, 50, 0, 1);
        expect(ctx.clearStepper).toHaveBeenCalledTimes(1);
    });
});
