import { DEFAULT_START_TIME, startTimeForPhase, type StartTimeStorage } from '../start-time.ts';
import {
    createPreferencesStore,
    resolveBrowserStorage,
    type PreferencesStore,
    type StorageAdapter,
} from '../state/preferences-store.ts';

export { DEFAULT_START_TIME };

export interface StoryProgressOptions {
    storage?: StorageAdapter | StartTimeStorage | null;
    preferences?: PreferencesStore;
    now?: () => Date;
}

export interface StoryProgress {
    getEffectiveStartTime: () => number;
    getStartTime: () => number | null;
    setStartTimeForPhase: (phase: number) => number;
    updateStoryDay: (date?: Date) => number;
    unlockKeyframeDay: () => void;
    resetKeyframeTarget: () => void;
    getStoryDay: () => number;
    setStoryDay: (day: number) => number;
    advanceStoryDay: () => number;
    resetStory: () => number;
}

// Full y/m/d key with 0-based month: the binary compares day+month+year, so a run
// exactly one calendar year later must still register as a date change.
export const dateKey = (date: Date): string => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

export const createStoryProgress = ({
    storage,
    preferences,
    now = () => new Date(),
}: StoryProgressOptions = {}): StoryProgress => {
    // Once per load: forget retired keys (including pre-#61 first-run date).
    const prefs =
        preferences ??
        createPreferencesStore({
            storage: storage === undefined ? resolveBrowserStorage() : storage,
            migrateOnInit: true,
        });

    // StartTime (HHMM): the original's default 0900 unless the Settings "Start Time"
    // control stored an override (start-time.ts).
    const getEffectiveStartTime = (): number => prefs.get('jc-start-time-hhmm');

    // The stored Start Time override (normalized HHMM), or null when the 09:00
    // default applies.
    const getStartTime = (): number | null => {
        const startTime = prefs.get('jc-start-time-hhmm');
        return startTime === DEFAULT_START_TIME ? null : startTime;
    };

    const setStartTimeForPhase = (phase: number): number => {
        const nextStartTime = startTimeForPhase(now(), phase);
        prefs.set('jc-start-time-hhmm', nextStartTime);
        return nextStartTime;
    };

    // Dual-counter day advance, recovered from FUN_1018_0ba5. Two persisted counters:
    // `target` = the unlocked/keyframe day, and `cur` = the calendar day that chases it
    // one step per real-calendar-day change. A keyframe scene actually playing unlocks the
    // next day (target++).
    const updateStoryDay = (date: Date = now()): number => {
        const currentDate = dateKey(date);
        const storedDate = prefs.get('jc-story-date');
        let target = prefs.get('jc-story-target');
        let cur = prefs.get('jc-story-day');
        if (storedDate && storedDate !== currentDate) {
            if (cur < target) cur++; // calendar chases the unlocked target, one step per day
            if (cur > 11 || cur < 2) {
                target = 1;
                cur = 1;
            } // wrap/clamp to 1..11
        }
        prefs.set('jc-story-date', currentDate);
        prefs.set('jc-story-target', target);
        prefs.set('jc-story-day', cur);
        return cur;
    };

    // Unlock the next keyframe day: when a day-locked keyframe scene is planned AND the
    // calendar has caught up (target <= cur). Target reaches 12 uncapped so the next
    // calendar tick drives `cur` to 12 and wraps the story back to day 1.
    const unlockKeyframeDay = (): void => {
        const target = prefs.get('jc-story-target');
        const cur = prefs.get('jc-story-day');
        if (target <= cur) prefs.set('jc-story-target', target + 1);
    };

    // The keyframe gate's side effect (FUN_1018_0d76(0x80): `2d9b = 2d9c` once the 10%
    // draw passes, before any record is looked at): the unlocked target falls back to
    // the current day.
    const resetKeyframeTarget = (): void => {
        const cur = prefs.get('jc-story-day');
        prefs.set('jc-story-target', cur);
    };

    // Player/developer-facing story-day controls.
    const getStoryDay = (): number => Math.max(1, Math.min(11, prefs.get('jc-story-day')));

    const setStoryDay = (day: number): number => {
        const clamped = Math.max(1, Math.min(11, Number(day) || 1));
        prefs.set('jc-story-day', clamped);
        prefs.set('jc-story-target', clamped);
        prefs.set('jc-story-date', dateKey(now()));
        return clamped;
    };

    const advanceStoryDay = (): number => {
        const next = getStoryDay() >= 11 ? 1 : getStoryDay() + 1;
        return setStoryDay(next);
    };

    // Restarting the story leaves the Start Time setting alone: it is a clock
    // preference, not story progress.
    const resetStory = (): number => setStoryDay(1);

    return {
        getEffectiveStartTime,
        getStartTime,
        setStartTimeForPhase,
        updateStoryDay,
        unlockKeyframeDay,
        resetKeyframeTarget,
        getStoryDay,
        setStoryDay,
        advanceStoryDay,
        resetStory,
    };
};
