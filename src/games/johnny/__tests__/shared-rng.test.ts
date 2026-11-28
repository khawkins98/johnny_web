import { describe, expect, it } from 'vitest';
import { createAdsProgram, resetAdsProgram, stepAdsProgram } from '../../../dgds/scripting/ads-walker.ts';
import { createFaithfulRng, type FaithfulRngDraw } from '../../../dgds/scripting/faithful-rng.ts';
import { SET_TIMER } from '../../../dgds/scripting/ttm-opcodes.ts';
import { createJohnnyStoryController } from '../story-controller.ts';
import { pickWalkSegment } from '../walking.ts';

const memoryStorage = () => {
    const values = new Map<string, string>();
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
            values.set(key, value);
        },
    };
};

describe('Johnny shared authored RNG', () => {
    it('keeps controller, walking, TTM, and ADS draws in one ordered stream', () => {
        const draws: FaithfulRngDraw[] = [];
        const table = Uint16Array.from({ length: 56 }, (_, index) => index * 977 + 1);
        const source = createFaithfulRng({ i: 55, j: 24, table }, { onDraw: (draw) => draws.push(draw) });
        const controller = createJohnnyStoryController({
            random: () => 0,
            storyRandom: source,
            storage: memoryStorage(),
            now: () => new Date(2026, 6, 21, 12),
        });

        controller.next();
        const beforeWalk = draws.length;
        pickWalkSegment(
            [
                [1, 50],
                [2, 50],
            ],
            () => 0,
            source,
        );
        const beforeTimer = draws.length;
        SET_TIMER({ storyRandom: source }, 60, 180);
        const beforeAds = draws.length;
        // One ADS RANDOM block (0x3010 .. 0x30ff) with two weight-1 branches.
        const program = createAdsProgram({
            scenes: [
                {
                    tagId: { id: 1 },
                    script: [
                        { opcode: 0x3010, params: [] },
                        { opcode: 0x2005, params: [1, 1, 0, 1] },
                        { opcode: 0x2005, params: [2, 2, 0, 1] },
                        { opcode: 0x30ff, params: [] },
                        { opcode: 0xffff, params: [] },
                    ],
                },
            ],
        } as never);
        resetAdsProgram(program, 0);
        stepAdsProgram(
            {
                random: () => {
                    throw new Error('fallback random used');
                },
                faithfulPick: source.pick,
                scenes: [],
                adsAdded: new Set(),
                scenesRes: { 1: { scenes: [{ tagId: 1, script: [] }] }, 2: { scenes: [{ tagId: 2, script: [] }] } },
                surfaceFactory: () => ({}),
                ttmSequenceOrder: [],
            } as never,
            program,
        );

        expect(draws[beforeWalk]).toMatchObject({ ordinal: beforeWalk, site: 'walk-route-segment' });
        expect(draws[beforeTimer]).toMatchObject({ ordinal: beforeTimer, site: 'ttm-random-delay' });
        expect(draws[beforeAds]).toMatchObject({ ordinal: beforeAds, site: 'ads-random' });
        expect(draws.map(({ ordinal }) => ordinal)).toEqual(draws.map((_, index) => index));
    });
});
