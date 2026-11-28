import { browserPlayback } from '../../../dgds/hosts/browser-playback.ts';
import { __DEBUG__ } from '../../../dgds/hosts/browser-process.ts';
import type { LoadedAdsResource } from '../../../dgds/resources/ads.ts';
import { JOHNNY_SCENES } from '../story-controller.ts';
import { TIDE_BANDS, bandForPhase, gagsFor, keySceneFor, type DescribedGag, type GagRef } from '../story-steps.ts';
import deckCss from './playback-deck.css?inline';
import { islandTitle, paintedControl, cabinetArtwork, type PaintedControlName } from './island-art.ts';
import { getSharedPreferencesStore, type PreferencesStore } from '../state/preferences-store.ts';
import { createJohnnyUIState, type JohnnyUIState } from '../state/ui-events.ts';

interface DebugSequenceStatus {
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

interface DebugRunRequest {
    mode: 'live' | 'preview' | 'preview-child' | 'sequence';
    script?: string;
    tagId?: number;
    storyDay?: number;
    band?: string | null;
}

const PLAYBACK_RATES: readonly number[] = [0.5, 1, 2, 4];
/** 'receded' tucks the shelf below the page edge so the cabinet can use its height. */
export const SHELF_SETTING_KEY = 'jc-shelf';
/** 'hidden' removes the Show TV tab, leaving the bare picture when the Island TV is hidden. */
export const TV_TAB_SETTING_KEY = 'jc-tv-tab';
const PEEK_LINGER_MS = 600;
const isTyping = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    Boolean(target.matches?.('input, select, textarea, button, a, [contenteditable="true"]'));
const keyOf = (gag: GagRef): string => `${gag.script}:${gag.tagId}`;
const catalogue = new Set(JOHNNY_SCENES.filter((g) => g.script !== 'POSE' && g.script !== 'STAND.ADS').map(keyOf));

export interface EnhancedSettingsHandle {
    open: () => void;
    openPicture?: () => void;
    cyclePicturePreset?: () => string;
    refreshLayout?: () => void;
}

export interface EnhancedSequenceTools {
    status?: () => DebugSequenceStatus | null;
    subscribeStatus?: (listener: (status: DebugSequenceStatus | null) => void) => (() => void) | void;
    startRun?: (request: DebugRunRequest) => unknown;
    getStoryDay?: () => number;
    setStoryDay?: (day: number) => number;
}

export interface EnhancedUIHandle {
    hud: HTMLElement;
    setHudVisible: (value: boolean) => void;
    setRailOpen: (value: boolean) => void;
    setShelfReceded: (value: boolean, options?: { persist?: boolean }) => void;
    destroy: () => void;
}

/** Shared playback chrome. The engine and coordinator remain the only playback owners. */
export function setupEnhancedUI({
    settings = null,
    sequenceTools = null,
    sceneFlow = null,
    resolveEntry = () => null,
    preferences = getSharedPreferencesStore(),
    uiState = createJohnnyUIState(),
}: {
    settings?: EnhancedSettingsHandle | null;
    sequenceTools?: EnhancedSequenceTools | null;
    sceneFlow?: { open: () => void } | null;
    resolveEntry?: (name: string) => unknown;
    preferences?: PreferencesStore;
    uiState?: JohnnyUIState;
} = {}): EnhancedUIHandle {
    const style = document.createElement('style');
    style.textContent = deckCss;
    document.head.append(style);
    const hud = document.createElement('section');
    hud.id = 'enhanced-hud';
    hud.setAttribute('aria-label', 'Playback controls');
    hud.innerHTML = `<div id="jc-cabinet-matte" aria-hidden="true"><div></div></div><div id="jc-cabinet" role="group" aria-label="TV controls"><div class="island-cabinet-art" aria-hidden="true">${cabinetArtwork}</div><span id="jc-tv-picture-paint" class="jc-tv-knob-paint jc-tv-knob-picture" aria-hidden="true"></span><span id="jc-tv-speed-paint" class="jc-tv-knob-paint jc-tv-knob-speed" aria-hidden="true"></span><button id="jc-tv-picture" class="jc-tv-dial" type="button" aria-label="Next picture preset" title="Next picture preset"><span class="jc-tv-caption">Picture preset</span></button><button id="jc-tv-speed" class="jc-tv-dial" type="button" aria-label="Change playback speed" title="Change playback speed"><span class="jc-tv-caption">Speed</span></button><button id="jc-tv-pause" type="button" aria-label="Pause screensaver" title="Pause screensaver" aria-pressed="false"><span class="jc-tv-caption">Pause</span></button></div><div id="jc-shelf-edge" aria-hidden="true" hidden></div><button id="jc-shelf-handle" type="button" aria-controls="jc-deck" aria-expanded="false" aria-label="Show shelf" title="Show shelf" hidden><span>Show shelf</span></button><nav id="jc-deck" aria-label="Playback toolbar">
        <div id="jc-deck-tabs"><button id="jc-deck-recede" type="button" aria-label="Hide shelf" aria-keyshortcuts="B" title="Hide shelf [B]"><span>Hide shelf · B</span></button></div>
        <div class="jc-deck-brand"><div><strong><img src="${islandTitle}" alt="Johnny Web"></strong><small id="enhanced-hud-status"><span id="enhanced-hud-stage">Day 1</span> · <span id="enhanced-hud-name">On island time</span></small></div></div>
        <div class="jc-deck-tools"></div><span id="jc-deck-announcement" role="status"></span>
    </nav>
    <aside id="jc-log" aria-label="Island Log" hidden>
        <header class="jc-log-title"><h2>Island Log</h2><button class="jc-log-close" aria-label="Close Island Log">×</button></header>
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
        </section>
    </aside>`;
    document.body.append(hud);
    const $ = <T extends HTMLElement = HTMLElement>(id: string): T => hud.querySelector<T>('#' + id)!;
    const rail = $('jc-log');
    const tools = hud.querySelector<HTMLElement>('.jc-deck-tools')!;
    const deck = $('jc-deck');
    const shelfHandle = $<HTMLButtonElement>('jc-shelf-handle');
    const shelfEdge = $('jc-shelf-edge');
    const recede = $<HTMLButtonElement>('jc-deck-recede');
    const restore = document.createElement('button');
    restore.id = 'jc-deck-restore';
    restore.innerHTML =
        '<span><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4.5 1v3.5H1M7.5 1v3.5H11M11 7.5H7.5V11M1 7.5h3.5V11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>Show TV · H</span>';
    restore.title = 'Show the Island TV and shelf [H]';
    restore.setAttribute('aria-label', 'Show TV: bring back the Island TV and shelf');
    restore.setAttribute('aria-keyshortcuts', 'H');
    restore.hidden = true;
    // The tab can be dismissed for a bare picture; Options brings it back.
    const restoreBar = document.createElement('div');
    restoreBar.id = 'jc-deck-restore-bar';
    restoreBar.hidden = true;
    const restoreClose = document.createElement('button');
    restoreClose.id = 'jc-deck-restore-close';
    restoreClose.type = 'button';
    restoreClose.innerHTML = '<span aria-hidden="true">×</span>';
    restoreClose.title = 'Remove this tab (Options brings it back; H still shows the TV)';
    restoreClose.setAttribute('aria-label', 'Remove the Show TV tab');
    restoreBar.append(restore, restoreClose);
    document.body.append(restoreBar);
    const pauseOverlay = document.createElement('div');
    pauseOverlay.id = 'jc-pause-overlay';
    pauseOverlay.hidden = true;
    pauseOverlay.innerHTML =
        '<button type="button" aria-label="Resume screensaver"><strong>Paused</strong><small>Click or Space to resume</small></button>';
    document.body.append(pauseOverlay);
    const osd = document.createElement('div');
    osd.id = 'jc-tv-osd';
    osd.setAttribute('role', 'status');
    document.body.append(osd);
    let osdTimer: ReturnType<typeof setTimeout> | undefined;
    let hudVisible = true;
    let railOpen = false;
    let status: DebugSequenceStatus | null = sequenceTools?.status?.() ?? null;
    let animationFrame: number | null = null;
    let lastPaint = -Infinity;
    let lastSignature = '';
    let choices: DescribedGag[] = [];
    let picked = false;
    // A saved hidden shelf starts hidden: set the mode before the first layout and skip the slide,
    // so Play does not show the shelf, slide it away and catch the pointer on the way.
    let shelfReceded = preferences.get('jc-shelf') === 'receded';
    if (shelfReceded) {
        document.body.classList.add('jc-shelf-receded');
        hud.classList.add('is-shelf-instant');
        requestAnimationFrame(() => requestAnimationFrame(() => hud.classList.remove('is-shelf-instant')));
    }
    let tvTab = preferences.get('jc-tv-tab') !== 'hidden';
    uiState.setTvTab(tvTab ? 'shown' : 'hidden');
    const showTvTab = (): void => {
        restoreBar.hidden = restore.hidden = hudVisible || !tvTab;
    };
    const applyTvTabDetail = (detail: string): void => {
        tvTab = detail !== 'hidden';
        showTvTab();
    };
    const unsubscribeTvTabUi = uiState.on('tvTab', applyTvTabDetail);
    const unsubscribeTvTabPref = preferences.subscribe('jc-tv-tab', (value) => {
        uiState.setTvTab(value);
        applyTvTabDetail(value);
    });
    restoreClose.onclick = () => {
        preferences.set('jc-tv-tab', 'hidden');
        uiState.setTvTab('hidden');
        applyTvTabDetail('hidden');
        (document.activeElement as HTMLElement | null)?.blur?.();
        screenMessage('Tab removed · H shows the TV · Options brings the tab back');
    };
    let shelfPeeking = false;
    let peekPinned = false;
    let pointerOnShelf = false;
    let peekTimer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    const days = new Set<number>();
    let pictureTurns = 0;
    let speedTurns = 0;
    let lastSpeedIndex: number | null = null;
    let watching = 0;
    let previousTime: number | null = null;
    const positionScreenOverlays = (): void => {
        const picture = document.getElementById('mainCanvas') || document.getElementById('root');
        if (!picture) return;
        const rect = picture.getBoundingClientRect();
        for (const element of [pauseOverlay, osd]) {
            Object.assign(element.style, {
                left: rect.left + 'px',
                top: rect.top + 'px',
                width: rect.width + 'px',
                height: rect.height + 'px',
            });
        }
    };
    const refreshLayout = (): void => {
        settings?.refreshLayout?.();
        positionScreenOverlays();
    };
    const screenMessage = (message: string): void => {
        osd.textContent = message;
        osd.classList.add('is-visible');
        clearTimeout(osdTimer);
        osdTimer = setTimeout(() => osd.classList.remove('is-visible'), 2200);
    };
    const button = (
        id: string,
        label: string,
        symbol: PaintedControlName | 'hide',
        action: () => void,
    ): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.id = id;
        if (symbol !== 'hide') b.classList.add('island-art-control');
        b.innerHTML =
            symbol === 'hide'
                ? '<span><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M1 4.5V1h3.5M7.5 1H11v3.5M11 7.5V11H7.5M4.5 11H1V7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>Hide TV · H</span>'
                : paintedControl(symbol, symbol === 'speed' ? '1×' : symbol === 'sound' ? 'ON' : '');
        b.setAttribute('aria-label', label);
        b.title = label;
        b.onclick = action;
        (symbol === 'hide' ? $('jc-deck-tabs') : tools).append(b);
        return b;
    };
    const report = (message: string): void => {
        $('jc-log-error').textContent = message;
        $('jc-deck-announcement').textContent = message;
    };
    const invoke = (fn: () => void): void => {
        try {
            fn();
            report('');
        } catch {
            report('Could not start that visit. Try another gag.');
        }
    };
    const sound = button('jc-deck-sound', 'Sound', 'sound', () => {
        const next = preferences.get('jc-sound') === 'off' ? 'on' : 'off';
        preferences.set('jc-sound', next);
        renderStatus();
    });
    const speed = button('jc-deck-speed', '1×', 'speed', () => {
        const p = __DEBUG__.getPresentation();
        const nextRate =
            PLAYBACK_RATES[(Math.max(0, PLAYBACK_RATES.indexOf(p.playbackRate)) + 1) % PLAYBACK_RATES.length] ?? 1;
        __DEBUG__.setPlaybackRate(nextRate);
        renderStatus();
    });
    button('jc-deck-timeline', 'Timeline', 'book', () => sceneFlow?.open());
    button('jc-deck-picture', 'Picture', 'picture', () => settings?.openPicture?.());
    button('jc-deck-options', 'Options', 'options', () => settings?.open());
    const fullView = (): void => setFullView(!uiState.getState().fullView);
    button('jc-deck-fullscreen', 'Full view', 'full', fullView);
    function applyFullView(value: boolean): void {
        document.body.classList.toggle('jc-full-view', value);
        setHudVisible(!value);
    }
    function setFullView(value: boolean): void {
        uiState.setFullView(value);
    }
    // Receding shelf. The mode itself resizes the cabinet; a peek is only an overlay.
    const shelfZone: readonly HTMLElement[] = [deck, shelfHandle, shelfEdge];
    const onShelf = (node: EventTarget | null): boolean =>
        node instanceof Node && shelfZone.some((part) => part.contains(node));
    // Focus placed by the keyboard holds a peek open; focus left behind by a click does not.
    let keyboardInput = false;
    let lastPointerType = '';
    // Where focus goes when a shelf control would otherwise take it: a tucked control would
    // pull the shelf back out, so a hidden shelf hands focus to its handle instead.
    const focusShelf = (control: HTMLElement): void =>
        (shelfReceded ? shelfHandle : control).focus({ preventScroll: true });
    const keyboardFocusOnShelf = (): boolean => keyboardInput && onShelf(document.activeElement);
    function setShelfPeek(value: boolean, { moveFocus = true }: { moveFocus?: boolean } = {}): void {
        clearTimeout(peekTimer);
        const next = Boolean(value && shelfReceded && hudVisible);
        if (!next) peekPinned = false;
        if (next === shelfPeeking) return;
        shelfPeeking = next;
        hud.classList.toggle('is-shelf-peeking', next);
        shelfHandle.setAttribute('aria-expanded', String(next));
        // A tucked control must not keep focus where it cannot be seen.
        if (!next && moveFocus && shelfReceded && deck.contains(document.activeElement)) {
            shelfHandle.focus({ preventScroll: true });
        }
    }
    const settleShelfPeek = (): void => {
        clearTimeout(peekTimer);
        if (!shelfPeeking) return;
        peekTimer = setTimeout(() => {
            if (!peekPinned && !pointerOnShelf && !keyboardFocusOnShelf()) setShelfPeek(false);
        }, PEEK_LINGER_MS);
    };
    function setShelfReceded(value: boolean, { persist = true }: { persist?: boolean } = {}): void {
        const hadFocus = onShelf(document.activeElement);
        shelfReceded = Boolean(value);
        if (persist) preferences.set('jc-shelf', shelfReceded ? 'receded' : 'shown');
        setShelfPeek(false, { moveFocus: false });
        pointerOnShelf = false;
        document.body.classList.toggle('jc-shelf-receded', shelfReceded);
        // While tucked, the tab is only on screen with a raised shelf, where it offers to keep it there.
        if (recede.firstElementChild) {
            recede.firstElementChild.textContent = shelfReceded ? 'Keep shelf · B' : 'Hide shelf · B';
        }
        recede.setAttribute('aria-label', shelfReceded ? 'Keep shelf showing' : 'Hide shelf');
        recede.title = shelfReceded ? 'Keep the shelf showing [B]' : 'Hide shelf [B]';
        shelfHandle.hidden = shelfEdge.hidden = !shelfReceded;
        refreshLayout();
        if (hadFocus && hudVisible) (shelfReceded ? shelfHandle : recede).focus({ preventScroll: true });
    }
    const toggleShelf = (): void => {
        setShelfReceded(!shelfReceded);
        $('jc-deck-announcement').textContent = shelfReceded
            ? 'Shelf tucked away. Point at it, or press B, to bring it back.'
            : 'Shelf shown.';
    };
    recede.onclick = toggleShelf;
    shelfHandle.onclick = () => {
        // Hovering already revealed the shelf; a mouse or pen click must not tuck it straight back.
        // Not every browser gives click a pointer type, so use the press that led to it.
        const hovering = !keyboardInput && Boolean(lastPointerType) && lastPointerType !== 'touch';
        if (hovering && shelfPeeking) {
            peekPinned = true;
            return;
        }
        const next = !shelfPeeking;
        setShelfPeek(next);
        peekPinned = next;
    };
    const hovers = (event: PointerEvent): boolean => event.pointerType !== 'touch';
    const onShelfEnter = (event: PointerEvent): void => {
        if (!hovers(event) || !shelfReceded) return;
        pointerOnShelf = true;
        setShelfPeek(true);
    };
    const onShelfLeave = (event: PointerEvent): void => {
        if (!hovers(event)) return;
        pointerOnShelf = false;
        peekPinned = false;
        settleShelfPeek();
    };
    for (const part of shelfZone) {
        part.addEventListener('pointerenter', onShelfEnter);
        part.addEventListener('pointerleave', onShelfLeave);
    }
    deck.addEventListener('focusin', () => {
        if (!shelfReceded) return;
        setShelfPeek(true);
        settleShelfPeek();
    });
    const onShelfFocusOut = (event: FocusEvent): void => {
        if (!shelfPeeking || onShelf(event.relatedTarget)) return;
        peekPinned = false;
        settleShelfPeek();
    };
    deck.addEventListener('focusout', onShelfFocusOut);
    shelfHandle.addEventListener('focusout', onShelfFocusOut);
    const onOutsidePointerDown = (event: PointerEvent): void => {
        keyboardInput = false;
        lastPointerType = event.pointerType || 'mouse';
        if (shelfPeeking && !onShelf(event.target)) setShelfPeek(false);
    };
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    // Scrolling down is the first thing people try to bring a tucked shelf up, and the page has
    // nothing to scroll. So the wheel (or a two-finger scroll) raises it and holds it there;
    // scrolling up, a click elsewhere or Esc tucks it again. Panels that scroll keep the wheel.
    const onShelfWheel = (event: WheelEvent): void => {
        if (!shelfReceded || !hudVisible || event.ctrlKey || Math.abs(event.deltaY) < 4) return;
        if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        if (
            event.target instanceof Element &&
            event.target.closest?.('#settings-overlay, #scene-flow-overlay, #jc-log, [role="dialog"]')
        ) {
            return;
        }
        if (event.deltaY > 0) {
            setShelfPeek(true);
            peekPinned = shelfPeeking;
        } else if (shelfPeeking && !pointerOnShelf) setShelfPeek(false, { moveFocus: false });
    };
    window.addEventListener('wheel', onShelfWheel, { passive: true });
    const unsubscribeFullView = uiState.on('fullView', applyFullView);
    const logButton = button('jc-deck-log', 'Log', 'rail', () => setRailOpen(!railOpen));
    logButton.setAttribute('aria-controls', 'jc-log');
    logButton.setAttribute('aria-expanded', 'false');
    const dismiss = button('enhanced-hud-dismiss', 'Hide TV', 'hide', () => setHudVisible(false));
    dismiss.setAttribute('aria-label', 'Hide TV: hide the Island TV and shelf');
    dismiss.setAttribute('aria-keyshortcuts', 'H');
    dismiss.title = 'Hide the Island TV and shelf [H]';
    function setRailOpen(value: boolean): void {
        railOpen = value;
        $('jc-cabinet').inert = value;
        rail.hidden = !value || !hudVisible;
        logButton.setAttribute('aria-expanded', String(value && hudVisible));
        const stateEl = logButton.querySelector('.jc-control-state');
        if (stateEl) stateEl.textContent = value ? 'CLOSE' : 'OPEN';
        refreshLayout();
    }
    function setHudVisible(value: boolean): void {
        if (value && uiState.getState().fullView) {
            uiState.setFullView(false);
            return;
        }
        const hadFocus = hud.contains(document.activeElement);
        const restoreFocus = value && document.activeElement === restore;
        hudVisible = value;
        if (!value) setShelfPeek(false, { moveFocus: false });
        hud.classList.toggle('is-hidden', !value);
        hud.inert = !value;
        hud.setAttribute('aria-hidden', String(!value));
        document.body.classList.toggle('jc-deck-visible', value);
        showTvTab();
        rail.hidden = !value || !railOpen;
        logButton.setAttribute('aria-expanded', String(value && railOpen));
        const stateEl = logButton.querySelector('.jc-control-state');
        if (stateEl) stateEl.textContent = railOpen ? 'CLOSE' : 'OPEN';
        refreshLayout();
        if (!value && hadFocus) {
            if (tvTab) restore.focus();
            else (document.activeElement as HTMLElement | null)?.blur?.(); // Nothing visible to hold focus on the bare picture.
        }
        if (restoreFocus) focusShelf(logButton);
    }
    restore.onclick = () => {
        setHudVisible(true);
        focusShelf(logButton);
    };
    const logClose = hud.querySelector<HTMLButtonElement>('.jc-log-close');
    if (logClose) {
        logClose.onclick = () => {
            setRailOpen(false);
            focusShelf(logButton);
        };
    }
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
    function fillGags(): void {
        const select = $<HTMLSelectElement>('jc-jump-gag');
        const previous = choices[Number(select.value)];
        choices = gagsFor(
            Number($<HTMLSelectElement>('jc-jump-day').value),
            TIDE_BANDS.find((b) => b.id === $<HTMLSelectElement>('jc-jump-band').value) || TIDE_BANDS[0]!,
        );
        select.replaceChildren(...choices.map((g, i) => new Option(gagName(g), String(i))));
        const selected = picked ? previous : status?.active;
        if (selected) {
            const at = choices.findIndex((g) => keyOf(g) === keyOf(selected));
            if (at >= 0) select.value = String(at);
        }
        updateNavigation();
    }
    function updateNavigation(): void {
        const capable = typeof sequenceTools?.startRun === 'function';
        const day = Number($<HTMLSelectElement>('jc-jump-day').value);
        for (const id of ['jc-play-gag', 'jc-gag-prev', 'jc-gag-next']) {
            $<HTMLButtonElement>(id).disabled = !capable || !choices.length;
        }
        for (const id of ['jc-play-day', 'jc-day-prev', 'jc-day-next']) {
            $<HTMLButtonElement>(id).disabled =
                !capable || typeof sequenceTools?.setStoryDay !== 'function' || !keySceneFor(day);
        }
        $<HTMLButtonElement>('jc-day-prev').disabled ||= day <= 1;
        $<HTMLButtonElement>('jc-day-next').disabled ||= day >= 11;
        // Only a temporary visit or preview has somewhere to go back to.
        $<HTMLButtonElement>('jc-return-live').disabled = !capable || !(status?.band || status?.preview);
        $<HTMLSelectElement>('jc-jump-gag').disabled = !capable || !choices.length;
    }
    function playDay(day: number): void {
        const gag = keySceneFor(day);
        if (!gag) return;
        picked = false;
        $<HTMLSelectElement>('jc-jump-day').value = String(day);
        fillGags();
        invoke(() => {
            // A visit is temporary: the saved story day changes only through Stay here.
            sequenceTools?.startRun?.({
                mode: 'sequence',
                script: gag.script,
                tagId: gag.tagId,
                storyDay: day,
                band: $<HTMLSelectElement>('jc-jump-band').value,
            });
        });
    }
    function playGag(delta = 0): void {
        if (!choices.length) return;
        const select = $<HTMLSelectElement>('jc-jump-gag');
        const at = (Number(select.value) + delta + choices.length) % choices.length;
        select.value = String(at);
        const gag = choices[at];
        if (!gag) return;
        invoke(() =>
            sequenceTools?.startRun?.({
                mode: 'preview',
                script: gag.script,
                tagId: gag.tagId,
                storyDay: gag.keyDay || Number($<HTMLSelectElement>('jc-jump-day').value),
                band: $<HTMLSelectElement>('jc-jump-band').value,
            }),
        );
    }
    $<HTMLSelectElement>('jc-jump-day').onchange = $<HTMLSelectElement>('jc-jump-band').onchange = () => {
        picked = true;
        fillGags();
    };
    $('jc-play-day').onclick = () => playDay(Number($<HTMLSelectElement>('jc-jump-day').value));
    $('jc-day-prev').onclick = () => playDay(Math.max(1, Number($<HTMLSelectElement>('jc-jump-day').value) - 1));
    $('jc-day-next').onclick = () => playDay(Math.min(11, Number($<HTMLSelectElement>('jc-jump-day').value) + 1));
    $<HTMLSelectElement>('jc-jump-gag').onchange = () => {
        picked = true;
    };
    $('jc-play-gag').onclick = () => playGag();
    $('jc-gag-prev').onclick = () => playGag(-1);
    $('jc-gag-next').onclick = () => playGag(1);
    $('jc-return-live').onclick = () => {
        picked = false;
        invoke(() => sequenceTools?.startRun?.({ mode: 'live' }));
    };
    function storyChanged(next: DebugSequenceStatus | null): void {
        status = next;
        const day = next?.storyDay ?? sequenceTools?.getStoryDay?.() ?? 1;
        days.add(day);
        if (next?.active && catalogue.has(keyOf(next.active))) seen.add(keyOf(next.active));
        if (!picked) {
            $<HTMLSelectElement>('jc-jump-day').value = String(day);
            $<HTMLSelectElement>('jc-jump-band').value =
                next?.band || bandForPhase(next?.tidePhase as number | null | undefined)?.id || 'early';
        }
        fillGags();
        renderStatus();
    }
    function renderStatus(): void {
        const p = __DEBUG__.getPresentation();
        const day = status?.storyDay ?? sequenceTools?.getStoryDay?.() ?? 1;
        const band = TIDE_BANDS.find(
            (b) => b.id === (status?.band || bandForPhase(status?.tidePhase as number | null | undefined)?.id),
        );
        const current = Math.min(status?.total || 1, (status?.current ?? -1) + (status?.preview ? 0 : 1));
        const muted = preferences.get('jc-sound') === 'off';
        const signature = JSON.stringify([
            muted,
            p.scene,
            p.name,
            p.playbackRate,
            browserPlayback.paused,
            day,
            band?.id,
            status?.active,
            status?.total,
            current,
            status?.preview,
            seen.size,
            Math.floor(watching),
        ]);
        if (signature === lastSignature) return;
        lastSignature = signature;
        $('enhanced-hud-stage').textContent = `Day ${day}`;
        $('enhanced-hud-name').textContent = band?.label || 'On island time';
        const speedState = speed.querySelector('.jc-control-state');
        if (speedState) speedState.textContent = `${p.playbackRate}×`;
        speed.setAttribute('aria-label', `Playback speed ${p.playbackRate} times; change speed`);
        const soundState = sound.querySelector('.jc-control-state');
        if (soundState) soundState.textContent = muted ? 'OFF' : 'ON';
        sound.setAttribute('aria-pressed', String(!muted));
        $('jc-tv-speed').setAttribute('aria-label', `Playback speed ${p.playbackRate} times; next speed`);
        $('jc-tv-speed').title = `Speed · ${p.playbackRate}×`;
        const speedIndex = PLAYBACK_RATES.indexOf(p.playbackRate);
        if (speedIndex >= 0 && speedIndex !== lastSpeedIndex) {
            if (lastSpeedIndex === null) speedTurns = speedIndex - 1;
            else {
                let step = speedIndex - lastSpeedIndex;
                if (step === -3) step = 1;
                if (step === 3) step = -1;
                speedTurns += step;
            }
            $('jc-tv-speed-paint').style.setProperty('--dial-angle', `${speedTurns * 90}deg`);
            lastSpeedIndex = speedIndex;
        }
        const tvPause = $('jc-tv-pause');
        tvPause.setAttribute('aria-pressed', String(Boolean(browserPlayback.paused)));
        tvPause.setAttribute('aria-label', browserPlayback.paused ? 'Resume screensaver' : 'Pause screensaver');
        tvPause.title = browserPlayback.paused ? 'Resume screensaver' : 'Pause screensaver';
        const pauseCaption = tvPause.querySelector('.jc-tv-caption');
        if (pauseCaption) pauseCaption.textContent = browserPlayback.paused ? 'Resume' : 'Pause';
        tvPause.classList.toggle('is-paused', Boolean(browserPlayback.paused));
        pauseOverlay.hidden = !browserPlayback.paused;
        positionScreenOverlays();
        $('jc-log-day').textContent = `Day ${day} of 11`;
        $('jc-log-weather').textContent =
            `${band?.label || 'Island time'}${status?.lowTide != null ? ' · ' + (status.lowTide ? 'Low tide' : 'High tide') : ''}`;
        for (const mark of hud.querySelectorAll<HTMLElement>('[data-day]')) {
            mark.classList.toggle('is-current', Number(mark.dataset.day) === day);
            mark.classList.toggle('is-visited', days.has(Number(mark.dataset.day)));
        }
        $('jc-gags-seen').textContent = `${seen.size} / ${catalogue.size}`;
        $('jc-days-seen').textContent = `${days.size} / 11`;
        $('jc-live-speed').textContent = `${p.playbackRate}×`;
        const seconds = Math.floor(watching);
        $('jc-watch-time').textContent =
            `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
        $('jc-current-gag').textContent = gagName(status?.active);
        $('jc-visit-label').textContent = status?.preview ? 'Gag preview' : 'Current visit';
        $('jc-visit-count').textContent = status?.total ? `${Math.max(0, current)} / ${status.total}` : '—';
        $<HTMLProgressElement>('jc-visit-progress').max = status?.total || 1;
        $<HTMLProgressElement>('jc-visit-progress').value = Math.max(0, current);
    }
    const togglePause = (): void => {
        browserPlayback.setPaused(!browserPlayback.paused);
        renderStatus();
    };
    $('jc-tv-pause').onclick = togglePause;
    const pauseBtn = pauseOverlay.querySelector('button');
    if (pauseBtn) pauseBtn.onclick = togglePause;
    $('jc-tv-speed').onclick = () => {
        speed.click();
        screenMessage(`Speed · ${browserPlayback.rate}×`);
    };
    $('jc-tv-picture').onclick = () => {
        const name = settings?.cyclePicturePreset?.();
        if (name) {
            pictureTurns++;
            $('jc-tv-picture-paint').style.setProperty('--dial-angle', `${pictureTurns * 45}deg`);
            $('jc-tv-picture').title = `Picture · ${name}`;
            $('jc-tv-picture').setAttribute('aria-label', `Picture preset ${name}; next preset`);
            screenMessage(name);
        }
    };
    const unsubscribeSoundPref = preferences.subscribe('jc-sound', () => renderStatus());
    const unsubscribePause = browserPlayback.subscribe(() => {
        previousTime = null;
        renderStatus();
    });
    const unsubscribe = sequenceTools?.subscribeStatus?.(storyChanged);
    if (!sequenceTools?.subscribeStatus) storyChanged(status);
    function render(time: number): void {
        if (!document.hidden && !browserPlayback.paused) {
            if (previousTime != null) watching += (time - previousTime) / 1000;
            previousTime = time;
            if (time - lastPaint >= 250) {
                renderStatus();
                lastPaint = time;
            }
        } else {
            previousTime = null;
            renderStatus();
        }
        positionScreenOverlays();
        animationFrame = requestAnimationFrame(render);
    }
    const modalOpen = (): Element | null =>
        document.querySelector('#settings-overlay[aria-hidden="false"],#scene-flow-overlay[aria-hidden="false"]');
    const handleKeydown = (event: KeyboardEvent): void => {
        keyboardInput = true;
        if (modalOpen()) return;
        if (event.key === 'Escape' && uiState.getState().fullView) {
            event.preventDefault();
            setFullView(false);
            return;
        }
        if (event.key === 'Escape' && shelfPeeking && (peekPinned || onShelf(document.activeElement))) {
            event.preventDefault();
            setShelfPeek(false, { moveFocus: false });
            shelfHandle.focus({ preventScroll: true });
            return;
        }
        if (event.key === 'Escape' && railOpen) {
            event.preventDefault();
            setRailOpen(false);
            focusShelf(logButton);
            return;
        }
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const targetEl = event.target instanceof Element ? event.target : null;
        if (
            event.key.toLowerCase() === 'h' &&
            !targetEl?.matches?.('input, select, textarea, [contenteditable="true"]')
        ) {
            event.preventDefault();
            setHudVisible(!hudVisible);
            return;
        }
        if (event.key.toLowerCase() === 'f' && !targetEl?.matches?.('input,select,textarea,[contenteditable="true"]')) {
            event.preventDefault();
            fullView();
            return;
        }
        if (
            event.key.toLowerCase() === 'b' &&
            !event.repeat &&
            hudVisible &&
            !targetEl?.matches?.('input, select, textarea, [contenteditable="true"]')
        ) {
            event.preventDefault();
            toggleShelf();
            if (shelfReceded) screenMessage('Shelf tucked away · point at it or press B');
            return;
        }
        if (isTyping(event.target)) return;
        const p = __DEBUG__.getPresentation();
        const index = Math.max(0, PLAYBACK_RATES.indexOf(p.playbackRate));
        if (event.code === 'Space' || event.key === ' ') {
            event.preventDefault();
            togglePause();
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            __DEBUG__.stepScene(event.key === 'ArrowRight' ? 1 : -1);
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            const nextRate = PLAYBACK_RATES[Math.max(0, Math.min(3, index + (event.key === 'ArrowUp' ? 1 : -1)))] ?? 1;
            __DEBUG__.setPlaybackRate(nextRate);
        } else if (event.key.toLowerCase() === 'f') {
            event.preventDefault();
            fullView();
        }
    };
    const resetVisibilityClock = (): void => {
        previousTime = null;
    };
    document.addEventListener('visibilitychange', resetVisibilityClock);
    window.addEventListener('keydown', handleKeydown, true);
    const onResize = (): void => refreshLayout();
    window.addEventListener('resize', onResize);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(refreshLayout) : null;
    observer?.observe($('jc-deck'));
    setShelfReceded(shelfReceded, { persist: false });
    if (uiState.getState().fullView) applyFullView(true);
    else setHudVisible(true);
    renderStatus();
    animationFrame = requestAnimationFrame(render);
    const destroy = (): void => {
        if (animationFrame !== null) cancelAnimationFrame(animationFrame);
        observer?.disconnect();
        if (typeof unsubscribe === 'function') unsubscribe();
        unsubscribePause();
        unsubscribeSoundPref();
        unsubscribeTvTabUi();
        unsubscribeTvTabPref();
        unsubscribeFullView();
        uiState.setFullView(false);
        browserPlayback.reset();
        clearTimeout(osdTimer);
        clearTimeout(peekTimer);
        document.removeEventListener('pointerdown', onOutsidePointerDown, true);
        window.removeEventListener('wheel', onShelfWheel);
        pauseOverlay.remove();
        osd.remove();
        document.removeEventListener('visibilitychange', resetVisibilityClock);
        window.removeEventListener('keydown', handleKeydown, true);
        window.removeEventListener('resize', onResize);
        document.body.classList.remove('jc-deck-visible', 'jc-full-view', 'jc-shelf-receded');
        hud.remove();
        restoreBar.remove();
        style.remove();
        refreshLayout();
    };
    return { hud, setHudVisible, setRailOpen, setShelfReceded, destroy };
}
