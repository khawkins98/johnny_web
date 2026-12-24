import { describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '../../state/preferences-store.ts';
import type { StoryRandomSource, StorySelection } from '../story-planner.ts';
import { createJohnnyStoryController, type StorySequenceStatus } from '../visit-controller.ts';

const keyOf = (s: { script: string; tagId: number }) => `${s.script}#${s.tagId}`;

describe('visit-controller', () => {
    const setup = (initial: Record<string, string> = {}) => {
        const storage = createMemoryStorage(initial);
        const controller = createJohnnyStoryController({
            random: () => 0,
            storage,
            now: () => new Date(2026, 6, 21, 12),
        });
        return { controller, storage };
    };

    it('manages initial state, status subscriptions, queue advancement, and 0..4..0 transition rotation', () => {
        const { controller } = setup();
        expect(controller.status()).toBeNull();
        expect(controller.snapshot()).toEqual([]);

        const seen: Array<StorySequenceStatus | null> = [];
        const unsub = controller.subscribeStatus((status) => seen.push(status));
        expect(seen).toEqual([null]);

        const first = controller.next();
        expect(controller.status()).toMatchObject({
            current: 1,
            remaining: first.sequence.total - 1,
            active: { script: first.script, tagId: first.tagId },
        });
        expect(seen.at(-1)).toBe(controller.status());

        unsub();
        const countAfterUnsub = seen.length;
        const wipes: number[] = [];
        let sel: StorySelection = first;
        while (!sel.sequenceEnd) sel = controller.next();
        wipes.push(sel.transition!);
        for (let i = 0; i < 5; i++) {
            do sel = controller.next();
            while (!sel.sequenceEnd);
            wipes.push(sel.transition!);
        }
        expect(wipes).toEqual([0, 1, 2, 3, 4, 0]);
        expect(seen).toHaveLength(countAfterUnsub);
    });

    it('previews isolated selections without mutating queue, status, or heldPlace and validates inputs', () => {
        const { controller } = setup();
        controller.next();
        const statusBefore = controller.status();
        const queueBefore = controller.snapshot().map(keyOf);

        const preview = controller.preview('JOHNNY.ADS', 3, { storyDay: 1, band: 'night' });
        expect(preview).toMatchObject({
            script: 'JOHNNY.ADS',
            tagId: 3,
            preview: true,
            sequenceEnd: false,
            transition: null,
            titleState: { storyDay: 6, night: true, band: 'night' },
        });
        expect(controller.status()).toBe(statusBefore);
        expect(controller.snapshot().map(keyOf)).toEqual(queueBefore);

        expect(() => controller.preview('UNKNOWN.ADS', 1)).toThrow(RangeError);
        expect(() => controller.preview('STAND.ADS', 1, { band: 'bogus' })).toThrow(RangeError);
    });

    it('anchors ordinary scenes at index 0 and finals at end in planFrom, holding place and validating inputs', () => {
        const { controller } = setup();
        controller.next();

        const ordinaryStatus = controller.planFrom('STAND.ADS', 1, { storyDay: 4, band: 'early' });
        expect(ordinaryStatus?.anchor).toEqual({ script: 'STAND.ADS', tagId: 1 });
        expect(controller.snapshot()[0]).toMatchObject({ script: 'STAND.ADS', tagId: 1 });

        const finalStatus = controller.planFrom('FISHING.ADS', 3, { storyDay: 4, band: 'late' });
        expect(finalStatus?.final).toEqual({ script: 'FISHING.ADS', tagId: 3 });
        expect(controller.snapshot().at(-1)).toMatchObject({ script: 'FISHING.ADS', tagId: 3, sequenceEnd: true });

        expect(() => controller.planFrom('UNKNOWN.ADS', 1)).toThrow(RangeError);
        expect(() => controller.planFrom('STAND.ADS', 1, { band: 'bogus' })).toThrow(RangeError);
    });

    it('keeps an unlocked next day when Stay here keeps the current day', () => {
        const { controller, storage } = setup({
            'jc-story-day': '2',
            'jc-story-target': '3',
            'jc-story-date': '2026-6-21',
        });
        controller.keepVisit({ storyDay: 2, band: 'night', preview: true });
        expect(storage.getItem('jc-story-target')).toBe('3');
        controller.keepVisit({ storyDay: 5, preview: true });
        expect(storage.getItem('jc-story-target')).toBe('5');
    });

    it('reports the new Start Time after keeping a visit at another time of day', () => {
        const { controller } = setup();
        controller.planFrom('MISCGAG.ADS', 1, { storyDay: 7, band: 'night' });
        controller.next();
        controller.keepVisit({ storyDay: 7, band: 'night' });
        expect(controller.getStartTime()).toBe(600);
        expect(controller.status()?.startTime).toBe(600);
    });

    it('does not end a visit like the temporary visit just before it', () => {
        let seed = 1;
        const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0x100000000;
        const controller = createJohnnyStoryController({
            random,
            storage: createMemoryStorage(),
            now: () => new Date(2026, 6, 21, 12),
        });
        const ending = (): string => {
            for (;;) {
                const selection = controller.next();
                if (selection.sequenceEnd) return keyOf(selection);
            }
        };
        for (let i = 0; i < 300; i++) {
            controller.planFrom('ACTIVITY.ADS', 1, { storyDay: 1 });
            const visit = ending();
            expect(ending()).not.toBe(visit);
        }
    });

    it('handles holdPlace promotion, multi-hop preservation, returnToLive, keepVisit, clearRun, and setRandomSource', () => {
        const { controller, storage } = setup();
        // holdPlace is a no-op before anything is playing.
        controller.holdPlace('preview');
        controller.returnToLive(); // plans fresh live batch when nothing held
        expect(controller.status()?.current).toBe(0);

        const orig = controller.next();
        const origRest = controller.snapshot().map(keyOf);
        const origStatus = controller.status();
        controller.holdPlace('preview');
        // Multi-hop visit promotes preview -> visit and keeps original held place.
        controller.planFrom('MISCGAG.ADS', 1, { storyDay: 5, band: 'night' });
        controller.next();
        controller.returnToLive();
        expect(controller.status()).toBe(origStatus);
        expect(keyOf(controller.next())).toBe(keyOf(orig));
        expect(controller.snapshot().map(keyOf)).toEqual(origRest);

        // keepVisit during visit saves day + startTimeForPhase and clears band while keeping queue.
        controller.planFrom('MISCGAG.ADS', 1, { storyDay: 7, band: 'night' });
        controller.next();
        const visitRest = controller.snapshot().map(keyOf);
        controller.keepVisit({ storyDay: 7, band: 'night' });
        expect(controller.getStoryDay()).toBe(7);
        expect(controller.getStartTime()).toBe(600);
        expect(controller.status()?.band).toBeNull();
        expect(controller.snapshot().map(keyOf)).toEqual(visitRest);

        // keepVisit with preview: true clears queue for a fresh sequence on next().
        controller.keepVisit({ storyDay: 4, band: 'late', preview: true });
        expect(controller.snapshot()).toEqual([]);
        expect(storage.getItem('jc-story-day')).toBe('4');

        // clearRun zeroes queue/status without drawing RNG or mutating storage.
        const rngSpy = vi.fn(() => 0);
        const customController = createJohnnyStoryController({
            random: rngSpy,
            storage: createMemoryStorage(),
            now: () => new Date(2026, 6, 21, 12),
        });
        customController.next();
        const drawsBeforeClear = rngSpy.mock.calls.length;
        customController.clearRun();
        expect(customController.status()).toBeNull();
        expect(customController.snapshot()).toEqual([]);
        expect(rngSpy.mock.calls.length).toBe(drawsBeforeClear);

        // setRandomSource swaps the StoryRandomSource between runs.
        const sites: string[] = [];
        const swapped: StoryRandomSource = {
            modulo: (_d, site = '') => (sites.push(site), 0),
            bit: (_m, site = '') => (sites.push(site), 0),
            weightedBucket: (_w, site = '') => (sites.push(site), 1),
        };
        customController.setRandomSource(swapped);
        customController.next();
        expect(sites).toContain('director-keyframe-gate');
        expect(customController.describe('STAND.ADS', 1)?.action).toBe('starting-event');
    });
});
