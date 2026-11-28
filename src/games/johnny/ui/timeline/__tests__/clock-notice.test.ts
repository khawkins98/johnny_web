// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage, createPreferencesStore } from '../../../state/preferences-store.ts';
import { createClockNotice, describeClockConditions } from '../clock-notice.ts';
import type { SequenceStatus } from '../../sequence-tools.ts';

describe('clock-notice', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it('renders #timeline-clock-notice hidden initially and updates status lines and exceptions', () => {
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const notice = createClockNotice({ preferences });

        const el = document.getElementById('timeline-clock-notice')!;
        expect(el).not.toBeNull();
        expect(el.hidden).toBe(true);
        expect(el.querySelector('[role="status"]')).not.toBeNull();
        expect(el.querySelector('#timeline-go-back')!.textContent).toBe('Go back');
        expect(el.querySelector('#timeline-save-clock')!.textContent).toBe('Stay here');

        // Preview visit with forceNight while band !== 'night'
        notice.update({
            storyDay: 4,
            band: 'early',
            night: true,
            forceNight: true,
            preview: true,
        });
        expect(el.hidden).toBe(false);
        expect([...el.querySelector('[role="status"]')!.children].map((n) => n.textContent)).toEqual([
            'Visiting Day 4 · Early day',
            'Just this gag, then back to where you were.',
            'This scene always plays at night.',
        ]);

        // Full visit (preview: false) at night omits redundant night exception line
        notice.update({
            storyDay: 7,
            band: 'night',
            night: true,
            forceNight: true,
            preview: false,
        });
        expect([...el.querySelector('[role="status"]')!.children].map((n) => n.textContent)).toEqual([
            'Visiting Day 7 · Night',
            'Just this visit, then back to where you were.',
        ]);

        // Clears and hides when band is absent or status is null
        notice.update({ storyDay: 7, band: null });
        expect(el.hidden).toBe(true);
        notice.update({ storyDay: 2, band: 'late' });
        expect(el.hidden).toBe(false);
        notice.update(null);
        expect(el.hidden).toBe(true);

        notice.destroy();
    });

    it('describes clock conditions for local vs original time, off-island, and exceptions', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 5, 1, 22, 0, 0)); // 22:00 local -> night
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        preferences.set('jc-time', 'local');

        expect(describeClockConditions({ storyDay: 3, night: false, lowTide: true }, preferences)).toBe(
            'Playing day 3 · night sky · Beach: low tide',
        );

        preferences.set('jc-time', 'original');
        expect(
            describeClockConditions(
                {
                    storyDay: 5,
                    band: 'early',
                    night: true,
                    forceNight: true,
                    forceHighTide: true,
                    lowTide: false,
                },
                preferences,
            ),
        ).toBe('Playing day 5 · night sky · Scene requires night · Scene requires high tide · Beach: high tide');

        expect(describeClockConditions({ storyDay: 3, island: false, lowTide: true }, preferences)).toBe(
            'Playing day 3 · off-island scene (no island sky) · Beach: low tide (when on island)',
        );
    });

    it('Go back runs live mode and reopens map via microtask only for Timeline preview visits', async () => {
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const startRun = vi.fn();
        const onReturnToMap = vi.fn();
        let currentStatus: SequenceStatus | null = {
            storyDay: 2,
            band: 'early',
            preview: true,
            active: { script: 'BUILDING.ADS', tagId: 1 },
        };
        const notice = createClockNotice({
            preferences,
            getStatus: () => currentStatus,
            startRun,
            onReturnToMap,
        });

        // Case 1: Timeline preview where active becomes live asynchronously after Go back
        notice.markVisit({ filter: 'night', place: 'campfire', mapDay: null });
        notice.update(currentStatus);
        currentStatus = { storyDay: 2, band: null, active: null };
        document.getElementById('timeline-go-back')!.click();
        expect(startRun).toHaveBeenCalledWith({ mode: 'live' });
        expect(onReturnToMap).not.toHaveBeenCalled();

        // Live status arrives -> schedules reopenMap in microtask
        notice.update({ storyDay: 2, band: null, active: { script: 'FISHY.ADS', tagId: 5 } });
        await Promise.resolve();
        expect(onReturnToMap).toHaveBeenCalledWith({ filter: 'night', place: 'campfire', mapDay: null });

        // Case 2: Timeline preview where active is already truthy on click -> reopens immediately
        onReturnToMap.mockClear();
        notice.markVisit({ filter: null, place: null, mapDay: 4 });
        currentStatus = {
            storyDay: 4,
            band: 'late',
            preview: true,
            active: { script: 'MARY.ADS', tagId: 2 },
        };
        notice.update(currentStatus);
        document.getElementById('timeline-go-back')!.click();
        expect(onReturnToMap).toHaveBeenCalledWith({ filter: null, place: null, mapDay: 4 });

        // Case 3: Log-initiated whole visit (preview: false) clears visitFromTimeline and does NOT reopen map
        onReturnToMap.mockClear();
        notice.markVisit({ filter: null, place: 'fishing', mapDay: null });
        notice.update({
            storyDay: 6,
            band: 'night',
            preview: false,
            active: { script: 'FISHING.ADS', tagId: 3 },
        });
        document.getElementById('timeline-go-back')!.click();
        await Promise.resolve();
        expect(onReturnToMap).not.toHaveBeenCalled();

        notice.destroy();
    });

    it('Stay here persists jc-time original via PreferencesStore and calls keepVisit without startRun', () => {
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        preferences.set('jc-time', 'local');
        const startRun = vi.fn();
        const keepVisit = vi.fn();
        const notice = createClockNotice({
            preferences,
            startRun,
            keepVisit,
        });

        // Invalid/absent band ignores click
        notice.update({ storyDay: 2, band: 'bogus' });
        document.getElementById('timeline-save-clock')!.click();
        expect(preferences.get('jc-time')).toBe('local');
        expect(keepVisit).not.toHaveBeenCalled();

        // Valid band sets jc-time to original and calls keepVisit
        notice.update({ storyDay: 3, band: 'night', preview: true });
        document.getElementById('timeline-save-clock')!.click();
        expect(preferences.get('jc-time')).toBe('original');
        expect(keepVisit).toHaveBeenCalledOnce();
        expect(startRun).not.toHaveBeenCalled();

        notice.destroy();
    });

    it('destroy() removes DOM element and cancels pending microtask reopen', async () => {
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const onReturnToMap = vi.fn();
        const currentStatus: SequenceStatus = {
            storyDay: 2,
            band: 'early',
            preview: true,
            active: null,
        };
        const notice = createClockNotice({
            preferences,
            getStatus: () => currentStatus,
            onReturnToMap,
        });

        notice.markVisit({ filter: null, place: 'campfire', mapDay: null });
        notice.update(currentStatus);
        document.getElementById('timeline-go-back')!.click();
        notice.update({ storyDay: 2, band: null, active: { script: 'FISHY.ADS', tagId: 5 } });

        notice.destroy();
        expect(document.getElementById('timeline-clock-notice')).toBeNull();

        await Promise.resolve();
        expect(onReturnToMap).not.toHaveBeenCalled();
    });

    it('cancels already-queued microtask reopen when clearResume() or markVisit() runs before drain', async () => {
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const onReturnToMap = vi.fn();
        const currentStatus: SequenceStatus = {
            storyDay: 2,
            band: 'early',
            preview: true,
            active: null,
        };
        const notice = createClockNotice({
            preferences,
            getStatus: () => currentStatus,
            onReturnToMap,
        });

        // 1. clearResume() cancels pending microtask
        notice.markVisit({ filter: null, place: 'campfire', mapDay: null });
        notice.update(currentStatus);
        document.getElementById('timeline-go-back')!.click();
        notice.update({ storyDay: 2, band: null, active: { script: 'FISHY.ADS', tagId: 5 } });
        notice.clearResume();
        await Promise.resolve();
        expect(onReturnToMap).not.toHaveBeenCalled();

        // 2. markVisit() with a new visit cancels pending microtask from an earlier visit
        notice.markVisit({ filter: null, place: 'campfire', mapDay: null });
        notice.update(currentStatus);
        document.getElementById('timeline-go-back')!.click();
        notice.update({ storyDay: 2, band: null, active: { script: 'FISHY.ADS', tagId: 5 } });
        notice.markVisit({ filter: 'night', place: 'fishing', mapDay: null });
        await Promise.resolve();
        expect(onReturnToMap).not.toHaveBeenCalled();

        // 3. markChildVisit() also cancels pending microtask from an earlier visit
        notice.markVisit({ filter: null, place: 'campfire', mapDay: null });
        notice.update(currentStatus);
        document.getElementById('timeline-go-back')!.click();
        notice.update({ storyDay: 2, band: null, active: { script: 'FISHY.ADS', tagId: 5 } });
        notice.markChildVisit();
        await Promise.resolve();
        expect(onReturnToMap).not.toHaveBeenCalled();

        notice.destroy();
    });

    it('invokes onReturnToMap at most once when update() runs twice synchronously before microtask flush', async () => {
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const onReturnToMap = vi.fn();
        const notice = createClockNotice({
            preferences,
            getStatus: () => ({ storyDay: 2, band: 'early', preview: true, active: null }),
            onReturnToMap,
        });

        notice.markVisit({ filter: null, place: 'campfire', mapDay: null });
        notice.update({ storyDay: 2, band: 'early', preview: true, active: null });
        document.getElementById('timeline-go-back')!.click();

        const liveStatus: SequenceStatus = { storyDay: 2, band: null, active: { script: 'FISHY.ADS', tagId: 5 } };
        notice.update(liveStatus);
        notice.update(liveStatus);

        await Promise.resolve();
        expect(onReturnToMap).toHaveBeenCalledTimes(1);

        notice.destroy();
    });
});
