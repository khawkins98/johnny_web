import { describe, expect, it } from 'vitest';
import { createMemoryStorage, createPreferencesStore } from '../../state/preferences-store.ts';
import { createStoryProgress, dateKey } from '../story-progress.ts';

describe('story-progress', () => {
    it('supports injected PreferencesStore, partial StorageAdapter without removeItem, null storage, and throwing storage', () => {
        const mem = createMemoryStorage({ 'jc-story-day': '4', 'jc-start-time': '1030', 'jc-experience': 'vga' });
        const fromStore = createStoryProgress({
            preferences: createPreferencesStore({ storage: mem, migrateOnInit: true }),
            now: () => new Date(2026, 6, 21, 12),
        });
        expect(fromStore.getStoryDay()).toBe(4);
        expect(mem.getItem('jc-start-time')).toBeNull();
        expect(mem.getItem('jc-experience')).toBeNull();

        // Partial StartTimeStorage without removeItem (e.g. render-ours.mjs).
        const partialMap = new Map<string, string>([
            ['jc-start-time', '900'],
            ['jc-experience', 'classic'],
        ]);
        const partialProgress = createStoryProgress({
            storage: {
                getItem: (k) => partialMap.get(k) ?? null,
                setItem: (k, v) => {
                    partialMap.set(k, v);
                },
            },
            now: () => new Date(2026, 6, 21, 12),
        });
        expect(partialProgress.setStoryDay(5)).toBe(5);
        expect(partialMap.get('jc-story-day')).toBe('5');

        // Null storage falls back cleanly in memory without throwing.
        const nullProgress = createStoryProgress({ storage: null, now: () => new Date(2026, 6, 21, 12) });
        expect(nullProgress.getStoryDay()).toBe(1);
        expect(nullProgress.setStoryDay(7)).toBe(7);
        expect(nullProgress.getStoryDay()).toBe(7);

        // Throwing storage never throws at init, read, or write, and recovers once storage stops throwing.
        let shouldThrow = true;
        const backing = createMemoryStorage();
        const flaky = {
            getItem: (key: string) => {
                if (shouldThrow) throw new Error('read failed');
                return backing.getItem(key);
            },
            setItem: (key: string, value: string) => {
                if (shouldThrow) throw new Error('write failed');
                backing.setItem(key, value);
            },
            removeItem: (key: string) => {
                if (shouldThrow) throw new Error('remove failed');
                backing.removeItem(key);
            },
        };
        const flakyProgress = createStoryProgress({ storage: flaky, now: () => new Date(2026, 6, 21, 12) });
        expect(flakyProgress.setStoryDay(6)).toBe(6);
        expect(flakyProgress.getStoryDay()).toBe(6);
        expect(backing.getItem('jc-story-day')).toBeNull();

        shouldThrow = false;
        expect(flakyProgress.setStoryDay(8)).toBe(8);
        expect(backing.getItem('jc-story-day')).toBe('8');
    });

    it('cleans retired keys on init when creating an internal store', () => {
        const storage = createMemoryStorage({ 'jc-start-time': '1200', 'jc-experience': 'classic' });
        createStoryProgress({ storage });
        expect(storage.getItem('jc-start-time')).toBeNull();
        expect(storage.getItem('jc-experience')).toBeNull();
    });

    it('clamps getStoryDay and setStoryDay to 1..11 and writes 0-based month dateKey', () => {
        expect(dateKey(new Date(2026, 0, 5))).toBe('2026-0-5');
        expect(dateKey(new Date(2026, 6, 21))).toBe('2026-6-21');

        const storage = createMemoryStorage();
        const progress = createStoryProgress({ storage, now: () => new Date(2026, 6, 21, 12) });
        expect(progress.getStoryDay()).toBe(1);

        storage.setItem('jc-story-day', 'invalid');
        expect(progress.getStoryDay()).toBe(1);
        storage.setItem('jc-story-day', '99');
        expect(progress.getStoryDay()).toBe(11);

        expect(progress.setStoryDay(0)).toBe(1);
        expect(progress.setStoryDay(99)).toBe(11);
        expect(progress.setStoryDay(6)).toBe(6);
        expect(storage.getItem('jc-story-day')).toBe('6');
        expect(storage.getItem('jc-story-target')).toBe('6');
        expect(storage.getItem('jc-story-date')).toBe('2026-6-21');
    });

    it('advances story day with 11 -> 1 wrap and resets story while keeping Start Time', () => {
        const storage = createMemoryStorage({
            'jc-story-day': '8',
            'jc-story-target': '9',
            'jc-start-time-hhmm': '1030',
        });
        const progress = createStoryProgress({ storage, now: () => new Date(2026, 6, 21, 12) });

        expect(progress.advanceStoryDay()).toBe(9);
        progress.setStoryDay(11);
        expect(progress.advanceStoryDay()).toBe(1);

        progress.setStoryDay(8);
        expect(progress.resetStory()).toBe(1);
        expect(storage.getItem('jc-story-day')).toBe('1');
        expect(storage.getItem('jc-story-target')).toBe('1');
        expect(storage.getItem('jc-story-date')).toBe('2026-6-21');
        expect(storage.getItem('jc-start-time-hhmm')).toBe('1030');
        expect(progress.getStartTime()).toBe(1030);
    });

    it('reads/writes Start Time with 900 default -> null persisted and half-hour rounding', () => {
        const storage = createMemoryStorage();
        const progress = createStoryProgress({ storage, now: () => new Date(2026, 6, 21, 12) });
        expect(progress.getStartTime()).toBeNull();
        expect(progress.getEffectiveStartTime()).toBe(900);

        storage.setItem('jc-start-time-hhmm', '721');
        expect(progress.getStartTime()).toBe(700);
        expect(progress.getEffectiveStartTime()).toBe(700);

        expect(progress.setStartTimeForPhase(12)).toBe(600);
        expect(progress.getStartTime()).toBe(600);
    });

    it('updates story day via dual-counter rules, year-aware date comparison, and 12-day wrap', () => {
        // Same date: no-op even when cur < target.
        const sameDayStorage = createMemoryStorage({
            'jc-story-date': '2026-6-21',
            'jc-story-day': '3',
            'jc-story-target': '6',
        });
        const sameDay = createStoryProgress({ storage: sameDayStorage });
        expect(sameDay.updateStoryDay(new Date(2026, 6, 21, 12))).toBe(3);

        // Exactly 1 year later still registers as a date change.
        const yearLaterStorage = createMemoryStorage({
            'jc-story-date': '2026-6-21',
            'jc-story-day': '3',
            'jc-story-target': '6',
        });
        const yearLater = createStoryProgress({ storage: yearLaterStorage });
        expect(yearLater.updateStoryDay(new Date(2027, 6, 21, 12))).toBe(4);
        expect(yearLaterStorage.getItem('jc-story-date')).toBe('2027-6-21');

        // cur < 2 clamps to 1 when date changes and cur did not reach 2.
        const lowStorage = createMemoryStorage({
            'jc-story-date': '2026-6-20',
            'jc-story-day': '1',
            'jc-story-target': '1',
        });
        const lowProgress = createStoryProgress({ storage: lowStorage });
        expect(lowProgress.updateStoryDay(new Date(2026, 6, 21, 12))).toBe(1);

        // 12-day wrap: cur=11, target=12 -> cur hits 12 -> wraps cur=1, target=1.
        const wrapStorage = createMemoryStorage({
            'jc-story-date': '2026-6-20',
            'jc-story-day': '11',
            'jc-story-target': '12',
        });
        const wrapProgress = createStoryProgress({ storage: wrapStorage });
        expect(wrapProgress.updateStoryDay(new Date(2026, 6, 21, 12))).toBe(1);
        expect(wrapStorage.getItem('jc-story-day')).toBe('1');
        expect(wrapStorage.getItem('jc-story-target')).toBe('1');
    });

    it('supports uncapped unlockKeyframeDay (11 -> 12) and resetKeyframeTarget', () => {
        const storage = createMemoryStorage({ 'jc-story-day': '11', 'jc-story-target': '11' });
        const progress = createStoryProgress({ storage });

        progress.unlockKeyframeDay();
        expect(storage.getItem('jc-story-target')).toBe('12');

        // No-op when target > cur.
        progress.unlockKeyframeDay();
        expect(storage.getItem('jc-story-target')).toBe('12');

        progress.resetKeyframeTarget();
        expect(storage.getItem('jc-story-target')).toBe('11');
    });
});
