// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../dgds/hosts/browser-process.ts', () => ({
    __DEBUG__: {
        getPresentation: vi.fn(() => ({ scene: 11, name: 'TEST', playbackRate: 1 })),
        stepScene: vi.fn(),
        setPlaybackRate: vi.fn(),
    },
}));

import { createMemoryStorage, createPreferencesStore } from '../../../state/preferences-store.ts';
import { diagnostics } from '../../../../../dgds/hosts/browser-diagnostics.ts';
import { createJohnnyUIState } from '../../../state/ui-events.ts';
import { createPlaybackShelf, PEEK_LINGER_MS, SHELF_SETTING_KEY } from '../playback-shelf.ts';

describe('playback-shelf', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        document.body.className = '';
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
        document.body.className = '';
    });

    const mountShelf = (overrides: Partial<Parameters<typeof createPlaybackShelf>[0]> = {}) => {
        const hud = document.createElement('section');
        hud.id = 'enhanced-hud';
        document.body.appendChild(hud);
        const preferences = overrides.preferences ?? createPreferencesStore({ storage: createMemoryStorage() });
        const uiState = overrides.uiState ?? createJohnnyUIState();
        const shelf = createPlaybackShelf({
            hud,
            preferences,
            uiState,
            isTvTabVisible: () => uiState.getState().tvTab !== 'hidden',
            onDismissTvTab: () => uiState.setTvTab('hidden'),
            onToggleLog: vi.fn(),
            ...overrides,
        });
        return { hud, preferences, uiState, shelf };
    };

    const pointer = (type: string, target: EventTarget, pointerType = 'mouse') => {
        const event = new Event(type, { bubbles: type === 'pointerdown' }) as Event & { pointerType: string };
        event.pointerType = pointerType;
        target.dispatchEvent(event);
    };

    it('persists receded state only when persist !== false and cancels startup double-rAF on destroy', () => {
        const frames: Array<{ id: number; cb: FrameRequestCallback }> = [];
        let nextId = 10;
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn((cb: FrameRequestCallback) => {
                const id = nextId++;
                frames.push({ id, cb });
                return id;
            }),
        );

        const storage = createMemoryStorage({ [SHELF_SETTING_KEY]: 'receded' });
        const preferences = createPreferencesStore({ storage });
        const { hud, shelf } = mountShelf({ preferences });

        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);
        expect(hud.classList.contains('is-shelf-instant')).toBe(true);
        expect(frames).toHaveLength(1);

        // Destroy before rAF completes cancels the pending frame and does not throw
        shelf.destroy();
        expect(cancelAnimationFrame).toHaveBeenCalledWith(10);
        frames.shift()!.cb(0);
        expect(hud.classList.contains('is-shelf-instant')).toBe(true);

        // setShelfReceded with persist: false does not write preferences
        const { preferences: pref2, shelf: shelf2 } = mountShelf();
        shelf2.setShelfReceded(true, { persist: false });
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);
        expect(pref2.get(SHELF_SETTING_KEY)).toBe('shown');

        shelf2.setShelfReceded(true, { persist: true });
        expect(pref2.get(SHELF_SETTING_KEY)).toBe('receded');
        shelf2.destroy();
    });

    it('ignores touch pointerenter/pointerleave, lingers PEEK_LINGER_MS, and handles wheel guards', () => {
        vi.useFakeTimers();
        const storage = createMemoryStorage({ [SHELF_SETTING_KEY]: 'receded' });
        const preferences = createPreferencesStore({ storage });
        const { hud, uiState, shelf } = mountShelf({ preferences });

        const peeking = () => hud.classList.contains('is-shelf-peeking');
        const wheel = (deltaY: number, target: EventTarget = document.body, init: WheelEventInit = {}) =>
            target.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, ...init }));

        // Touch hover is ignored
        pointer('pointerenter', document.getElementById('jc-shelf-edge')!, 'touch');
        expect(peeking()).toBe(false);

        // Mouse hover peeks and lingers for PEEK_LINGER_MS
        pointer('pointerenter', document.getElementById('jc-deck')!, 'mouse');
        expect(peeking()).toBe(true);
        pointer('pointerleave', document.getElementById('jc-deck')!, 'mouse');
        vi.advanceTimersByTime(PEEK_LINGER_MS - 1);
        expect(peeking()).toBe(true);
        vi.advanceTimersByTime(1);
        expect(peeking()).toBe(false);

        // Horizontal-dominant wheel ignored
        wheel(10, document.body, { deltaX: 25 });
        expect(peeking()).toBe(false);

        // Wheel blocked when uiState.activeDialog !== 'none' (even outside [role="dialog"])
        uiState.setActiveDialog('settings');
        wheel(60, document.body);
        expect(peeking()).toBe(false);
        uiState.setActiveDialog('none');

        // Wheel blocked inside #jc-log
        const fakeLog = document.createElement('div');
        fakeLog.id = 'jc-log';
        document.body.appendChild(fakeLog);
        wheel(60, fakeLog);
        expect(peeking()).toBe(false);
        fakeLog.remove();

        // Wheel raises shelf; deltaY < 0 ignored while pointerOnShelf is true
        wheel(60);
        expect(peeking()).toBe(true);
        pointer('pointerenter', document.getElementById('jc-deck')!, 'mouse');
        wheel(-60);
        expect(peeking()).toBe(true);
        pointer('pointerleave', document.getElementById('jc-deck')!, 'mouse');
        vi.advanceTimersByTime(PEEK_LINGER_MS);
        expect(peeking()).toBe(false);

        shelf.destroy();
    });

    it('restores focus to #jc-shelf-handle when receded or #jc-deck-log when shown, and handles restore bar', () => {
        const storage = createMemoryStorage({ [SHELF_SETTING_KEY]: 'receded' });
        const preferences = createPreferencesStore({ storage });
        const uiState = createJohnnyUIState();
        const onDismissTvTab = vi.fn(() => {
            uiState.setTvTab('hidden');
            shelf.syncRestoreBar();
        });
        const { shelf } = mountShelf({ preferences, uiState, onDismissTvTab });

        const restore = document.getElementById('jc-deck-restore')!;
        const restoreBar = document.getElementById('jc-deck-restore-bar')!;
        const restoreClose = document.getElementById('jc-deck-restore-close')!;
        const handle = document.getElementById('jc-shelf-handle')!;

        document.getElementById('enhanced-hud-dismiss')!.focus();
        document.getElementById('enhanced-hud-dismiss')!.click();
        expect(restoreBar.hidden).toBe(false);
        expect(document.activeElement).toBe(restore);

        // Restoring from restore button while receded focuses handle
        restore.click();
        expect(document.activeElement).toBe(handle);

        // Dismiss TV tab button invokes callback and hides restoreBar
        shelf.setHudVisible(false);
        expect(restoreBar.hidden).toBe(false);
        restoreClose.click();
        expect(onDismissTvTab).toHaveBeenCalledOnce();
        expect(restoreBar.hidden).toBe(true);

        // When shown (not receded), restoring focuses #jc-deck-log
        uiState.setTvTab('shown');
        shelf.syncRestoreBar();
        shelf.setShelfReceded(false);
        shelf.setHudVisible(false);
        restore.focus();
        restore.click();
        expect(document.activeElement).toBe(document.getElementById('jc-deck-log'));

        shelf.destroy();
    });

    it('cleans up ResizeObserver, fullView subscription before reset, timers, listeners, and body classes on destroy', () => {
        vi.useFakeTimers();
        const disconnect = vi.fn();
        class MockResizeObserver {
            observe = vi.fn();
            unobserve = vi.fn();
            disconnect = disconnect;
        }
        vi.stubGlobal('ResizeObserver', MockResizeObserver);

        const storage = createMemoryStorage({ [SHELF_SETTING_KEY]: 'receded' });
        const preferences = createPreferencesStore({ storage });
        const uiState = createJohnnyUIState({ fullView: true });
        const onRefreshLayout = vi.fn();
        const { shelf } = mountShelf({ preferences, uiState, onRefreshLayout });

        expect(document.body.classList.contains('jc-full-view')).toBe(true);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);

        onRefreshLayout.mockClear();
        shelf.destroy();

        expect(disconnect).toHaveBeenCalledOnce();
        expect(uiState.getState().fullView).toBe(false);
        // Unsubscribed before uiState.setFullView(false), so applyFullView(false) did NOT re-trigger refreshLayout
        expect(onRefreshLayout).not.toHaveBeenCalled();
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
        expect(document.getElementById('jc-deck-restore-bar')).toBeNull();
        expect(document.getElementById('jc-deck')).toBeNull();
        expect(document.getElementById('jc-shelf-handle')).toBeNull();
        expect(document.getElementById('jc-shelf-edge')).toBeNull();

        // Subsequent events/timers do nothing
        window.dispatchEvent(new WheelEvent('wheel', { deltaY: 60 }));
        document.dispatchEvent(new Event('pointermove'));
        document.dispatchEvent(new Event('pointerdown'));
        vi.advanceTimersByTime(2000);
        expect(onRefreshLayout).not.toHaveBeenCalled();

        // Post-destroy imperative handle calls are no-ops
        shelf.setHudVisible(true);
        shelf.setShelfReceded(true);
        shelf.setShelfPeek(true);
        shelf.toggleShelf();
        shelf.setFullView(true);
        shelf.toggleFullView();
        shelf.syncRestoreBar();
        shelf.updateLogButtonState(true, true);
        shelf.focusLogButton();
        shelf.focusShelfHandle();
        shelf.cycleSpeed();
        shelf.announce('after destroy');
        shelf.renderStatus({ day: 5, bandLabel: 'Night', playbackRate: 4, muted: true });
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(onRefreshLayout).not.toHaveBeenCalled();

        expect(() => shelf.destroy()).not.toThrow();
    });

    it('suppresses stationary-pointer pointerenter after collapse/recede until a genuine pointermove, and removes pointermove listener on destroy', () => {
        vi.useFakeTimers();
        const removeDocSpy = vi.spyOn(document, 'removeEventListener');
        const { hud, shelf } = mountShelf();
        const deck = document.getElementById('jc-deck')!;
        const handle = document.getElementById('jc-shelf-handle')!;
        const peeking = () => hud.classList.contains('is-shelf-peeking');

        // Transitioning shown -> receded suppresses transition hit-test pointerenter without pointermove
        shelf.setShelfReceded(true);
        pointer('pointerenter', deck, 'mouse');
        expect(peeking()).toBe(false);

        // Touch pointermove does not clear suppression
        pointer('pointermove', document, 'touch');
        pointer('pointerenter', deck, 'mouse');
        expect(peeking()).toBe(false);

        // Genuine mouse pointermove followed by pointerenter re-opens the shelf
        pointer('pointermove', document, 'mouse');
        pointer('pointerenter', deck, 'mouse');
        expect(peeking()).toBe(true);

        // Explicit collapse resets pointerOnShelf and suppresses immediate pointerenter until pointermove
        shelf.setShelfPeek(false, { moveFocus: false });
        expect(peeking()).toBe(false);
        pointer('pointerenter', deck, 'mouse');
        expect(peeking()).toBe(false);
        pointer('pointerleave', deck, 'mouse');
        expect(peeking()).toBe(false);

        // Wheel-raised shelf still lets upward wheel close because suppressed pointerenter did not set pointerOnShelf
        window.dispatchEvent(new WheelEvent('wheel', { deltaY: 60 }));
        expect(peeking()).toBe(true);
        window.dispatchEvent(new WheelEvent('wheel', { deltaY: -60 }));
        expect(peeking()).toBe(false);

        // One-step pointermove directly onto a shelf zone element clears suppression and opens peek
        pointer('pointerenter', handle, 'mouse');
        expect(peeking()).toBe(false);
        pointer('pointermove', handle, 'mouse');
        expect(peeking()).toBe(true);

        shelf.destroy();
        expect(removeDocSpy).toHaveBeenCalledWith('pointermove', expect.any(Function), true);
    });

    it('records a sound user-control diagnostic when clicking #jc-deck-sound', () => {
        const recordSpy = vi.spyOn(diagnostics, 'record');
        const { preferences, shelf } = mountShelf();
        const soundButton = document.getElementById('jc-deck-sound') as HTMLButtonElement;

        soundButton.click();
        expect(preferences.get('jc-sound')).toBe('off');
        expect(recordSpy).toHaveBeenCalledWith('user-control', {
            control: 'setting',
            setting: 'sound',
            value: 'off',
        });

        soundButton.click();
        expect(preferences.get('jc-sound')).toBe('on');
        expect(recordSpy).toHaveBeenLastCalledWith('user-control', {
            control: 'setting',
            setting: 'sound',
            value: 'on',
        });

        shelf.destroy();
    });

    it('clears shared body classes when superseded with no replacement shelf, while preserving classes owned by a newer shelf', () => {
        const storage = createMemoryStorage({ [SHELF_SETTING_KEY]: 'receded' });
        const uiState1 = createJohnnyUIState({ fullView: true });
        const { shelf: first } = mountShelf({
            preferences: createPreferencesStore({ storage }),
            uiState: uiState1,
            isCurrentMount: () => false,
        });

        expect(document.body.classList.contains('jc-full-view')).toBe(true);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);

        // No replacement shelf exists yet -> destroying `first` still clears document deck classes even though `isCurrentMount()` is false.
        first.destroy();
        expect(uiState1.getState().fullView).toBe(false);
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);

        // When a replacement shelf is already mounted on the same document, destroying the older shelf preserves the newer one's classes.
        const uiStateA = createJohnnyUIState();
        const { shelf: stale } = mountShelf({
            preferences: createPreferencesStore({ storage }),
            uiState: uiStateA,
            isCurrentMount: () => false,
        });
        const uiStateB = createJohnnyUIState();
        const { shelf: active } = mountShelf({
            preferences: createPreferencesStore({ storage }),
            uiState: uiStateB,
            isCurrentMount: () => true,
        });

        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);
        expect(document.body.classList.contains('jc-deck-visible')).toBe(true);

        stale.destroy();
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);
        expect(document.body.classList.contains('jc-deck-visible')).toBe(true);

        active.destroy();
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);
    });

    it('clears jc-full-view immediately when a replacement shelf mounts with fullView=false and works across iframe realms', () => {
        const { shelf: fullViewShelf } = mountShelf({
            uiState: createJohnnyUIState({ fullView: true }),
            isCurrentMount: () => false,
        });
        expect(document.body.classList.contains('jc-full-view')).toBe(true);
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);

        const { shelf: normalShelf } = mountShelf({
            uiState: createJohnnyUIState({ fullView: false }),
            isCurrentMount: () => true,
        });
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(document.body.classList.contains('jc-deck-visible')).toBe(true);

        fullViewShelf.destroy();
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(document.body.classList.contains('jc-deck-visible')).toBe(true);
        normalShelf.destroy();

        // Cross-realm iframe document: focus and scrollable-log wheel guards must use the owning window's Node/Element ctors.
        const iframe = document.createElement('iframe');
        document.body.appendChild(iframe);
        const frameDoc = iframe.contentDocument!;
        const frameWin = iframe.contentWindow! as Window & typeof globalThis;
        const frameHud = frameDoc.createElement('section');
        frameHud.id = 'enhanced-hud';
        frameDoc.body.appendChild(frameHud);
        const frameLog = frameDoc.createElement('div');
        frameLog.id = 'jc-log';
        frameDoc.body.appendChild(frameLog);

        const frameUiState = createJohnnyUIState();
        const frameShelf = createPlaybackShelf({
            hud: frameHud,
            preferences: createPreferencesStore({ storage: createMemoryStorage({ [SHELF_SETTING_KEY]: 'receded' }) }),
            uiState: frameUiState,
            isTvTabVisible: () => frameUiState.getState().tvTab !== 'hidden',
            onDismissTvTab: () => frameUiState.setTvTab('hidden'),
            onToggleLog: vi.fn(),
        });

        const frameSound = frameDoc.getElementById('jc-deck-sound') as HTMLButtonElement;
        frameSound.focus();
        expect(frameShelf.isFocusOnShelf()).toBe(true);

        // Focusing inside the receded shelf peeks it; collapse and blur before verifying wheel guards.
        frameSound.blur();
        frameShelf.setShelfPeek(false, { moveFocus: false });
        expect(frameHud.classList.contains('is-shelf-peeking')).toBe(false);

        // Wheel inside `#jc-log` in the iframe realm must be recognized by `isElement` and suppressed.
        frameLog.dispatchEvent(new frameWin.WheelEvent('wheel', { deltaY: 60, bubbles: true }));
        expect(frameHud.classList.contains('is-shelf-peeking')).toBe(false);

        // Wheel on iframe body outside `#jc-log` raises the peek as expected.
        frameDoc.body.dispatchEvent(new frameWin.WheelEvent('wheel', { deltaY: 60, bubbles: true }));
        expect(frameHud.classList.contains('is-shelf-peeking')).toBe(true);

        frameShelf.destroy();
        iframe.remove();
    });
});
