import type { LoadedAdsResource } from '../../../../dgds/resources/ads.ts';
import { JOHNNY_SCENES } from '../../story-controller.ts';
import { TIDE_BANDS, bandForPhase, gagsFor, keySceneFor, type DescribedGag, type GagRef } from '../../story-steps.ts';

export interface DebugSequenceStatus {
    readonly storyDay: number;
    readonly band?: string | null;
    readonly lowTide?: boolean;
    readonly preview?: boolean;
    readonly active?: { readonly script: string; readonly tagId: number } | null;
    readonly current?: number;
    readonly total?: number;
    readonly tidePhase?: number;
    readonly startTime?: number;
}

export interface DebugRunRequest {
    mode: 'live' | 'preview' | 'preview-child' | 'sequence';
    script?: string;
    tagId?: number;
    storyDay?: number;
    band?: string | null;
}

export interface EnhancedSequenceTools {
    status?: () => DebugSequenceStatus | null;
    subscribeStatus?: (listener: (status: DebugSequenceStatus | null) => void) => (() => void) | void;
    startRun?: (request: DebugRunRequest) => unknown;
    getStoryDay?: () => number;
    setStoryDay?: (day: number) => number;
}

const keyOf = (gag: GagRef): string => `${gag.script}:${gag.tagId}`;
const catalogue = new Set(JOHNNY_SCENES.filter((g) => g.script !== 'POSE' && g.script !== 'STAND.ADS').map(keyOf));

export interface IslandLogDrawerOptions {
    hud: HTMLElement;
    sequenceTools?: EnhancedSequenceTools | null;
    resolveEntry?: (name: string) => unknown;
    isHudVisible?: () => boolean;
    onOpenChange?: (open: boolean) => void;
    onCloseRequest?: () => void;
    onAnnounce?: (message: string) => void;
    onStatusChange?: () => void;
}

export interface IslandLogDrawerHandle {
    isOpen: () => boolean;
    setOpen: (value: boolean) => void;
    syncVisibility: (hudVisible: boolean) => void;
    getStatus: () => DebugSequenceStatus | null;
    getSeenCount: () => number;
    render: (state: {
        day: number;
        band: (typeof TIDE_BANDS)[number] | undefined;
        playbackRate: number;
        watching: number;
    }) => void;
    destroy: () => void;
}

