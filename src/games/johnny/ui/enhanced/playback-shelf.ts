import { diagnostics } from '../../../../dgds/hosts/browser-diagnostics.ts';
import { __DEBUG__ } from '../../../../dgds/hosts/browser-process.ts';
import type { PreferencesStore } from '../../state/preferences-store.ts';
import type { JohnnyUIState } from '../../state/ui-events.ts';
import { islandTitle, paintedControl, type PaintedControlName } from '../island-art.ts';
import { SOUND_SETTING_KEY } from '../settings.ts';
import { PLAYBACK_RATES } from './tv-cabinet.ts';

/** 'receded' tucks the shelf below the page edge so the cabinet can use its height. */
export const SHELF_SETTING_KEY = 'jc-shelf';
export const PEEK_LINGER_MS = 600;

// Track which playback shelf owns shared `body` deck classes on a Document so a
// superseded shelf still cleans up its classes when no replacement shelf exists,
// while never stripping classes belonging to a newer shelf.
const activeShelfByDocument = new WeakMap<Document, symbol>();

interface PlaybackShelfOptions {
    hud: HTMLElement;
    preferences: PreferencesStore;
    uiState: JohnnyUIState;
    isCurrentMount?: () => boolean;
    isTvTabVisible: () => boolean;
    onDismissTvTab: () => void;
    onToggleLog: () => void;
    onOpenTimeline?: () => void;
    onOpenPicture?: () => void;
    onOpenOptions?: () => void;
    onRefreshLayout?: () => void;
    onSyncLogVisibility?: (hudVisible: boolean, railOpen: boolean) => void;
    getRailOpen?: () => boolean;
    onSpeedChange?: () => void;
    onSoundChange?: () => void;
}

interface PlaybackShelfHandle {
    isHudVisible: () => boolean;
    isShelfReceded: () => boolean;
    isShelfPeeking: () => boolean;
    isPeekPinned: () => boolean;
    isFocusOnShelf: () => boolean;
    markKeyboardInput: () => void;
    setHudVisible: (value: boolean) => void;
    setShelfReceded: (value: boolean, options?: { persist?: boolean }) => void;
    setShelfPeek: (value: boolean, options?: { moveFocus?: boolean }) => void;
    toggleShelf: () => void;
    setFullView: (value: boolean) => void;
    toggleFullView: () => void;
    syncRestoreBar: () => void;
    updateLogButtonState: (expanded: boolean, railOpen: boolean) => void;
    focusLogButton: () => void;
    focusShelfHandle: () => void;
    cycleSpeed: () => void;
    announce: (message: string) => void;
    renderStatus: (state: { day: number; bandLabel: string; playbackRate: number; muted: boolean }) => void;
    destroy: () => void;
}

