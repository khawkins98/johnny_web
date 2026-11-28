import type { PreviewRouteStep } from '../../../../dgds/scripting/runtime.ts';
import { bandById } from '../../story-steps.ts';
import type { PreferencesStore } from '../../state/preferences-store.ts';

export interface TimelineStatus {
    readonly storyDay: number;
    readonly band?: string | null;
    readonly lowTide?: boolean;
    readonly night?: boolean;
    readonly preview?: boolean;
    readonly island?: boolean;
    readonly forceNight?: boolean;
    readonly forceHighTide?: boolean;
    readonly tidePhase?: number;
    readonly startTime?: number;
    readonly active?: { readonly script: string; readonly tagId: number } | null;
    readonly current?: number;
    readonly total?: number;
}

export interface TimelineRunRequest {
    mode: 'live' | 'preview' | 'preview-child' | 'sequence';
    script?: string;
    tagId?: number;
    storyDay?: number;
    band?: string | null;
    slot?: number;
    childTag?: number;
    route?: readonly PreviewRouteStep[];
}

export interface MapResumeState {
    filter: string | null;
    place: string | null;
    mapDay: number | null;
}

export interface ClockNoticeOptions {
    preferences: PreferencesStore;
    getStatus?: () => TimelineStatus | null;
    startRun?: (request: TimelineRunRequest) => unknown;
    keepVisit?: (visit?: { storyDay?: number; band?: string | null; preview?: boolean }) => void;
    onReturnToMap?: (resume: MapResumeState | null) => void;
    container?: HTMLElement;
}

export interface ClockNoticeHandle {
    element: HTMLElement;
    update: (status: TimelineStatus | null) => void;
    markVisit: (resume: MapResumeState | null) => void;
    markChildVisit: () => void;
    clearResume: () => void;
    destroy: () => void;
}

/** Summarize the current story day, sky, scene exceptions, and beach tide. */
export function describeClockConditions(status: TimelineStatus, preferences: PreferencesStore): string {
    const local = preferences.get('jc-time') === 'local';
    const night =
        status?.forceNight || status?.band
            ? Boolean(status?.night)
            : local
              ? new Date().getHours() < 6 || new Date().getHours() >= 18
              : Boolean(status?.night);
    const sky = status?.island === false ? 'off-island scene (no island sky)' : `${night ? 'night' : 'day'} sky`;
    const exception =
        (status?.forceNight && status?.band !== 'night' ? ' · Scene requires night' : '') +
        (status?.forceHighTide ? ' · Scene requires high tide' : '');
    return `Playing day ${status?.storyDay ?? 1} · ${sky}${exception} · Beach: ${status?.lowTide ? 'low' : 'high'} tide${status?.island === false ? ' (when on island)' : ''}`;
}

/**
 * Floating notice shown during a temporary Timeline or Log visit, offering
 * "Go back" to the interrupted live gag or "Stay here" to save the visited clock.
 */
