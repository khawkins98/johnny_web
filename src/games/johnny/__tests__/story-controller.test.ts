import { describe, expect, it } from 'vitest';
import {
    createJohnnyStoryController,
    JOHNNY_SCENES,
    SceneFlags,
    type StoryRandomSource,
    type StorySelection,
    type StorySequenceStatus,
} from '../story-controller.ts';

const memoryStorage = (initial: Record<string, string> = {}) => {
    const values = new Map<string, string>(Object.entries(initial));
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
            values.set(key, value);
        },
        removeItem: (key: string) => {
            values.delete(key);
        },
        values,
    };
};

interface RecordedDraw {
    site: string;
    divisor?: number;
    mask?: number;
    weights?: readonly number[];
}

describe('Johnny host story controller', () => {
    const recordingStoryRandom = (
        chooseModulo: (divisor: number, site: string) => number = () => 0,
        chooseBit: (mask: number, site: string) => number = () => 0,
    ) => {
        const draws: RecordedDraw[] = [];
        const source: StoryRandomSource = {
            modulo(divisor, site = '') {
                draws.push({ site, divisor });
                return chooseModulo(divisor, site);
            },
            bit(mask, site = '') {
                draws.push({ site, mask });
                return chooseBit(mask, site);
            },
            weightedBucket(weights, site = '') {
                draws.push({ site, weights });
                return 1;
            },
        };
        return { draws, source };
    };

    it('shares typed raw draws across final, ocean, and intermediate decisions', () => {
        const draws: { kind: string; divisor?: number; weights?: readonly number[]; site: string }[] = [];
        const storyRandom = {
            modulo(divisor: number, site = '') {
                draws.push({ kind: 'modulo', divisor, site });
                if (divisor === 10) return 1;
                return site === 'director-intermediate-scene' ? divisor - 1 : 0;
            },
            weightedBucket(weights: readonly number[], site = '') {
                draws.push({ kind: 'bucket', weights, site });
                return 1;
            },
        };
        const controller = createJohnnyStoryController({
            random: () => 0,
            storyRandom: storyRandom as never,
            storage: memoryStorage(),
            now: () => new Date(2026, 6, 21, 12),
        });

        controller.next();

        expect(draws.slice(0, 2)).toEqual([
            { kind: 'modulo', divisor: 10, site: 'director-keyframe-gate' },
            expect.objectContaining({ kind: 'modulo', site: 'director-final-scene' }),
        ]);
        expect(draws.some((draw) => draw.site === 'director-intermediate-scene')).toBe(true);
        expect(draws.findLastIndex((draw) => draw.site === 'director-intermediate-scene')).toBeLessThan(
            draws.findIndex((draw) => draw.site === 'island-ocean'),
        );
    });

    it('can attach the shared source before the first selection', () => {
        const sites: string[] = [];
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage: memoryStorage(),
            now: () => new Date(2026, 6, 21, 12),
        });
        controller.setRandomSource({
            modulo: (divisor: number, site = '') => (sites.push(site), divisor === 10 ? 0 : 0),
            weightedBucket: () => 1,
        } as never);

        controller.next();
        expect(sites).toContain('director-keyframe-gate');
        expect(sites).toContain('island-ocean');
    });

    it('a queued raw 0x0200 flag forces high tide and the wide island band after planning', () => {
        const { source, draws } = recordingStoryRandom((divisor, site) => {
            if (site === 'island-ocean') return 2;
            if (site === 'island-x') return divisor - 1;
            return 0;
        });
        const controller = createJohnnyStoryController({
            random: () => 0,
            storyRandom: source,
            storage: memoryStorage(),
            // 13:00 is tide phase 12 (low tide) for a fresh storage on 2026-07-21.
            now: () => new Date(2026, 6, 21, 13),
        });

        // ACTIVITY#8 carries flagsB 0x200 (FUN_1010_1c41: 30c2 = 0, high tide). The
        // debug ending chosen for it is BUILDING#2, whose +0xd word 0x08 narrows the
        // origin to the bottom-right quadrant of the high-tide band.
        controller.planFrom('ACTIVITY.ADS', 8, { storyDay: 1 });
        const first = controller.next();
        expect(controller.status()!.final).toEqual({ script: 'BUILDING.ADS', tagId: 2 });
        expect(first.titleState).toMatchObject({ islandLayoutId: 1, lowTide: false, x: 3, y: 40 });
        expect(draws.slice(-2)).toEqual([
            { site: 'island-x', divisor: 113 },
            { site: 'island-y', divisor: 64 },
        ]);
        expect(draws.findLastIndex(({ site }) => site.startsWith('director-'))).toBeLessThan(
            draws.findIndex(({ site }) => site === 'island-x'),
        );
    });

    it('uses the low-tide band when the tide coin lands on 1, without drawing a layout choice', () => {
        const { source, draws } = recordingStoryRandom(
            (divisor, site) => (site === 'island-x' ? divisor - 1 : 0),
            () => 1,
        );
        const controller = createJohnnyStoryController({
            random: () => 0,
            storyRandom: source,
            storage: memoryStorage(),
            now: () => new Date(2026, 6, 21, 13),
        });

        const preview = controller.preview('MISCGAG.ADS', 1, { storyDay: 1 });
        expect(preview.titleState).toMatchObject({ islandLayoutId: 1, lowTide: true, x: -11, y: -24 });
        // The bake's order (FUN_1010_0136): day ocean, tide coin, then the origin.
        expect(draws).toEqual([
            { site: 'island-ocean', divisor: 3 },
            { site: 'island-tide', mask: 1 },
            { site: 'island-x', divisor: 111 },
            { site: 'island-y', divisor: 59 },
        ]);
    });

    it('does not draw a day-ocean word at night', () => {
        const { source, draws } = recordingStoryRandom(() => 0);
        const controller = createJohnnyStoryController({
            random: () => 0,
            storyRandom: source,
            storage: memoryStorage(),
            // 23:00 with the default StartTime 0900 is phase 12: NIGHT.SCR.
            now: () => new Date(2026, 6, 21, 23),
        });

        const preview = controller.preview('MISCGAG.ADS', 1, { storyDay: 1 });
        expect(preview.titleState.night).toBe(true);
        expect(draws.map(({ site }) => site)).toEqual(['island-tide', 'island-x', 'island-y']);
    });

    it('carries the executable-owned 79-record catalogue (validated against the binary in catalogue-oracle)', () => {
        expect(JOHNNY_SCENES).toHaveLength(79);
        expect(new Set(JOHNNY_SCENES.map(({ script }) => script))).toEqual(
            new Set([
                'ACTIVITY.ADS',
                'BUILDING.ADS',
                'FISHING.ADS',
                'JOHNNY.ADS',
                'MARY.ADS',
                'MISCGAG.ADS',
                'STAND.ADS',
                'SUZY.ADS',
                'VISITOR.ADS',
                'WALKSTUF.ADS',
                // Pure-pose "stand at spot" fillers (binary adsId 0xFF).
                'POSE',
            ]),
        );
    });

    it('describes debug action semantics from recovered host flags', () => {
        const controller = createJohnnyStoryController({ random: () => 0, storage: memoryStorage() });
        expect(controller.describe('JOHNNY.ADS', 1)).toMatchObject({
            fixedDay: 11,
            final: true,
            first: true,
            action: 'solo-finale',
        });
        expect(controller.describe('FISHING.ADS', 3)!.action).toBe('ending-finale');
        expect(controller.describe('STAND.ADS', 1)!.action).toBe('starting-event');
    });

    it('publishes queued and active status changes to debug consumers immediately', () => {
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage: memoryStorage(),
            now: () => new Date(2026, 6, 21, 12),
        });
        const statuses: (StorySequenceStatus | null)[] = [];
        const unsubscribe = controller.subscribeStatus((status) => statuses.push(status));

        expect(statuses).toEqual([null]);
        const first = controller.next();
        expect(statuses.at(-1)).toMatchObject({
            current: 1,
            active: { script: first.script, tagId: first.tagId },
        });

        unsubscribe();
        controller.next();
        expect(statuses).toHaveLength(3);
    });

    describe('temporary visits', () => {
        const start = (values: Record<string, string> = {}) => {
            const storage = memoryStorage(values);
            const controller = createJohnnyStoryController({
                random: () => 0,
                storage,
                now: () => new Date(2026, 6, 21, 12),
            });
            return { controller, storage };
        };
        const key = (selection: StorySelection) => `${selection.script}#${selection.tagId}`;

        it('go back returns to the interrupted gag and the rest of its visit, on the day that was saved', () => {
            const { controller } = start();
            controller.next();
            const interrupted = controller.next();
            const rest = controller.snapshot().map(key);
            const before = controller.status()!;

            controller.planFrom('MISCGAG.ADS', 1, { storyDay: 6, band: 'night' });
            expect(controller.status()).toMatchObject({ storyDay: 6, band: 'night' });
            // Visiting saves nothing.
            expect(controller.getStoryDay()).toBe(1);
            controller.next();

            controller.returnToLive();
            expect(controller.status()).toBe(before);
            expect(key(controller.next())).toBe(key(interrupted));
            expect(controller.snapshot().map(key)).toEqual(rest);
            expect(controller.status()).toMatchObject({ storyDay: 1, band: null, current: before.current });
        });

        it('hopping between visits and previews still goes back to the original place', () => {
            const { controller } = start();
            const interrupted = controller.next();
            controller.holdPlace('preview');
            controller.planFrom('MISCGAG.ADS', 1, { storyDay: 3, band: 'early' });
            controller.next();
            controller.planFrom('MISCGAG.ADS', 1, { storyDay: 6, band: 'night' });
            controller.next();
            controller.returnToLive();
            expect(key(controller.next())).toBe(key(interrupted));
        });

        it('has nowhere to go back to once a preview or a visit has run its course', () => {
            const { controller } = start();
            controller.next();
            controller.holdPlace('preview');
            const carriedOn = controller.next(); // The visit beneath the preview continues.
            const remaining = controller.snapshot().length;
            controller.returnToLive(); // Nothing held: a fresh visit.
            expect(controller.status()!.current).toBe(0);
            expect(carriedOn).toBeTruthy();
            expect(remaining).toBeGreaterThan(0);

            controller.next();
            controller.planFrom('MISCGAG.ADS', 1, { storyDay: 6, band: 'night' });
            let selection: StorySelection;
            do selection = controller.next();
            while (!selection.sequenceEnd);
            controller.next(); // The visit ended; play returned to the saved day by itself.
            expect(controller.status()).toMatchObject({ storyDay: 1, band: null });
            const afterVisit = controller.status();
            controller.returnToLive();
            expect(controller.status()).not.toBe(afterVisit);
            expect(controller.status()).toMatchObject({ storyDay: 1, current: 0 });
        });

        it('stay here saves the day and time of day and keeps the same visit playing', () => {
            const { controller, storage } = start();
            controller.next();
            controller.planFrom('MISCGAG.ADS', 1, { storyDay: 6, band: 'night' });
            const playing = controller.next();
            const rest = controller.snapshot().map(key);
            const statuses: (StorySequenceStatus | null)[] = [];
            controller.subscribeStatus((status) => statuses.push(status));

            controller.keepVisit({ storyDay: 6, band: 'night' });
            expect(controller.getStoryDay()).toBe(6);
            // At 12:00, night (phase 12 of 16 half hours) began six hours ago.
            expect(controller.getStartTime()).toBe(600);
            expect(statuses.at(-1)).toMatchObject({
                storyDay: 6,
                band: null,
                active: { script: playing.script, tagId: playing.tagId },
            });
            expect(controller.snapshot().map(key)).toEqual(rest);

            // No longer a visit: going back would not restore the old place.
            controller.returnToLive();
            expect(controller.status()).toMatchObject({ storyDay: 6, current: 0 });
            expect(storage.getItem('jc-story-day')).toBe('6');
        });

        it('stay here during a single gag plans the next visit from the new position', () => {
            const { controller } = start();
            controller.next();
            controller.holdPlace('preview');
            controller.keepVisit({ storyDay: 4, band: 'late', preview: true });
            expect(controller.snapshot()).toEqual([]);
            controller.next();
            expect(controller.status()).toMatchObject({ storyDay: 4, band: null });
        });

        it('after staying on a single gag, going back from a later one does not return to the old day', () => {
            const { controller } = start();
            const before = controller.next(); // The day-1 gag the first preview interrupts.
            controller.holdPlace('preview');
            controller.keepVisit({ storyDay: 4, band: 'late', preview: true });

            // A second single gag, picked while the kept one is still on screen.
            controller.holdPlace('preview');
            controller.returnToLive();
            const resumed = controller.next();
            expect(controller.status()).toMatchObject({ storyDay: 4, current: 1 });
            expect(resumed.sequence).not.toBe(before.sequence);
            expect(controller.getStoryDay()).toBe(4);
        });
    });

    it('plans ordinary scenes followed by one final and rotates five wipes', () => {
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage: memoryStorage(),
            now: () => new Date(2026, 6, 21, 12),
        });

        const firstSequence: StorySelection[] = [];
        do firstSequence.push(controller.next());
        while (!firstSequence.at(-1)!.sequenceEnd);
        // Length is the 300-unit spatial walk-span budget (intermediates fill until the
        // budget/slot cap), not the old fixed 6 + rand(14). Deterministic under the seeded
        // rng: the faithful ending selection (10%-gated keyframe else weight-roulette)
        // picks the finale, whose width is spent first, then intermediates fill the budget.
        expect(firstSequence).toHaveLength(12);
        expect(firstSequence.slice(0, -1).every(({ sequenceEnd }) => !sequenceEnd)).toBe(true);
        expect(firstSequence.at(-1)!.transition).toBe(0);

        const transitions = [0];
        for (let sequence = 0; sequence < 5; sequence++) {
            let selection: StorySelection;
            do selection = controller.next();
            while (!selection.sequenceEnd);
            transitions.push(selection.transition!);
        }
        expect(transitions).toEqual([0, 1, 2, 3, 4, 0]);
    });

    it('final selection is weighted with last-one anti-repeat, not a uniform pick (#2, #68)', () => {
        let seed = 0x1234;
        const rng = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0x100000000;
        const controller = createJohnnyStoryController({
            random: rng,
            storage: memoryStorage(),
            now: () => new Date(2026, 6, 21, 12), // fixed date -> constant story day
        });
        const finals: string[] = [];
        let batches = 0;
        controller.subscribeStatus((status) => {
            if (status?.current === 0) batches++;
        });
        while (batches < 400) {
            const selection = controller.next();
            if (selection.sequenceEnd) finals.push(`${selection.script}#${selection.tagId}`);
        }
        // Endings vary (not one finale replayed forever); the binary refuses only the
        // previous batch's ending (30e8), so the one two back does come round again
        // (normal-play captures: 0/132 equal to the previous, 8/114 to the one before).
        expect(new Set(finals).size).toBeGreaterThan(3);
        for (let i = 1; i < finals.length; i++) expect(finals[i]).not.toBe(finals[i - 1]);
        expect(finals.some((final, i) => i >= 2 && final === finals[i - 2])).toBe(true);
    });

    it('advances the story via the dual counter: the calendar day chases the unlocked target one step per real day', () => {
        // Recovered from FUN_1018_0ba5: `cur` (jc-story-day) chases `target`
        // (jc-story-target) by one step whenever the real calendar date changes, and
        // never advances past the target or without a date change.
        // Date key is full y/m/d (year included, so a run one calendar year later still
        // registers as a change). Seed the previous calendar day.
        const storage = memoryStorage({ 'jc-story-date': '2026-6-20', 'jc-story-day': '3', 'jc-story-target': '6' });
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage,
            now: () => new Date(2026, 6, 21, 12), // a new calendar day
        });
        controller.next();
        expect(storage.values.get('jc-story-day')).toBe('4'); // chased target by one
        expect(storage.values.get('jc-story-date')).toBe('2026-6-21');
    });

    it('does not advance the story day when the calendar date is unchanged', () => {
        const storage = memoryStorage({ 'jc-story-date': '2026-6-21', 'jc-story-day': '3', 'jc-story-target': '6' });
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage,
            now: () => new Date(2026, 6, 21, 12), // same calendar day as the stored key
        });
        controller.next();
        expect(storage.values.get('jc-story-day')).toBe('3');
    });

    it('wraps the story back to day 1 after the day-11 finale (target unlocked to 12)', () => {
        // Binary unlock is uncapped: once target reaches 12, the next calendar tick drives
        // cur to 12 and the cur>11 branch resets the whole story to day 1. The old
        // `target < 11` cap made this wrap unreachable, pinning the story on day 11.
        const storage = memoryStorage({ 'jc-story-date': '2026-6-20', 'jc-story-day': '11', 'jc-story-target': '12' });
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage,
            now: () => new Date(2026, 6, 21, 12),
        });
        controller.next();
        // The calendar wrap (cur 11 -> 12 -> reset 1) is deterministic in updateStoryDay,
        // independent of which finale the sequence then selects.
        expect(storage.values.get('jc-story-day')).toBe('1'); // chased to 12, then wrapped
    });

    describe('story-day tooling (settings + dev panel)', () => {
        const clock = () => new Date(2026, 6, 21, 12);

        it('getStoryDay reads back the persisted day, clamped 1-11, defaulting to 1', () => {
            const controller = createJohnnyStoryController({ random: () => 0, storage: memoryStorage() });
            expect(controller.getStoryDay()).toBe(1);

            const clamped = createJohnnyStoryController({
                random: () => 0,
                storage: memoryStorage({ 'jc-story-day': '99' }),
            });
            expect(clamped.getStoryDay()).toBe(11);
        });

        it('getStartTime reads back the persisted StartTime (rounded to the half hour), or null when unset', () => {
            const unset = createJohnnyStoryController({ random: () => 0, storage: memoryStorage() });
            expect(unset.getStartTime()).toBeNull();

            const set = createJohnnyStoryController({
                random: () => 0,
                storage: memoryStorage({ 'jc-start-time-hhmm': '721' }),
            });
            expect(set.getStartTime()).toBe(700);
        });

        it('setStoryDay clamps to 1-11 and writes day, target, and date so the arc holds from there', () => {
            const storage = memoryStorage();
            const controller = createJohnnyStoryController({ random: () => 0, storage, now: clock });

            expect(controller.setStoryDay(6)).toBe(6);
            expect(storage.values.get('jc-story-day')).toBe('6');
            expect(storage.values.get('jc-story-target')).toBe('6');
            expect(storage.values.get('jc-story-date')).toBe('2026-6-21');
            expect(controller.getStoryDay()).toBe(6);

            expect(controller.setStoryDay(0)).toBe(1);
            expect(controller.setStoryDay(99)).toBe(11);
        });

        it('advanceStoryDay steps forward and wraps 11 -> 1', () => {
            const storage = memoryStorage();
            const controller = createJohnnyStoryController({ random: () => 0, storage, now: clock });

            controller.setStoryDay(3);
            expect(controller.advanceStoryDay()).toBe(4);
            expect(storage.values.get('jc-story-day')).toBe('4');

            controller.setStoryDay(11);
            expect(controller.advanceStoryDay()).toBe(1);
            expect(storage.values.get('jc-story-day')).toBe('1');
        });

        it('resetStory sets day 1 and keeps the Start Time setting', () => {
            const storage = memoryStorage({
                'jc-story-day': '8',
                'jc-story-target': '9',
                'jc-start-time-hhmm': '1030',
            });
            const controller = createJohnnyStoryController({ random: () => 0, storage, now: clock });

            expect(controller.resetStory()).toBe(1);
            expect(storage.values.get('jc-story-day')).toBe('1');
            expect(storage.values.get('jc-story-target')).toBe('1');
            expect(storage.values.get('jc-story-date')).toBe('2026-6-21');
            expect(storage.values.get('jc-start-time-hhmm')).toBe('1030');
            expect(controller.getStoryDay()).toBe(1);
            expect(controller.getStartTime()).toBe(1030);
        });

        it('after setStoryDay(N) a subsequent sequence status reflects day N', () => {
            const storage = memoryStorage();
            const controller = createJohnnyStoryController({ random: () => 0, storage, now: clock });
            controller.setStoryDay(6);
            controller.next();
            expect(controller.status()!.storyDay).toBe(6);
        });
    });

    it('derives the phase from the wall clock + StartTime (default 0900) and the tide from a coin', () => {
        const clock = () => new Date(2026, 6, 21, 15, 0);
        const statusFor = (rng: () => number, initial: Record<string, string> = {}) => {
            const storage = memoryStorage(initial);
            const controller = createJohnnyStoryController({ random: rng, storage, now: clock });
            controller.next();
            return { status: controller.status()!, storage };
        };
        // Same clock + StartTime -> same phase regardless of the rng stream: 15:00 with
        // the original's default StartTime 0900 is phase 12, a night sky.
        const zero = statusFor(() => 0);
        const top = statusFor(() => 0.999);
        expect(zero.status.tidePhase).toBe(12);
        expect(top.status.tidePhase).toBe(12);
        expect(zero.status.night).toBe(true);
        // Nothing is written: StartTime is the original's setting, not a first-run date.
        expect(zero.storage.values.has('jc-start-time-hhmm')).toBe(false);
        // A stored HHMM override shifts the phase the way the original's dialog does.
        expect(statusFor(() => 0, { 'jc-start-time-hhmm': '1500' }).status.tidePhase).toBe(0);
        // The rendered tide is the bake's coin flip, so it follows the rng.
        const controller = createJohnnyStoryController({ random: () => 0.999, storage: memoryStorage(), now: clock });
        expect(controller.preview('MISCGAG.ADS', 1).titleState.lowTide).toBe(true);
        const high = createJohnnyStoryController({ random: () => 0, storage: memoryStorage(), now: clock });
        expect(high.preview('MISCGAG.ADS', 1).titleState.lowTide).toBe(false);
    });

    it('sizes a sequence by the 300-unit walk-span budget (bounded, not a fixed count)', () => {
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage: memoryStorage(),
            now: () => new Date(2026, 6, 21, 12),
        });
        const sequence: StorySelection[] = [];
        do sequence.push(controller.next());
        while (!sequence.at(-1)!.sequenceEnd);
        expect(sequence.length).toBeGreaterThan(1);
        expect(sequence.length).toBeLessThan(298); // the binary's slot cap
        expect(sequence.at(-1)!.sequenceEnd).toBe(true);
    });

    it('carries island directives and walk endpoints outside DGDS', () => {
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage: memoryStorage(),
            // 23:00 is phase 12 with the default StartTime: the night sky.
            now: () => new Date(2026, 6, 21, 23),
        });
        const selections: StorySelection[] = [];
        do selections.push(controller.next());
        while (!selections.at(-1)!.sequenceEnd);

        expect(selections[0]!.titleState).toMatchObject({ island: true, night: true, storyDay: 1 });
        expect(selections[1]!.walk).toMatchObject({ fromSpot: expect.any(Number), toSpot: expect.any(Number) });
        expect(selections[1]!.titleState.presentationKey).toBe(selections[0]!.titleState.presentationKey);
        expect(selections[1]!.titleState.oceanIndex).toBe(selections[0]!.titleState.oceanIndex);
    });

    it('previews one contextualized scene without disturbing the planned queue', () => {
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage: memoryStorage(),
            now: () => new Date(2026, 6, 21, 12),
        });
        controller.next();
        const queued = controller.snapshot();
        const preview = controller.preview('JOHNNY.ADS', 3, { storyDay: 1 });

        expect(preview).toMatchObject({
            script: 'JOHNNY.ADS',
            tagId: 3,
            preview: true,
            sequenceEnd: false,
            titleState: { storyDay: 6 },
        });
        expect(controller.snapshot()).toEqual(queued);
    });

    it.each([0, 0.999999])('anchors and terminates every catalogue entry at random boundary %f', (randomValue) => {
        for (const anchor of JOHNNY_SCENES) {
            // POSE fillers have no ADS and are not independently anchorable (Chunk 2).
            if (anchor.flags & SceneFlags.POSE) continue;
            const controller = createJohnnyStoryController({
                random: () => randomValue,
                storage: memoryStorage(),
                now: () => new Date(2026, 6, 21, 12),
            });
            controller.planFrom(anchor.script, anchor.tagId, { storyDay: anchor.day || 1 });
            const selections: StorySelection[] = [];
            do selections.push(controller.next());
            while (!selections.at(-1)!.sequenceEnd && selections.length < 30);

            expect(selections.at(-1)!.sequenceEnd, `${anchor.script}#${anchor.tagId} did not terminate`).toBe(true);
            const anchorIndex = selections.findIndex(
                (selection) => selection.script === anchor.script && selection.tagId === anchor.tagId,
            );
            expect(anchorIndex, `${anchor.script}#${anchor.tagId} was absent`).toBeGreaterThanOrEqual(0);
            if (anchor.flags & SceneFlags.FINAL) expect(anchorIndex).toBe(selections.length - 1);
            else expect(anchorIndex).toBe(0);

            for (const [index, selection] of selections.slice(0, -1).entries()) {
                const metadata = JOHNNY_SCENES.find(
                    (scene) => scene.script === selection.script && scene.tagId === selection.tagId,
                )!;
                // The rendered tide (titleState.lowTide) is the bake's coin flip and
                // says nothing about the record's [tideMin, tideMax) window, which
                // gates eligibility by the phase instead. The anchor itself is forced.
                if (index !== anchorIndex) {
                    expect(metadata.tideMin).toBeLessThanOrEqual(selection.titleState.tidePhase);
                    expect(metadata.tideMax).toBeGreaterThan(selection.titleState.tidePhase);
                }
                if (selection.titleState.x || selection.titleState.y) {
                    // The island origin randomizes per ISLAND chain (binary: it is
                    // randomized unconditionally for an island chain; VARPOS only gates
                    // waves, not position). So a variable position implies an island
                    // chain, NOT a per-scene VARPOS_OK flag.
                    expect(
                        selection.titleState.island,
                        `${selection.script}#${selection.tagId} at variable position must be an island chain`,
                    ).toBeTruthy();
                }
            }

            expect(controller.status()).toMatchObject({
                storyDay: anchor.day || 1,
                current: selections.length,
                remaining: 0,
                active: { script: selections.at(-1)!.script, tagId: selections.at(-1)!.tagId },
            });
        }
    });

    it('a pose scene selection carries its spot/heading and no ADS script to play', () => {
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage: memoryStorage(),
            now: () => new Date('2024-06-15T12:00:00Z'),
        });
        // First pose record is A (spot 0) facing NW (heading 3).
        const selection = controller.preview('POSE', 1);
        expect(selection.script).toBe('POSE');
        expect(selection.pose).toEqual({ spot: 0, heading: 3 });
    });

    it('does not exclude poses from the intermediate pool (only FINAL is masked)', () => {
        // Poses are ADS-less "stand" fillers and must be selectable as intermediates.
        const poseCount = JOHNNY_SCENES.filter((s) => (s.flags & SceneFlags.POSE) !== 0).length;
        expect(poseCount).toBe(14);
        // None of the 14 poses is flagged FINAL (which is the only intermediate mask).
        expect(
            JOHNNY_SCENES.filter((s) => (s.flags & SceneFlags.POSE) !== 0 && (s.flags & SceneFlags.FINAL) !== 0),
        ).toEqual([]);
    });
});

