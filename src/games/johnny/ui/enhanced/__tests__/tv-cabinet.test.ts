// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../dgds/hosts/browser-process.ts', () => ({
    __DEBUG__: {
        getPresentation: vi.fn(() => ({ scene: 11, name: 'TEST', playbackRate: 1 })),
        stepScene: vi.fn(),
        setPlaybackRate: vi.fn(),
    },
}));

import { browserPlayback } from '../../../../../dgds/hosts/browser-playback.ts';
import { __DEBUG__ } from '../../../../../dgds/hosts/browser-process.ts';
import { createMemoryStorage, createPreferencesStore } from '../../../state/preferences-store.ts';
import { createJohnnyUIState } from '../../../state/ui-events.ts';
import { setupEnhancedUI } from '../../enhanced.ts';
import { createTvCabinet, TV_TAB_SETTING_KEY } from '../tv-cabinet.ts';

describe('tv-cabinet', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        document.body.className = '';
        browserPlayback.reset();
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        vi.mocked(__DEBUG__.getPresentation).mockImplementation(() => ({
            scene: 11,
            name: 'TEST',
            playbackRate: browserPlayback.rate,
            paused: browserPlayback.paused,
        }));
    });

    afterEach(() => {
        browserPlayback.reset();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
        document.body.className = '';
    });

    const mountCabinet = (overrides: Partial<Parameters<typeof createTvCabinet>[0]> = {}) => {
        const hud = document.createElement('section');
        hud.id = 'enhanced-hud';
        document.body.appendChild(hud);
        const preferences = overrides.preferences ?? createPreferencesStore({ storage: createMemoryStorage() });
        const uiState = overrides.uiState ?? createJohnnyUIState();
        const cabinet = createTvCabinet({
            hud,
            preferences,
            uiState,
            ...overrides,
        });
        return { hud, preferences, uiState, cabinet };
    };

    it('initializes speed dial angles for non-1x rates and wraps shortest path 4x <-> 0.5x', () => {
        const { cabinet } = mountCabinet();
        const speedPaint = document.getElementById('jc-tv-speed-paint')!;

        cabinet.render({ playbackRate: 0.5, paused: false });
        expect(speedPaint.style.getPropertyValue('--dial-angle')).toBe('-90deg');

        cabinet.destroy();

        const { cabinet: cab2 } = mountCabinet();
        const speedPaint2 = document.getElementById('jc-tv-speed-paint')!;
        cab2.render({ playbackRate: 4, paused: false });
        expect(speedPaint2.style.getPropertyValue('--dial-angle')).toBe('180deg');

        // 4x (index 3) -> 0.5x (index 0): step === -3 -> +1 turn (+90deg) => 270deg
        cab2.render({ playbackRate: 0.5, paused: false });
        expect(speedPaint2.style.getPropertyValue('--dial-angle')).toBe('270deg');

        // 0.5x (index 0) -> 4x (index 3): step === 3 -> -1 turn (-90deg) => 180deg
        cab2.render({ playbackRate: 4, paused: false });
        expect(speedPaint2.style.getPropertyValue('--dial-angle')).toBe('180deg');

        cab2.destroy();
    });

    it('updates picture dial +45deg on valid preset and ignores empty/missing presets', () => {
        const cyclePicturePreset = vi
            .fn<() => string | undefined>()
            .mockReturnValueOnce('Warm CRT')
            .mockReturnValueOnce('')
            .mockReturnValueOnce(undefined);
        const { cabinet } = mountCabinet({ onCyclePicturePreset: cyclePicturePreset });

        const pictureBtn = document.getElementById('jc-tv-picture')!;
        const picturePaint = document.getElementById('jc-tv-picture-paint')!;
        const osd = document.getElementById('jc-tv-osd')!;

        pictureBtn.click();
        expect(picturePaint.style.getPropertyValue('--dial-angle')).toBe('45deg');
        expect(pictureBtn.title).toBe('Picture · Warm CRT');
        expect(pictureBtn.getAttribute('aria-label')).toBe('Picture preset Warm CRT; next preset');
        expect(osd.textContent).toBe('Warm CRT');
        expect(osd.classList.contains('is-visible')).toBe(true);

        // Empty or undefined return leaves dial and OSD untouched
        osd.classList.remove('is-visible');
        pictureBtn.click();
        pictureBtn.click();
        expect(picturePaint.style.getPropertyValue('--dial-angle')).toBe('45deg');
        expect(osd.classList.contains('is-visible')).toBe(false);

        cabinet.destroy();

        // Missing onCyclePicturePreset callback is safe
        const { cabinet: cab2 } = mountCabinet();
        document.getElementById('jc-tv-picture')!.click();
        expect(document.getElementById('jc-tv-picture-paint')!.style.getPropertyValue('--dial-angle')).toBe('');
        cab2.destroy();
    });

    it('syncs picture dial label on mount and updates it from subscribePicturePreset until destroy', () => {
        const listeners = new Set<(name: string) => void>();
        const unsubscribe = vi.fn((fn: (name: string) => void) => {
            listeners.delete(fn);
        });
        const { cabinet } = mountCabinet({
            getPicturePresetName: () => 'Balanced CRT',
            subscribePicturePreset: (fn) => {
                listeners.add(fn);
                return () => unsubscribe(fn);
            },
        });

        const pictureBtn = document.getElementById('jc-tv-picture')!;
        expect(pictureBtn.title).toBe('Picture · Balanced CRT');
        expect(pictureBtn.getAttribute('aria-label')).toBe('Picture preset Balanced CRT; next preset');

        for (const fn of listeners) fn('Original picture');
        expect(pictureBtn.title).toBe('Picture · Original picture');
        expect(pictureBtn.getAttribute('aria-label')).toBe('Picture preset Original picture; next preset');

        cabinet.destroy();
        expect(unsubscribe).toHaveBeenCalledOnce();
        expect(listeners.size).toBe(0);
    });

    it('cycles speed knob, resets OSD timer on repeated messages, and clears .is-visible after 2200ms', () => {
        vi.useFakeTimers();
        const onCycleSpeed = vi.fn(() => {
            browserPlayback.setRate(2);
        });
        const { cabinet } = mountCabinet({ onCycleSpeed });
        const osd = document.getElementById('jc-tv-osd')!;

        document.getElementById('jc-tv-speed')!.click();
        expect(onCycleSpeed).toHaveBeenCalledOnce();
        expect(osd.textContent).toBe('Speed · 2×');
        expect(osd.classList.contains('is-visible')).toBe(true);

        vi.advanceTimersByTime(1500);
        expect(osd.classList.contains('is-visible')).toBe(true);
        cabinet.screenMessage('Balanced CRT');
        vi.advanceTimersByTime(1500);
        expect(osd.classList.contains('is-visible')).toBe(true);
        vi.advanceTimersByTime(700);
        expect(osd.classList.contains('is-visible')).toBe(false);

        cabinet.destroy();
    });

    it('updates pause button attributes, overlay visibility, overlay positioning, and cabinet inert', () => {
        const canvas = document.createElement('canvas');
        canvas.id = 'mainCanvas';
        vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
            left: 10,
            top: 20,
            width: 320,
            height: 240,
            right: 330,
            bottom: 260,
            x: 10,
            y: 20,
            toJSON: () => ({}),
        });
        document.body.appendChild(canvas);

        const { cabinet } = mountCabinet();
        const pauseBtn = document.getElementById('jc-tv-pause')!;
        const pauseOverlay = document.getElementById('jc-pause-overlay')!;
        const osd = document.getElementById('jc-tv-osd')!;
        const cabinetEl = document.getElementById('jc-cabinet')!;

        pauseBtn.click();
        expect(pauseBtn.getAttribute('aria-pressed')).toBe('true');
        expect(pauseBtn.getAttribute('aria-label')).toBe('Resume screensaver');
        expect(pauseBtn.title).toBe('Resume screensaver');
        expect(pauseBtn.querySelector('.jc-tv-caption')!.textContent).toBe('Resume');
        expect(pauseBtn.classList.contains('is-paused')).toBe(true);
        expect(pauseOverlay.hidden).toBe(false);
        expect(pauseOverlay.style.left).toBe('10px');
        expect(pauseOverlay.style.width).toBe('320px');
        expect(osd.style.top).toBe('20px');

        // Fallback to #root when #mainCanvas is absent
        canvas.remove();
        const root = document.createElement('div');
        root.id = 'root';
        vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({
            left: 5,
            top: 8,
            width: 400,
            height: 300,
            right: 405,
            bottom: 308,
            x: 5,
            y: 8,
            toJSON: () => ({}),
        });
        document.body.appendChild(root);
        cabinet.positionScreenOverlays();
        expect(pauseOverlay.style.left).toBe('5px');
        expect(pauseOverlay.style.height).toBe('300px');

        // Safe no-op when neither #mainCanvas nor #root exists
        root.remove();
        expect(() => cabinet.positionScreenOverlays()).not.toThrow();

        // Resume via overlay button
        (pauseOverlay.querySelector('button') as HTMLButtonElement).click();
        expect(browserPlayback.paused).toBe(false);
        expect(pauseBtn.getAttribute('aria-pressed')).toBe('false');
        expect(pauseBtn.querySelector('.jc-tv-caption')!.textContent).toBe('Pause');
        expect(pauseOverlay.hidden).toBe(true);

        // Cabinet inert toggle
        cabinet.setCabinetInert(true);
        expect(cabinetEl.inert).toBe(true);
        cabinet.setCabinetInert(false);
        expect(cabinetEl.inert).toBe(false);

        cabinet.destroy();
    });

    it('synchronizes TV_TAB_SETTING_KEY across preferences and uiState and handles dismissTvTab', () => {
        const onTvTabChange = vi.fn();
        const { preferences, uiState, cabinet } = mountCabinet({ onTvTabChange });

        expect(cabinet.isTvTabVisible()).toBe(true);
        expect(uiState.getState().tvTab).toBe('shown');

        // External preferences write updates uiState and notifies callback
        preferences.set(TV_TAB_SETTING_KEY, 'hidden');
        expect(uiState.getState().tvTab).toBe('hidden');
        expect(cabinet.isTvTabVisible()).toBe(false);
        expect(onTvTabChange).toHaveBeenCalledWith(false);

        uiState.setTvTab('shown');
        expect(cabinet.isTvTabVisible()).toBe(true);
        expect(onTvTabChange).toHaveBeenLastCalledWith(true);

        const focusBtn = document.createElement('button');
        document.body.appendChild(focusBtn);
        focusBtn.focus();
        cabinet.dismissTvTab();
        expect(preferences.get(TV_TAB_SETTING_KEY)).toBe('hidden');
        expect(uiState.getState().tvTab).toBe('hidden');
        expect(document.activeElement).not.toBe(focusBtn);
        expect(document.getElementById('jc-tv-osd')!.textContent).toContain('Tab removed');

        cabinet.destroy();
    });

    it('handles playback keyboard shortcuts (Space, Arrows) with isTyping and activeDialog guards', () => {
        const uiState = createJohnnyUIState();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const ui = setupEnhancedUI({ uiState, preferences });
        const stepScene = vi.mocked(__DEBUG__.stepScene);
        const setPlaybackRate = vi.mocked(__DEBUG__.setPlaybackRate);
        stepScene.mockClear();
        setPlaybackRate.mockClear();

        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
        expect(browserPlayback.paused).toBe(true);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
        expect(browserPlayback.paused).toBe(false);

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
        expect(stepScene).toHaveBeenLastCalledWith(-1);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        expect(stepScene).toHaveBeenLastCalledWith(1);

        // Rate clamped at [0.5, 4]
        browserPlayback.setRate(0.5);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
        expect(setPlaybackRate).toHaveBeenLastCalledWith(0.5);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
        expect(setPlaybackRate).toHaveBeenLastCalledWith(1);
        browserPlayback.setRate(4);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
        expect(setPlaybackRate).toHaveBeenLastCalledWith(4);

        // isTyping blocks Space and Arrows on input, select, button, and anchor
        stepScene.mockClear();
        setPlaybackRate.mockClear();
        const input = document.createElement('input');
        const select = document.createElement('select');
        const btn = document.createElement('button');
        const anchor = document.createElement('a');
        anchor.href = '#x';
        document.body.append(input, select, btn, anchor);
        for (const el of [input, select, btn, anchor]) {
            el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        }
        expect(browserPlayback.paused).toBe(false);
        expect(stepScene).not.toHaveBeenCalled();
        expect(setPlaybackRate).not.toHaveBeenCalled();

        // Modifiers and activeDialog !== 'none' block shortcuts
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true }));
        uiState.setActiveDialog('settings');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        expect(browserPlayback.paused).toBe(false);
        expect(stepScene).not.toHaveBeenCalled();

        ui.destroy();
    });

    it('clears osdTimer, unsubscribes and resets browserPlayback, and removes DOM on idempotent destroy()', () => {
        vi.useFakeTimers();
        const { preferences, uiState, cabinet } = mountCabinet();

        browserPlayback.setPaused(true);
        browserPlayback.setRate(2);
        cabinet.screenMessage('Pending message');
        const osd = document.getElementById('jc-tv-osd')!;
        expect(osd.classList.contains('is-visible')).toBe(true);

        cabinet.destroy();
        expect(document.getElementById('jc-pause-overlay')).toBeNull();
        expect(document.getElementById('jc-tv-osd')).toBeNull();
        expect(document.getElementById('jc-cabinet')).toBeNull();
        expect(document.getElementById('jc-cabinet-matte')).toBeNull();
        expect(browserPlayback.paused).toBe(false);
        expect(browserPlayback.rate).toBe(1);

        // Timer tick after destroy does not mutate removed OSD
        vi.advanceTimersByTime(3000);
        expect(osd.classList.contains('is-visible')).toBe(true);

        // Unsubscribed from preferences, uiState, and browserPlayback
        preferences.set(TV_TAB_SETTING_KEY, 'hidden');
        uiState.setTvTab('hidden');
        browserPlayback.setPaused(true);
        expect(document.getElementById('jc-pause-overlay')).toBeNull();

        // Post-destroy imperative handle calls are no-ops
        const onTvTabChange = vi.fn();
        const { cabinet: cab2, preferences: pref2, uiState: ui2 } = mountCabinet({ onTvTabChange });
        cab2.destroy();
        onTvTabChange.mockClear();
        pref2.set(TV_TAB_SETTING_KEY, 'shown');
        cab2.dismissTvTab();
        cab2.togglePause();
        cab2.setCabinetInert(true);
        cab2.screenMessage('ignored');
        cab2.render({ playbackRate: 4, paused: true });
        expect(onTvTabChange).not.toHaveBeenCalled();
        expect(pref2.get(TV_TAB_SETTING_KEY)).toBe('shown');
        expect(ui2.getState().tvTab).toBe('shown');

        // Idempotent second destroy
        expect(() => cabinet.destroy()).not.toThrow();
    });

    it('skips layout measurement when overlays are hidden, skips redundant style writes, and positions OSD on reveal', () => {
        const canvas = document.createElement('canvas');
        canvas.id = 'mainCanvas';
        let currentRect = { left: 12, top: 24, width: 320, height: 240, right: 332, bottom: 264, x: 12, y: 24 };
        const rectSpy = vi
            .spyOn(canvas, 'getBoundingClientRect')
            .mockImplementation(() => ({ ...currentRect, toJSON: () => ({}) }));
        document.body.appendChild(canvas);

        const { cabinet } = mountCabinet();
        const pauseOverlay = document.getElementById('jc-pause-overlay')!;
        const osd = document.getElementById('jc-tv-osd')!;

        // Both pauseOverlay and osd are hidden initially: positionScreenOverlays does not measure.
        cabinet.render({ playbackRate: 1, paused: false });
        cabinet.positionScreenOverlays();
        expect(rectSpy).not.toHaveBeenCalled();

        // screenMessage() positions osd immediately on reveal without waiting for rAF.
        cabinet.screenMessage('Balanced CRT');
        expect(rectSpy).toHaveBeenCalledTimes(1);
        expect(osd.style.left).toBe('12px');
        expect(osd.style.top).toBe('24px');

        // Repeated calls with unchanged geometry skip style writes.
        pauseOverlay.style.left = '999px';
        cabinet.positionScreenOverlays();
        expect(rectSpy).toHaveBeenCalledTimes(2);
        expect(pauseOverlay.style.left).toBe('999px');

        // Changed geometry updates styles.
        currentRect = { left: 30, top: 40, width: 640, height: 480, right: 670, bottom: 520, x: 30, y: 40 };
        cabinet.positionScreenOverlays();
        expect(pauseOverlay.style.left).toBe('30px');
        expect(osd.style.width).toBe('640px');

        cabinet.destroy();
    });
});