export function createClockNotice({
    preferences,
    getStatus,
    startRun,
    keepVisit,
    onReturnToMap,
    container = document.body,
}: ClockNoticeOptions): ClockNoticeHandle {
    const clockNotice = document.createElement('aside');
    clockNotice.id = 'timeline-clock-notice';
    clockNotice.hidden = true;

    const clockMessage = document.createElement('span');
    clockMessage.setAttribute('role', 'status');

    const returnLive = document.createElement('button');
    returnLive.type = 'button';
    returnLive.className = 'story-steps-play';
    returnLive.id = 'timeline-go-back';
    returnLive.textContent = 'Go back';
    returnLive.title = 'Return now to the day and gag you left. Nothing from this visit is saved.';

    const saveClock = document.createElement('button');
    saveClock.type = 'button';
    saveClock.id = 'timeline-save-clock';
    saveClock.className = 'story-steps-play';
    saveClock.textContent = 'Stay here';
    saveClock.title = 'Carry on from here: this day and time of day become your saved place in the story.';

    clockNotice.append(clockMessage, returnLive, saveClock);
    container.appendChild(clockNotice);

    let destroyed = false;
    // A visit started from the map: Go back then returns to the map as well as to the gag that
    // was interrupted. A visit started elsewhere (the Log) leaves the Timeline closed.
    let visitFromTimeline = false;
    // What the map was showing when the pick was made, so coming back does not lose it.
    let mapToResume: MapResumeState | null = null;
    // Go back was pressed before the interrupted gag is running again: open once it is.
    let reopenWhenPlaying = false;
    let reopenToken = 0;
    let temporaryStatus: TimelineStatus | null = null;

    const reopenMap = (token = reopenToken): void => {
        if (destroyed || token !== reopenToken) return;
        reopenWhenPlaying = false;
        const resume = mapToResume;
        onReturnToMap?.(resume);
    };

    const onReturnLiveClick = (): void => {
        if (destroyed) return;
        // Only a single gag picked in the Timeline: a whole visit comes from the Log.
        const reopen = visitFromTimeline && Boolean(temporaryStatus?.preview);
        visitFromTimeline = false;
        startRun?.({ mode: 'live' });
        if (!reopen) return;
        if (getStatus?.()?.active) reopenMap();
        else reopenWhenPlaying = true;
    };

    const onSaveClockClick = (): void => {
        if (destroyed) return;
        if (!bandById(temporaryStatus?.band)) return;
        // The story clock now stands at this time of day, so the sky follows it.
        preferences.set('jc-time', 'original');
        keepVisit?.();
    };

    returnLive.addEventListener('click', onReturnLiveClick);
    saveClock.addEventListener('click', onSaveClockClick);

    const update = (status: TimelineStatus | null): void => {
        if (destroyed) return;
        // The visit is over (it ran out, or was kept with Stay here): nothing to come back from.
        if (temporaryStatus?.band && !status?.band) visitFromTimeline = false;
        // A whole visit is running: that came from the Log, whatever was picked before it.
        if (status?.band && !status.preview) visitFromTimeline = false;
        if (reopenWhenPlaying && status?.active && !status.band) {
            reopenWhenPlaying = false;
            const token = reopenToken;
            queueMicrotask(() => reopenMap(token));
        }
        temporaryStatus = status;
        clockNotice.hidden = !status?.band;
        const band = bandById(status?.band);
        // Three short lines: where you are, how long for, and (only when it contradicts the
        // choice) why the sky differs. Tide is not something the viewer picks, so it is left
        // to the Timeline's own status line.
        clockMessage.replaceChildren();
        if (band) {
            const where = document.createElement('strong');
            where.textContent = `Visiting Day ${status?.storyDay ?? 1} · ${band.label}`;
            const textLines = [
                status?.preview
                    ? 'Just this gag, then back to where you were.'
                    : 'Just this visit, then back to where you were.',
            ];
            if (status?.forceNight && status.band !== 'night') textLines.push('This scene always plays at night.');
            clockMessage.append(
                where,
                ...textLines.map((text) => Object.assign(document.createElement('span'), { textContent: text })),
            );
        }
    };

    const markVisit = (resume: MapResumeState | null): void => {
        if (destroyed) return;
        reopenToken++;
        visitFromTimeline = true;
        mapToResume = resume;
    };

    const markChildVisit = (): void => {
        if (destroyed) return;
        reopenToken++;
        visitFromTimeline = true;
    };

    const clearResume = (): void => {
        reopenToken++;
        mapToResume = null;
        reopenWhenPlaying = false;
    };

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        reopenToken++;
        reopenWhenPlaying = false;
        visitFromTimeline = false;
        mapToResume = null;
        temporaryStatus = null;
        returnLive.removeEventListener('click', onReturnLiveClick);
        saveClock.removeEventListener('click', onSaveClockClick);
        clockNotice.remove();
    };

    return {
        element: clockNotice,
        update,
        markVisit,
        markChildVisit,
        clearResume,
        destroy,
    };
}