export function createIslandLogDrawer({
    hud,
    sequenceTools = null,
    resolveEntry = () => null,
    isHudVisible = () => true,
    onOpenChange,
    onCloseRequest,
    onAnnounce,
    onStatusChange,
}: IslandLogDrawerOptions): IslandLogDrawerHandle {
    const rail = document.createElement('aside');
    rail.id = 'jc-log';
    rail.setAttribute('aria-label', 'Island Log');
    rail.hidden = true;
    rail.innerHTML = `<header class="jc-log-title"><h2>Island Log</h2><button class="jc-log-close" aria-label="Close Island Log">×</button></header>
        <div class="jc-log-body"><section><span class="jc-eyebrow">Story position</span><h3 id="jc-log-day">Day 1 of 11</h3><div class="jc-day-track" aria-hidden="true">${Array.from({ length: 11 }, (_, i) => `<span data-day="${i + 1}"></span>`).join('')}</div><p class="jc-log-note" id="jc-log-weather">A little island. A long story.</p></section>
        <section class="jc-current"><span class="jc-eyebrow">Now playing</span><h3 id="jc-current-gag">Johnny settles in</h3><div class="jc-visit-row"><span id="jc-visit-label">Current visit</span><span id="jc-visit-count">—</span></div><progress id="jc-visit-progress" aria-label="Position in current visit" max="1" value="0"></progress></section>
        <details class="jc-log-details"><summary>Session statistics</summary>        <dl class="jc-stat-grid"><div><dt>Gags visited</dt><dd id="jc-gags-seen">0 / ${catalogue.size}</dd></div><div><dt>Watching for</dt><dd id="jc-watch-time">00:00</dd></div><div><dt>Days visited</dt><dd id="jc-days-seen">0 / 11</dd></div><div><dt>Playback speed</dt><dd id="jc-live-speed">1×</dd></div></dl>
        <p class="jc-log-note">Unique gags · this playback session</p>
</details>
        </div><section class="jc-log-navigation" aria-label="Day and gag navigation"><span class="jc-eyebrow">Take a look around</span>
        <label for="jc-jump-day">Story day</label><div class="jc-nav-row"><button id="jc-day-prev" aria-label="Play previous story day">‹</button><select id="jc-jump-day" aria-label="Story day">${Array.from({ length: 11 }, (_, i) => `<option value="${i + 1}">Day ${i + 1}</option>`).join('')}</select><button id="jc-day-next" aria-label="Play next story day">›</button></div>
        <label for="jc-jump-band">Time of day</label><select id="jc-jump-band">${TIDE_BANDS.map((b) => `<option value="${b.id}">${b.label}</option>`).join('')}</select>
        <button class="jc-full-width jc-play-day" id="jc-play-day">Visit this day →</button>
        <div class="jc-nav-row"><button id="jc-gag-prev" aria-label="Play previous gag">‹ Previous gag</button><button id="jc-gag-next" aria-label="Play next gag">Next gag ›</button></div>
        <details class="jc-log-details"><summary>Choose a specific gag</summary><label for="jc-jump-gag">Gag on this day</label><select id="jc-jump-gag"></select><button id="jc-play-gag" class="jc-full-width jc-play-day">Play gag</button></details>
        <button id="jc-return-live" class="jc-full-width" title="Return to the day and gag you left">↶ Go back</button><p id="jc-log-error" class="jc-log-error" role="status"></p>
        </section>`;
    hud.append(rail);

    const $ = <T extends HTMLElement = HTMLElement>(id: string): T => rail.querySelector<T>('#' + id)!;
    const logClose = rail.querySelector<HTMLButtonElement>('.jc-log-close');
    const jumpDaySelect = $<HTMLSelectElement>('jc-jump-day');
    const jumpBandSelect = $<HTMLSelectElement>('jc-jump-band');
    const jumpGagSelect = $<HTMLSelectElement>('jc-jump-gag');
    const playDayBtn = $<HTMLButtonElement>('jc-play-day');
    const dayPrevBtn = $<HTMLButtonElement>('jc-day-prev');
    const dayNextBtn = $<HTMLButtonElement>('jc-day-next');
    const playGagBtn = $<HTMLButtonElement>('jc-play-gag');
    const gagPrevBtn = $<HTMLButtonElement>('jc-gag-prev');
    const gagNextBtn = $<HTMLButtonElement>('jc-gag-next');
    const returnLiveBtn = $<HTMLButtonElement>('jc-return-live');
    const logErrorEl = $('jc-log-error');
    const logDayEl = $('jc-log-day');
    const logWeatherEl = $('jc-log-weather');
    const gagsSeenEl = $('jc-gags-seen');
    const daysSeenEl = $('jc-days-seen');
    const liveSpeedEl = $('jc-live-speed');
    const watchTimeEl = $('jc-watch-time');
    const currentGagEl = $('jc-current-gag');
    const visitLabelEl = $('jc-visit-label');
    const visitCountEl = $('jc-visit-count');
    const visitProgressEl = $<HTMLProgressElement>('jc-visit-progress');
    const dayMarks = [...rail.querySelectorAll<HTMLElement>('[data-day]')];

    let destroyed = false;
    let railOpen = false;
    let status: DebugSequenceStatus | null = sequenceTools?.status?.() ?? null;
    let choices: DescribedGag[] = [];
    let picked = false;
    const seen = new Set<string>();
    const days = new Set<number>();

    const report = (message: string): void => {
        logErrorEl.textContent = message;
        onAnnounce?.(message);
    };

    const invoke = (fn: () => void): void => {
        try {
            fn();
            report('');
        } catch {
            report('Could not start that visit. Try another gag.');
        }
    };

    function gagName(gag: GagRef | null | undefined): string {
        if (!gag) return 'Johnny settles in';
        if (gag.script === 'POSE') return 'A moment on the island';
        try {
            const ads = resolveEntry(gag.script) as LoadedAdsResource | null | undefined;
            return (
                ads?.scenes?.find((s) => s.tagId?.id === gag.tagId)?.tagId?.description ||
                `${gag.script.replace(/\.ADS$/, '')} · ${gag.tagId}`
            );
        } catch {
            return `${gag.script} · ${gag.tagId}`;
        }
    }

    function updateNavigation(): void {
        const capable = typeof sequenceTools?.startRun === 'function';
        const day = Number(jumpDaySelect.value);
        for (const btn of [playGagBtn, gagPrevBtn, gagNextBtn]) {
            btn.disabled = !capable || !choices.length;
        }
        for (const btn of [playDayBtn, dayPrevBtn, dayNextBtn]) {
            btn.disabled = !capable || typeof sequenceTools?.setStoryDay !== 'function' || !keySceneFor(day);
        }
        dayPrevBtn.disabled ||= day <= 1;
        dayNextBtn.disabled ||= day >= 11;
        // Only a temporary visit or preview has somewhere to go back to.
        returnLiveBtn.disabled = !capable || !(status?.band || status?.preview);
        jumpGagSelect.disabled = !capable || !choices.length;
    }

    function fillGags(): void {
        const previous = choices[Number(jumpGagSelect.value)];
        choices = gagsFor(
            Number(jumpDaySelect.value),
            TIDE_BANDS.find((b) => b.id === jumpBandSelect.value) || TIDE_BANDS[0]!,
        );
        jumpGagSelect.replaceChildren(...choices.map((g, i) => new Option(gagName(g), String(i))));
        const selected = picked ? previous : status?.active;
        if (selected) {
            const at = choices.findIndex((g) => keyOf(g) === keyOf(selected));
            if (at >= 0) jumpGagSelect.value = String(at);
        }
        updateNavigation();
    }

    function playDay(day: number): void {
        const gag = keySceneFor(day);
        if (!gag) return;
        picked = false;
        jumpDaySelect.value = String(day);
        fillGags();
        invoke(() => {
            // A visit is temporary: the saved story day changes only through Stay here.
            sequenceTools?.startRun?.({
                mode: 'sequence',
                script: gag.script,
                tagId: gag.tagId,
                storyDay: day,
                band: jumpBandSelect.value,
            });
        });
    }

    function playGag(delta = 0): void {
        if (!choices.length) return;
        const at = (Number(jumpGagSelect.value) + delta + choices.length) % choices.length;
        jumpGagSelect.value = String(at);
        const gag = choices[at];
        if (!gag) return;
        invoke(() =>
            sequenceTools?.startRun?.({
                mode: 'preview',
                script: gag.script,
                tagId: gag.tagId,
                storyDay: gag.keyDay || Number(jumpDaySelect.value),
                band: jumpBandSelect.value,
            }),
        );
    }

    function setOpen(value: boolean): void {
        if (destroyed) return;
        railOpen = value;
        rail.hidden = !value || !isHudVisible();
        onOpenChange?.(value);
    }

    function syncVisibility(hudVisible: boolean): void {
        if (destroyed) return;
        rail.hidden = !hudVisible || !railOpen;
    }

    function render({
        day,
        band,
        playbackRate,
        watching,
    }: {
        day: number;
        band: (typeof TIDE_BANDS)[number] | undefined;
        playbackRate: number;
        watching: number;
    }): void {
        if (destroyed) return;
        const total = status?.total ?? 0;
        const current = total > 0 ? Math.max(0, Math.min(total, status?.current ?? 0)) : 0;
        logDayEl.textContent = `Day ${day} of 11`;
        logWeatherEl.textContent = `${band?.label || 'Island time'}${status?.lowTide != null ? ' · ' + (status.lowTide ? 'Low tide' : 'High tide') : ''}`;
        for (const mark of dayMarks) {
            mark.classList.toggle('is-current', Number(mark.dataset.day) === day);
            mark.classList.toggle('is-visited', days.has(Number(mark.dataset.day)));
        }
        gagsSeenEl.textContent = `${seen.size} / ${catalogue.size}`;
        daysSeenEl.textContent = `${days.size} / 11`;
        liveSpeedEl.textContent = `${playbackRate}×`;
        const seconds = Math.floor(watching);
        watchTimeEl.textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
        currentGagEl.textContent = gagName(status?.active);
        visitLabelEl.textContent = status?.preview ? 'Gag preview' : 'Current visit';
        visitCountEl.textContent = total > 0 ? `${current} / ${total}` : '—';
        visitProgressEl.max = total || 1;
        visitProgressEl.value = current;
    }

    function storyChanged(next: DebugSequenceStatus | null): void {
        if (destroyed) return;
        status = next;
        const day = next?.storyDay ?? sequenceTools?.getStoryDay?.() ?? 1;
        days.add(day);
        if (next?.active && catalogue.has(keyOf(next.active))) seen.add(keyOf(next.active));
        if (!picked) {
            jumpDaySelect.value = String(day);
            jumpBandSelect.value =
                next?.band || bandForPhase(next?.tidePhase as number | null | undefined)?.id || 'early';
        }
        fillGags();
        if (onStatusChange) {
            onStatusChange();
        } else {
            const band = TIDE_BANDS.find(
                (b) => b.id === (status?.band || bandForPhase(status?.tidePhase as number | null | undefined)?.id),
            );
            render({ day, band, playbackRate: 1, watching: 0 });
        }
    }

    if (logClose) {
        logClose.onclick = () => {
            setOpen(false);
            onCloseRequest?.();
        };
    }

    jumpDaySelect.onchange = jumpBandSelect.onchange = () => {
        picked = true;
        fillGags();
    };
    playDayBtn.onclick = () => playDay(Number(jumpDaySelect.value));
    dayPrevBtn.onclick = () => playDay(Math.max(1, Number(jumpDaySelect.value) - 1));
    dayNextBtn.onclick = () => playDay(Math.min(11, Number(jumpDaySelect.value) + 1));
    jumpGagSelect.onchange = () => {
        picked = true;
    };
    playGagBtn.onclick = () => playGag();
    gagPrevBtn.onclick = () => playGag(-1);
    gagNextBtn.onclick = () => playGag(1);
    returnLiveBtn.onclick = () => {
        picked = false;
        invoke(() => sequenceTools?.startRun?.({ mode: 'live' }));
    };

    const unsubscribeStatus = sequenceTools?.subscribeStatus?.(storyChanged);
    if (!sequenceTools?.subscribeStatus) storyChanged(status);

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        if (typeof unsubscribeStatus === 'function') unsubscribeStatus();
        if (logClose) logClose.onclick = null;
        jumpDaySelect.onchange = null;
        jumpBandSelect.onchange = null;
        jumpGagSelect.onchange = null;
        playDayBtn.onclick = null;
        dayPrevBtn.onclick = null;
        dayNextBtn.onclick = null;
        playGagBtn.onclick = null;
        gagPrevBtn.onclick = null;
        gagNextBtn.onclick = null;
        returnLiveBtn.onclick = null;
        choices = [];
        seen.clear();
        days.clear();
        rail.remove();
    };

    return {
        isOpen: () => railOpen,
        setOpen,
        syncVisibility,
        getStatus: () => status,
        getSeenCount: () => seen.size,
        render,
        destroy,
    };
}