export function createPlaybackShelf({
    hud,
    preferences,
    uiState,
    isCurrentMount = () => true,
    isTvTabVisible,
    onDismissTvTab,
    onToggleLog,
    onOpenTimeline,
    onOpenPicture,
    onOpenOptions,
    onRefreshLayout,
    onSyncLogVisibility,
    getRailOpen = () => false,
    onSpeedChange,
    onSoundChange,
}: PlaybackShelfOptions): PlaybackShelfHandle {
    const doc = hud.ownerDocument ?? document;
    const win = (doc.defaultView ?? window) as Window & typeof globalThis;
    const isNode = (value: EventTarget | null): value is Node =>
        (typeof win.Node === 'function' && value instanceof win.Node) || value instanceof Node;
    const isElement = (value: EventTarget | null): value is Element =>
        (typeof win.Element === 'function' && value instanceof win.Element) || value instanceof Element;
    const scheduleFrame = (cb: FrameRequestCallback): number =>
        typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame(cb) : requestAnimationFrame(cb);
    const cancelFrame = (id: number): void =>
        typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame(id) : cancelAnimationFrame(id);
    const shelfOwner = Symbol('playback-shelf');
    const isShelfOwner = (): boolean => activeShelfByDocument.get(doc) === shelfOwner;
    activeShelfByDocument.set(doc, shelfOwner);

    const shelfEdge = doc.createElement('div');
    shelfEdge.id = 'jc-shelf-edge';
    shelfEdge.setAttribute('aria-hidden', 'true');
    shelfEdge.hidden = true;

    const shelfHandle = doc.createElement('button');
    shelfHandle.id = 'jc-shelf-handle';
    shelfHandle.type = 'button';
    shelfHandle.setAttribute('aria-controls', 'jc-deck');
    shelfHandle.setAttribute('aria-expanded', 'false');
    shelfHandle.setAttribute('aria-label', 'Show shelf');
    shelfHandle.title = 'Show shelf';
    shelfHandle.hidden = true;
    shelfHandle.innerHTML = '<span>Show shelf</span>';

    const deck = doc.createElement('nav');
    deck.id = 'jc-deck';
    deck.setAttribute('aria-label', 'Playback toolbar');
    deck.innerHTML = `<div id="jc-deck-tabs"><button id="jc-deck-recede" type="button" aria-label="Hide shelf" aria-keyshortcuts="B" title="Hide shelf [B]"><span>Hide shelf · B</span></button></div>
        <div class="jc-deck-brand"><div><strong><img src="${islandTitle}" alt="Johnny Web"></strong><small id="enhanced-hud-status"><span id="enhanced-hud-stage">Day 1</span> · <span id="enhanced-hud-name">On island time</span></small></div></div>
        <div class="jc-deck-tools"></div><span id="jc-deck-announcement" role="status"></span>`;

    const $ = <T extends HTMLElement = HTMLElement>(id: string): T => deck.querySelector<T>(`[id="${id}"]`)!;
    const deckTabs = $('jc-deck-tabs');
    const recede = $<HTMLButtonElement>('jc-deck-recede');
    const tools = deck.querySelector<HTMLElement>('.jc-deck-tools')!;
    const stageEl = $('enhanced-hud-stage');
    const nameEl = $('enhanced-hud-name');
    const announcementEl = $('jc-deck-announcement');

    hud.append(shelfEdge, shelfHandle, deck);

    const restore = doc.createElement('button');
    restore.id = 'jc-deck-restore';
    restore.innerHTML =
        '<span><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4.5 1v3.5H1M7.5 1v3.5H11M11 7.5H7.5V11M1 7.5h3.5V11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>Show TV · H</span>';
    restore.title = 'Show the Island TV and shelf [H]';
    restore.setAttribute('aria-label', 'Show TV: bring back the Island TV and shelf');
    restore.setAttribute('aria-keyshortcuts', 'H');
    restore.hidden = true;

    // The tab can be dismissed for a bare picture; Options brings it back.
    const restoreBar = doc.createElement('div');
    restoreBar.id = 'jc-deck-restore-bar';
    restoreBar.hidden = true;

    const restoreClose = doc.createElement('button');
    restoreClose.id = 'jc-deck-restore-close';
    restoreClose.type = 'button';
    restoreClose.innerHTML = '<span aria-hidden="true">×</span>';
    restoreClose.title = 'Remove this tab (Options brings it back; H still shows the TV)';
    restoreClose.setAttribute('aria-label', 'Remove the Show TV tab');
    restoreBar.append(restore, restoreClose);
    doc.body.append(restoreBar);

    let destroyed = false;
    let hudVisible = true;
    let shelfReceded = preferences.get(SHELF_SETTING_KEY) === 'receded';
    let shelfPeeking = false;
    let peekPinned = false;
    let pointerOnShelf = false;
    let suppressPointerEnterUntilMove = false;
    let peekTimer: ReturnType<typeof setTimeout> | undefined;
    let keyboardInput = false;
    let lastPointerType = '';
    let instantFrame1: number | null = null;
    let instantFrame2: number | null = null;

    // A saved hidden shelf starts hidden: set the mode before the first layout and skip the slide,
    // so Play does not show the shelf, slide it away and catch the pointer on the way.
    if (shelfReceded) {
        if (isShelfOwner()) doc.body.classList.add('jc-shelf-receded');
        hud.classList.add('is-shelf-instant');
        instantFrame1 = scheduleFrame(() => {
            instantFrame1 = null;
            if (destroyed) return;
            instantFrame2 = scheduleFrame(() => {
                instantFrame2 = null;
                if (!destroyed) hud.classList.remove('is-shelf-instant');
            });
        });
    }

    const syncRestoreBar = (): void => {
        if (destroyed) return;
        restoreBar.hidden = restore.hidden = hudVisible || !isTvTabVisible();
    };

    restoreClose.onclick = () => {
        if (destroyed || !isCurrentMount()) return;
        onDismissTvTab();
    };

    const deckButtons: HTMLButtonElement[] = [];
    const button = (
        id: string,
        label: string,
        symbol: PaintedControlName | 'hide',
        action: () => void,
    ): HTMLButtonElement => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.id = id;
        if (symbol !== 'hide') b.classList.add('island-art-control');
        b.innerHTML =
            symbol === 'hide'
                ? '<span><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M1 4.5V1h3.5M7.5 1H11v3.5M11 7.5V11H7.5M4.5 11H1V7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>Hide TV · H</span>'
                : paintedControl(symbol, symbol === 'speed' ? '1×' : symbol === 'sound' ? 'ON' : '');
        b.setAttribute('aria-label', label);
        b.title = label;
        b.onclick = () => {
            if (destroyed || !isCurrentMount()) return;
            action();
        };
        (symbol === 'hide' ? deckTabs : tools).append(b);
        deckButtons.push(b);
        return b;
    };

    const sound = button('jc-deck-sound', 'Sound', 'sound', () => {
        const next = preferences.get(SOUND_SETTING_KEY) === 'off' ? 'on' : 'off';
        preferences.set(SOUND_SETTING_KEY, next);
        diagnostics.record('user-control', { control: 'setting', setting: 'sound', value: next });
        onSoundChange?.();
    });

    const speed = button('jc-deck-speed', '1×', 'speed', () => {
        const p = __DEBUG__.getPresentation();
        const nextRate =
            PLAYBACK_RATES[(Math.max(0, PLAYBACK_RATES.indexOf(p.playbackRate)) + 1) % PLAYBACK_RATES.length] ?? 1;
        __DEBUG__.setPlaybackRate(nextRate);
        onSpeedChange?.();
    });

    button('jc-deck-timeline', 'Timeline', 'book', () => onOpenTimeline?.());
    button('jc-deck-picture', 'Picture', 'picture', () => onOpenPicture?.());
    button('jc-deck-options', 'Options', 'options', () => onOpenOptions?.());
    const toggleFullView = (): void => {
        if (destroyed || !isCurrentMount()) return;
        setFullView(!uiState.getState().fullView);
    };
    button('jc-deck-fullscreen', 'Full view', 'full', toggleFullView);

    const logButton = button('jc-deck-log', 'Log', 'rail', () => onToggleLog());
    logButton.setAttribute('aria-controls', 'jc-log');
    logButton.setAttribute('aria-expanded', 'false');

    const dismiss = button('enhanced-hud-dismiss', 'Hide TV', 'hide', () => setHudVisible(false));
    dismiss.setAttribute('aria-label', 'Hide TV: hide the Island TV and shelf');
    dismiss.setAttribute('aria-keyshortcuts', 'H');
    dismiss.title = 'Hide the Island TV and shelf [H]';

    function applyFullView(value: boolean): void {
        if (isShelfOwner()) doc.body.classList.toggle('jc-full-view', value);
        setHudVisible(!value);
    }

    function setFullView(value: boolean): void {
        if (destroyed) return;
        uiState.setFullView(value);
    }

    // Receding shelf. The mode itself resizes the cabinet; a peek is only an overlay.
    const shelfZone: readonly HTMLElement[] = [deck, shelfHandle, shelfEdge];
    const onShelf = (node: EventTarget | null): boolean =>
        isNode(node) && shelfZone.some((part) => part.contains(node));

    // Where focus goes when a shelf control would otherwise take it: a tucked control would
    // pull the shelf back out, so a hidden shelf hands focus to its handle instead.
    const focusShelf = (control: HTMLElement): void =>
        (shelfReceded ? shelfHandle : control).focus({ preventScroll: true });
    const keyboardFocusOnShelf = (): boolean => keyboardInput && onShelf(doc.activeElement);

    function setShelfPeek(value: boolean, { moveFocus = true }: { moveFocus?: boolean } = {}): void {
        if (destroyed) return;
        clearTimeout(peekTimer);
        const next = Boolean(value && shelfReceded && hudVisible);
        if (!next) peekPinned = false;
        if (next === shelfPeeking) return;
        shelfPeeking = next;
        if (next) {
            suppressPointerEnterUntilMove = false;
        } else {
            pointerOnShelf = false;
            // Collapsing slides the shelf under any stationary pointer; ignore hit-test pointerenter until it moves.
            suppressPointerEnterUntilMove = true;
        }
        hud.classList.toggle('is-shelf-peeking', next);
        shelfHandle.setAttribute('aria-expanded', String(next));
        // A tucked control must not keep focus where it cannot be seen.
        if (!next && moveFocus && shelfReceded && deck.contains(doc.activeElement)) {
            shelfHandle.focus({ preventScroll: true });
        }
    }

    const settleShelfPeek = (): void => {
        clearTimeout(peekTimer);
        if (!shelfPeeking) return;
        peekTimer = setTimeout(() => {
            if (!destroyed && !peekPinned && !pointerOnShelf && !keyboardFocusOnShelf()) setShelfPeek(false);
        }, PEEK_LINGER_MS);
    };

    function setShelfReceded(value: boolean, { persist = true }: { persist?: boolean } = {}): void {
        if (destroyed) return;
        const wasReceded = shelfReceded;
        const hadFocus = onShelf(doc.activeElement);
        shelfReceded = Boolean(value);
        if (persist) preferences.set(SHELF_SETTING_KEY, shelfReceded ? 'receded' : 'shown');
        setShelfPeek(false, { moveFocus: false });
        pointerOnShelf = false;
        if (shelfReceded && !wasReceded) {
            suppressPointerEnterUntilMove = true;
        } else if (!shelfReceded) {
            suppressPointerEnterUntilMove = false;
        }
        if (isShelfOwner()) doc.body.classList.toggle('jc-shelf-receded', shelfReceded);
        // While tucked, the tab is only on screen with a raised shelf, where it offers to keep it there.
        if (recede.firstElementChild) {
            recede.firstElementChild.textContent = shelfReceded ? 'Keep shelf · B' : 'Hide shelf · B';
        }
        recede.setAttribute('aria-label', shelfReceded ? 'Keep shelf showing' : 'Hide shelf');
        recede.title = shelfReceded ? 'Keep the shelf showing [B]' : 'Hide shelf [B]';
        shelfHandle.hidden = shelfEdge.hidden = !shelfReceded;
        onRefreshLayout?.();
        if (hadFocus && hudVisible) (shelfReceded ? shelfHandle : recede).focus({ preventScroll: true });
    }

    const toggleShelf = (): void => {
        if (destroyed || !isCurrentMount()) return;
        setShelfReceded(!shelfReceded);
        announcementEl.textContent = shelfReceded
            ? 'Shelf tucked away. Point at it, or press B, to bring it back.'
            : 'Shelf shown.';
    };

    recede.onclick = toggleShelf;

    shelfHandle.onclick = () => {
        if (destroyed || !isCurrentMount()) return;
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
        if (destroyed || !isCurrentMount()) return;
        if (!hovers(event) || !shelfReceded || !hudVisible || suppressPointerEnterUntilMove) return;
        pointerOnShelf = true;
        setShelfPeek(true);
    };
    const onShelfLeave = (event: PointerEvent): void => {
        if (destroyed || !isCurrentMount()) return;
        if (!hovers(event)) return;
        pointerOnShelf = false;
        peekPinned = false;
        settleShelfPeek();
    };
    for (const part of shelfZone) {
        part.addEventListener('pointerenter', onShelfEnter);
        part.addEventListener('pointerleave', onShelfLeave);
    }

    const onDeckFocusIn = (): void => {
        if (destroyed || !isCurrentMount()) return;
        if (!shelfReceded) return;
        setShelfPeek(true);
        settleShelfPeek();
    };
    deck.addEventListener('focusin', onDeckFocusIn);

    const onShelfFocusOut = (event: FocusEvent): void => {
        if (destroyed || !isCurrentMount()) return;
        if (!shelfPeeking || onShelf(event.relatedTarget)) return;
        peekPinned = false;
        settleShelfPeek();
    };
    deck.addEventListener('focusout', onShelfFocusOut);
    shelfHandle.addEventListener('focusout', onShelfFocusOut);

    const onPointerMove = (event: PointerEvent): void => {
        if (destroyed || !isCurrentMount()) return;
        if (!hovers(event) || !suppressPointerEnterUntilMove) return;
        suppressPointerEnterUntilMove = false;
        // A one-step pointer move onto the shelf fires pointerenter before pointermove; recover peek if now on shelf.
        if (shelfReceded && hudVisible && !shelfPeeking && onShelf(event.target)) {
            pointerOnShelf = true;
            setShelfPeek(true);
        }
    };
    doc.addEventListener('pointermove', onPointerMove, true);

    const onOutsidePointerDown = (event: PointerEvent): void => {
        if (destroyed || !isCurrentMount()) return;
        keyboardInput = false;
        lastPointerType = event.pointerType || 'mouse';
        if (hovers(event)) suppressPointerEnterUntilMove = false;
        if (shelfPeeking && !onShelf(event.target)) setShelfPeek(false);
    };
    doc.addEventListener('pointerdown', onOutsidePointerDown, true);

    // Scrolling down is the first thing people try to bring a tucked shelf up, and the page has
    // nothing to scroll. So the wheel (or a two-finger scroll) raises it and holds it there;
    // scrolling up, a click elsewhere or Esc tucks it again. Panels that scroll keep the wheel.
    const onShelfWheel = (event: WheelEvent): void => {
        if (destroyed || !isCurrentMount()) return;
        if (uiState.getState().activeDialog !== 'none') return;
        if (!shelfReceded || !hudVisible || event.ctrlKey || Math.abs(event.deltaY) < 4) return;
        if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        if (isElement(event.target) && event.target.closest?.('#jc-log, [role="dialog"]')) {
            return;
        }
        if (event.deltaY > 0) {
            setShelfPeek(true);
            peekPinned = shelfPeeking;
        } else if (shelfPeeking && !pointerOnShelf) setShelfPeek(false, { moveFocus: false });
    };
    win.addEventListener('wheel', onShelfWheel, { passive: true });

    const unsubscribeFullView = uiState.on('fullView', applyFullView);

    const updateLogButtonState = (expanded: boolean, railOpen: boolean): void => {
        if (destroyed) return;
        logButton.setAttribute('aria-expanded', String(expanded));
        const stateEl = logButton.querySelector('.jc-control-state');
        if (stateEl) stateEl.textContent = railOpen ? 'CLOSE' : 'OPEN';
    };

    function setHudVisible(value: boolean): void {
        if (destroyed) return;
        if (value && uiState.getState().fullView) {
            uiState.setFullView(false);
            return;
        }
        const hadFocus = hud.contains(doc.activeElement);
        const restoreFocus = value && doc.activeElement === restore;
        hudVisible = value;
        if (!value) setShelfPeek(false, { moveFocus: false });
        hud.classList.toggle('is-hidden', !value);
        hud.inert = !value;
        hud.setAttribute('aria-hidden', String(!value));
        if (isShelfOwner()) doc.body.classList.toggle('jc-deck-visible', value);
        syncRestoreBar();
        const railOpen = getRailOpen();
        onSyncLogVisibility?.(value, railOpen);
        updateLogButtonState(value && railOpen, railOpen);
        onRefreshLayout?.();
        if (!value && hadFocus) {
            if (isTvTabVisible()) restore.focus();
            else (doc.activeElement as HTMLElement | null)?.blur?.(); // Nothing visible to hold focus on the bare picture.
        }
        if (restoreFocus) focusShelf(logButton);
    }

    restore.onclick = () => {
        if (destroyed || !isCurrentMount()) return;
        setHudVisible(true);
        focusShelf(logButton);
    };

    const ResizeObserverCtor =
        typeof win.ResizeObserver === 'function'
            ? win.ResizeObserver
            : typeof ResizeObserver === 'function'
              ? ResizeObserver
              : null;
    const observer = ResizeObserverCtor ? new ResizeObserverCtor(() => onRefreshLayout?.()) : null;
    observer?.observe(deck);

    setShelfReceded(shelfReceded, { persist: false });
    applyFullView(uiState.getState().fullView);

    const renderStatus = ({
        day,
        bandLabel,
        playbackRate,
        muted,
    }: {
        day: number;
        bandLabel: string;
        playbackRate: number;
        muted: boolean;
    }): void => {
        if (destroyed) return;
        stageEl.textContent = `Day ${day}`;
        nameEl.textContent = bandLabel || 'On island time';
        const speedState = speed.querySelector('.jc-control-state');
        if (speedState) speedState.textContent = `${playbackRate}×`;
        speed.setAttribute('aria-label', `Playback speed ${playbackRate} times; change speed`);
        const soundState = sound.querySelector('.jc-control-state');
        if (soundState) soundState.textContent = muted ? 'OFF' : 'ON';
        sound.setAttribute('aria-pressed', String(!muted));
    };

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        if (instantFrame1 !== null) {
            cancelFrame(instantFrame1);
            instantFrame1 = null;
        }
        if (instantFrame2 !== null) {
            cancelFrame(instantFrame2);
            instantFrame2 = null;
        }
        observer?.disconnect();
        unsubscribeFullView();
        if (isShelfOwner()) {
            uiState.setFullView(false);
        }
        clearTimeout(peekTimer);
        doc.removeEventListener('pointermove', onPointerMove, true);
        doc.removeEventListener('pointerdown', onOutsidePointerDown, true);
        win.removeEventListener('wheel', onShelfWheel);
        for (const part of shelfZone) {
            part.removeEventListener('pointerenter', onShelfEnter);
            part.removeEventListener('pointerleave', onShelfLeave);
        }
        deck.removeEventListener('focusin', onDeckFocusIn);
        deck.removeEventListener('focusout', onShelfFocusOut);
        shelfHandle.removeEventListener('focusout', onShelfFocusOut);
        recede.onclick = null;
        shelfHandle.onclick = null;
        restore.onclick = null;
        restoreClose.onclick = null;
        for (const b of deckButtons) b.onclick = null;
        if (isShelfOwner()) {
            activeShelfByDocument.delete(doc);
            doc.body.classList.remove('jc-deck-visible', 'jc-full-view', 'jc-shelf-receded');
        }
        restoreBar.remove();
        deck.remove();
        shelfHandle.remove();
        shelfEdge.remove();
    };

    return {
        isHudVisible: () => hudVisible,
        isShelfReceded: () => shelfReceded,
        isShelfPeeking: () => shelfPeeking,
        isPeekPinned: () => peekPinned,
        isFocusOnShelf: () => onShelf(doc.activeElement),
        markKeyboardInput: () => {
            if (destroyed) return;
            keyboardInput = true;
        },
        setHudVisible,
        setShelfReceded,
        setShelfPeek,
        toggleShelf,
        setFullView,
        toggleFullView,
        syncRestoreBar,
        updateLogButtonState,
        focusLogButton: () => {
            if (!destroyed) focusShelf(logButton);
        },
        focusShelfHandle: () => {
            if (!destroyed) shelfHandle.focus({ preventScroll: true });
        },
        cycleSpeed: () => {
            if (!destroyed) speed.click();
        },
        announce: (message: string) => {
            if (destroyed) return;
            announcementEl.textContent = message;
        },
        renderStatus,
        destroy,
    };
}