describe('faithful island positioning (phase7)', () => {
    const clock = () => new Date(2026, 6, 21, 12);
    const drive = (script: string, tag: number) => {
        const c = createJohnnyStoryController({ random: () => 0, storage: memoryStorage(), now: clock });
        c.planFrom(script, tag, { storyDay: 1 });
        const out: StorySelection[] = [];
        do out.push(c.next());
        while (!out.at(-1)!.sequenceEnd && out.length < 30);
        return out;
    };

    it('pins a FISHING#4 chain to the binary fixed layout 2 for every scene in it', () => {
        // FISHING#4 carries catalogue word +0xd 0x20: FUN_1010_1c41 sets 30c0 = 1 and
        // FUN_1010_1b00 bakes the island at 30c6 = 0x11, 30c4 = 0x135 (layer 0 at
        // 17/309). The origin is per batch, so every scene in the chain shares it:
        // no mid-chain teleport.
        const selections = drive('FISHING.ADS', 4);
        const finalSel = selections.at(-1)!;
        expect(finalSel.tagId).toBe(4);
        for (const s of selections) expect(s.titleState).toMatchObject({ x: 0x11 - 0x121, y: 0x135 - 0x117 });
    });

    it('flagsB 0x1000 (30b2) stills the waves for the whole batch; nothing else does', () => {
        // BUILDING#2 carries 0x1000: every scene in its chain shows still waves.
        for (const selection of drive('BUILDING.ADS', 2)) expect(selection.titleState.waves).toBe(false);
        // ACTIVITY#1 (0x200 only) and FISHING#4 (0x400 only) keep the waves rolling.
        expect(drive('ACTIVITY.ADS', 1).at(-1)!.titleState.waves).toBe(true);
        expect(drive('FISHING.ADS', 4).at(-1)!.titleState.waves).toBe(true);
    });
});
