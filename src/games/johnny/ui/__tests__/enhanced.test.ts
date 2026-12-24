// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../dgds/hosts/browser-process.ts', () => ({
    __DEBUG__: {
        getPresentation: vi.fn(() => ({ scene: 11, name: 'GULL 2 BATHING', playbackRate: 1 })),
        stepScene: vi.fn(),
        setPlaybackRate: vi.fn(),
    },
}));

import { createJohnnyUIState, type JohnnyUIState } from '../../state/ui-events.ts';
import {
    createPreferencesStore,
    getSharedPreferencesStore,
    resetSharedPreferencesStore,
} from '../../state/preferences-store.ts';
import { setupEnhancedUI, SHELF_SETTING_KEY, TV_TAB_SETTING_KEY } from '../enhanced.ts';
import { setupSettingsUI } from '../settings.ts';
import { browserPlayback } from '../../../../dgds/hosts/browser-playback.ts';
import { __DEBUG__ } from '../../../../dgds/hosts/browser-process.ts';

const setupTestEnhancedUI = (options: Partial<Parameters<typeof setupEnhancedUI>[0]> = {}) =>
    setupEnhancedUI({
        ...options,
        preferences: options.preferences ?? getSharedPreferencesStore(),
        uiState: options.uiState ?? createJohnnyUIState(),
    });

beforeEach(() => {
    document.body.className = '';
    localStorage.clear();
    resetSharedPreferencesStore();
});

afterEach(() => {
    browserPlayback.reset();
    document.body.className = '';
    localStorage.clear();
    resetSharedPreferencesStore();
});

describe('enhanced playback HUD', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
    });

    it('can be dismissed and restored with H', () => {
        const enhanced = setupTestEnhancedUI();
        const hud = document.getElementById('enhanced-hud')!;

        document.getElementById('enhanced-hud-dismiss')!.click();
        expect(hud.classList.contains('is-hidden')).toBe(true);
        expect(hud.getAttribute('aria-hidden')).toBe('true');

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
        expect(hud.classList.contains('is-hidden')).toBe(false);
        expect(hud.getAttribute('aria-hidden')).toBe('false');

        enhanced.destroy();
        expect(document.getElementById('enhanced-hud')).toBeNull();
        expect(cancelAnimationFrame).toHaveBeenCalled();
    });
});

describe('playback toolbar and captain’s log', () => {
    beforeEach(() => {
        document.body.replaceChildren();
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
    });
    const change = (id: string, value: string | number) => {
        const control = document.getElementById(id) as HTMLSelectElement;
        control.value = String(value);
        control.dispatchEvent(new Event('change'));
        return control;
    };
    const click = (id: string) => document.getElementById(id)!.click();
    const controller = () => {
        let notify!: (value: unknown) => void;
        const unsubscribe = vi.fn();
        const tools = {
            getStoryDay: () => 1,
            setStoryDay: vi.fn(),
            startRun: vi.fn(),
            subscribeStatus: (fn: (value: unknown) => void) => {
                notify = fn;
                fn(null);
                return unsubscribe;
            },
        };
        return { tools, notify: (value: unknown) => notify(value), unsubscribe };
    };
    it('toggles the nonmodal log and hides/restores the whole deck without leaving hidden controls focusable', () => {
        const settings = { refreshLayout: vi.fn() },
            ui = setupTestEnhancedUI({ settings: settings as never });
        click('jc-deck-log');
        expect(document.getElementById('jc-log')!.hidden).toBe(false);
        expect(document.getElementById('jc-deck-log')!.getAttribute('aria-expanded')).toBe('true');
        click('enhanced-hud-dismiss');
        expect(ui.hud.inert).toBe(true);
        expect(document.getElementById('jc-log')!.hidden).toBe(true);
        click('jc-deck-restore');
        expect(ui.hud.inert).toBe(false);
        expect(document.getElementById('jc-log')!.hidden).toBe(false);
        document.getElementById('jc-deck-log')!.focus();
        document
            .getElementById('jc-deck-log')!
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
        expect(ui.hud.inert).toBe(true);
        document
            .getElementById('jc-deck-restore')!
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
        expect(ui.hud.inert).toBe(false);
        expect(document.activeElement!.id).toBe('jc-deck-log');
        expect(settings.refreshLayout).toHaveBeenCalled();
        ui.destroy();
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);
    });
    it('routes day, gag and return-live actions through the existing run coordinator and preserves a pending gag choice', () => {
        const c = controller(),
            ui = setupTestEnhancedUI({ sequenceTools: c.tools as never });
        change('jc-jump-day', 3);
        change('jc-jump-band', 'night');
        // Nothing to go back to until a visit starts.
        expect((document.getElementById('jc-return-live') as HTMLButtonElement).disabled).toBe(true);
        click('jc-play-day');
        // A visit is temporary: it must not save the story day.
        expect(c.tools.setStoryDay).not.toHaveBeenCalled();
        expect(c.tools.startRun).toHaveBeenLastCalledWith(
            expect.objectContaining({ mode: 'sequence', storyDay: 3, band: 'night' }),
        );
        change('jc-jump-gag', 2);
        const selected = (document.getElementById('jc-jump-gag') as HTMLSelectElement).selectedOptions[0]!.textContent;
        c.notify({ storyDay: 3, band: 'night', active: { script: 'POSE', tagId: 1 }, current: 0, total: 5 });
        expect((document.getElementById('jc-jump-gag') as HTMLSelectElement).selectedOptions[0]!.textContent).toBe(
            selected,
        );
        click('jc-play-gag');
        expect(c.tools.startRun).toHaveBeenLastCalledWith(
            expect.objectContaining({ mode: 'preview', storyDay: 3, band: 'night' }),
        );
        expect(document.getElementById('jc-return-live')!.textContent).toBe('↶ Go back');
        click('jc-return-live');
        expect(c.tools.startRun).toHaveBeenLastCalledWith({ mode: 'live' });
        c.notify({ storyDay: 1, band: null, active: { script: 'POSE', tagId: 1 }, current: 0, total: 5 });
        expect((document.getElementById('jc-return-live') as HTMLButtonElement).disabled).toBe(true);
        ui.destroy();
        expect(c.unsubscribe).toHaveBeenCalledOnce();
    });
    it('counts unique catalogue gags rather than filler poses and labels previews separately from visits', () => {
        const c = controller(),
            ui = setupTestEnhancedUI({ sequenceTools: c.tools as never });
        const state = { storyDay: 2, band: 'early', active: { script: 'FISHING.ADS', tagId: 1 }, current: 2, total: 5 };
        c.notify(state);
        c.notify({ ...state, current: 3 });
        expect(document.getElementById('jc-gags-seen')!.textContent).toMatch(/^1 \/ /);
        expect(document.getElementById('jc-visit-count')!.textContent).toBe('3 / 5');
        c.notify({ ...state, active: { script: 'POSE', tagId: 0 }, current: 1, total: 1, preview: true });
        expect(document.getElementById('jc-gags-seen')!.textContent).toMatch(/^1 \/ /);
        expect(document.getElementById('jc-visit-label')!.textContent).toBe('Gag preview');
        expect(document.getElementById('jc-visit-count')!.textContent).toBe('1 / 1');
        ui.destroy();
    });
    it('closes the log with Escape from a form control, but leaves it alone while a modal is open', () => {
        const uiState = createJohnnyUIState();
        const ui = setupTestEnhancedUI({ uiState });
        click('jc-deck-log');
        document
            .getElementById('jc-jump-day')!
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(document.getElementById('jc-log')!.hidden).toBe(true);
        click('jc-deck-log');
        uiState.setActiveDialog('settings');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(document.getElementById('jc-log')!.hidden).toBe(false);
        uiState.setActiveDialog('none');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(document.getElementById('jc-log')!.hidden).toBe(true);
        ui.destroy();
    });
    it('does not mark keyboard input when keydown occurs while a modal dialog is active', () => {
        vi.useFakeTimers();
        localStorage.setItem(SHELF_SETTING_KEY, 'receded');
        const uiState = createJohnnyUIState();
        const ui = setupTestEnhancedUI({ uiState });
        try {
            // Pointer down clears keyboardInput; keydown while modal open must NOT re-arm it.
            document.dispatchEvent(new Event('pointerdown'));
            uiState.setActiveDialog('settings');
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
            uiState.setActiveDialog('none');

            document.getElementById('jc-deck-speed')!.focus();
            expect(ui.hud.classList.contains('is-shelf-peeking')).toBe(true);
            vi.advanceTimersByTime(700);
            expect(ui.hud.classList.contains('is-shelf-peeking')).toBe(false);
        } finally {
            ui.destroy();
            localStorage.removeItem(SHELF_SETTING_KEY);
            vi.useRealTimers();
        }
    });
});

it('excludes hidden-tab intervals from the session watch clock', () => {
    document.body.replaceChildren();
    let frame!: FrameRequestCallback;
    vi.stubGlobal(
        'requestAnimationFrame',
        vi.fn((callback: FrameRequestCallback) => {
            frame = callback;
            return 1;
        }),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const ui = setupTestEnhancedUI();
    try {
        frame(1000);
        frame(2000);
        expect(document.getElementById('jc-watch-time')!.textContent).toBe('00:01');
        hidden.mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
        frame(40000);
        frame(41000);
        expect(document.getElementById('jc-watch-time')!.textContent).toBe('00:02');
    } finally {
        ui.destroy();
        hidden.mockRestore();
    }
});

it('Full view fills the page without requesting browser fullscreen, and restores the previous Log', () => {
    document.body.replaceChildren();
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const request = vi.fn();
    document.documentElement.requestFullscreen = request;
    const ui = setupTestEnhancedUI();
    ui.setRailOpen(true);
    document.getElementById('jc-deck-fullscreen')!.click();
    expect(request).not.toHaveBeenCalled();
    expect(document.body.classList.contains('jc-full-view')).toBe(true);
    expect(ui.hud.inert).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.body.classList.contains('jc-full-view')).toBe(false);
    expect(document.getElementById('jc-log')!.hidden).toBe(false);
    ui.destroy();
});
it('wires TV preset, speed and pause hardware with a resumable screen overlay', () => {
    document.body.replaceChildren();
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    browserPlayback.reset();
    const cyclePicturePreset = vi.fn(() => 'Subtle CRT');
    const ui = setupTestEnhancedUI({ settings: { cyclePicturePreset } as never });
    document.getElementById('jc-tv-picture')!.click();
    expect(cyclePicturePreset).toHaveBeenCalledOnce();
    document.getElementById('jc-tv-pause')!.click();
    expect(browserPlayback.paused).toBe(true);
    expect(document.getElementById('jc-pause-overlay')!.hidden).toBe(false);
    (document.querySelector('#jc-pause-overlay button') as HTMLButtonElement).click();
    expect(browserPlayback.paused).toBe(false);
    ui.destroy();
    expect(document.getElementById('jc-pause-overlay')).toBeNull();
    expect(browserPlayback.rate).toBe(1);
});

it('turns painted dial faces for picture changes and speed changes, including wraparound', () => {
    document.body.replaceChildren();
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    browserPlayback.reset();
    const previous = (__DEBUG__.getPresentation as unknown as ReturnType<typeof vi.fn>).getMockImplementation();
    (__DEBUG__.getPresentation as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => ({
        scene: 11,
        name: 'Test',
        playbackRate: browserPlayback.rate,
    }));
    const ui = setupTestEnhancedUI({ settings: { cyclePicturePreset: () => 'Balanced CRT' } as never });
    try {
        const picture = document.getElementById('jc-tv-picture-paint')!;
        const speed = document.getElementById('jc-tv-speed-paint')!;
        document.getElementById('jc-tv-picture')!.click();
        expect(picture.style.getPropertyValue('--dial-angle')).toBe('45deg');
        document.getElementById('jc-tv-picture')!.click();
        expect(picture.style.getPropertyValue('--dial-angle')).toBe('90deg');
        browserPlayback.setRate(2);
        expect(speed.style.getPropertyValue('--dial-angle')).toBe('90deg');
        browserPlayback.setRate(4);
        expect(speed.style.getPropertyValue('--dial-angle')).toBe('180deg');
        browserPlayback.setRate(0.5);
        expect(speed.style.getPropertyValue('--dial-angle')).toBe('270deg');
        browserPlayback.setRate(4);
        expect(speed.style.getPropertyValue('--dial-angle')).toBe('180deg');
    } finally {
        ui.destroy();
        (__DEBUG__.getPresentation as unknown as ReturnType<typeof vi.fn>).mockImplementation(previous!);
    }
});

it('leaves Space on the TV restore button to native button activation', () => {
    document.body.replaceChildren();
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    browserPlayback.reset();
    const ui = setupTestEnhancedUI();
    try {
        document.getElementById('enhanced-hud-dismiss')!.focus();
        document.getElementById('enhanced-hud-dismiss')!.click();
        const restore = document.getElementById('jc-deck-restore')!;
        expect(document.activeElement).toBe(restore);
        const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
        restore.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(browserPlayback.paused).toBe(false);
        restore.click(); // jsdom does not synthesize native clicks from keyboard events.
        expect(ui.hud.classList.contains('is-hidden')).toBe(false);
    } finally {
        ui.destroy();
    }
});

describe('receding shelf', () => {
    let ui: ReturnType<typeof setupEnhancedUI> | null, settings: { refreshLayout: ReturnType<typeof vi.fn> };
    const el = (id: string) => document.getElementById(id)!;
    const key = (value: string, target: EventTarget = window) =>
        target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
    const pointer = (type: string, target: EventTarget, pointerType = 'mouse') => {
        const event = new Event(type, { bubbles: type === 'pointerdown' }) as Event & { pointerType: string };
        event.pointerType = pointerType;
        target.dispatchEvent(event);
    };
    const start = (uiState?: JohnnyUIState) => {
        settings = { refreshLayout: vi.fn() };
        ui = setupTestEnhancedUI({ settings: settings as never, uiState });
    };
    beforeEach(() => {
        document.body.replaceChildren();
        document.body.className = '';
        localStorage.clear();
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        vi.useFakeTimers();
    });
    afterEach(() => {
        ui?.destroy();
        ui = null;
        vi.useRealTimers();
    });

    it('toggles from the labelled tab and B, persists, and restores on the next Play', () => {
        start();
        const recede = el('jc-deck-recede');
        expect(recede.getAttribute('aria-label')).toBe('Hide shelf');
        expect(recede.textContent).toBe('Hide shelf · B');
        expect(el('jc-shelf-handle').hidden).toBe(true);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);

        recede.focus();
        recede.click();
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);
        // Tucked away, the tab only appears with a raised shelf and offers to keep it up.
        expect([recede.textContent, recede.getAttribute('aria-label')]).toEqual([
            'Keep shelf · B',
            'Keep shelf showing',
        ]);
        expect(localStorage.getItem(SHELF_SETTING_KEY)).toBe('receded');
        expect(el('jc-shelf-handle').hidden).toBe(false);
        expect(el('jc-shelf-handle').getAttribute('aria-expanded')).toBe('false');
        // Focus does not stay on a control that has slid off the page.
        expect(document.activeElement).toBe(el('jc-shelf-handle'));
        expect(settings.refreshLayout).toHaveBeenCalled();

        key('b');
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
        expect(localStorage.getItem(SHELF_SETTING_KEY)).toBe('shown');
        key('B', el('jc-deck-log')); // Works from a focused shelf button, like H.
        expect(localStorage.getItem(SHELF_SETTING_KEY)).toBe('receded');

        // Return to title, then Play again.
        ui!.destroy();
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
        start();
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);
        expect(el('jc-deck-recede').textContent).toBe('Keep shelf · B');
        expect(el('jc-shelf-handle').hidden).toBe(false);
    });

    it('leaves B to text fields, modal dialogs and modified keys', () => {
        const uiState = createJohnnyUIState();
        start(uiState);
        const input = document.body.appendChild(document.createElement('input'));
        key('b', input);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true }));
        uiState.setActiveDialog('settings');
        key('b');
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
        expect(localStorage.getItem(SHELF_SETTING_KEY)).toBeNull();
    });

    it('peeks as an overlay for pointer, keyboard focus and the handle without asking for a new layout', () => {
        localStorage.setItem(SHELF_SETTING_KEY, 'receded');
        start();
        const handle = el('jc-shelf-handle'),
            hud = ui!.hud;
        settings.refreshLayout.mockClear();
        const peeking = () => hud.classList.contains('is-shelf-peeking');

        // Pointer at the bottom edge, then onto the shelf, then away.
        pointer('pointerenter', el('jc-shelf-edge'));
        expect(peeking()).toBe(true);
        expect(handle.getAttribute('aria-expanded')).toBe('true');
        pointer('pointerleave', el('jc-shelf-edge'));
        pointer('pointerenter', el('jc-deck'));
        vi.advanceTimersByTime(5000);
        expect(peeking()).toBe(true);
        pointer('pointerleave', el('jc-deck'));
        vi.advanceTimersByTime(300);
        expect(peeking()).toBe(true); // Short linger, like the Dock.
        vi.advanceTimersByTime(400);
        expect(peeking()).toBe(false);
        expect(handle.getAttribute('aria-expanded')).toBe('false');

        // Keyboard focus on any shelf control reveals it; leaving tucks it away.
        key('Tab');
        el('jc-deck-speed').focus();
        expect(peeking()).toBe(true);
        vi.advanceTimersByTime(5000);
        expect(peeking()).toBe(true);
        el('jc-tv-pause').focus();
        vi.advanceTimersByTime(700);
        expect(peeking()).toBe(false);

        // The handle toggles a pinned peek (touch and keyboard); a tap elsewhere ends it.
        handle.click();
        expect(peeking()).toBe(true);
        vi.advanceTimersByTime(5000);
        expect(peeking()).toBe(true);
        pointer('pointerdown', el('jc-deck-sound'), 'touch');
        expect(peeking()).toBe(true);
        pointer('pointerdown', document.body, 'touch');
        expect(peeking()).toBe(false);
        handle.click();
        handle.click();
        expect(peeking()).toBe(false);

        // Focus that a click left on a shelf control does not hold the peek open.
        el('jc-deck-speed').focus();
        expect(peeking()).toBe(true);
        vi.advanceTimersByTime(700);
        expect(peeking()).toBe(false);
        expect(document.activeElement).toBe(handle);
        key('Tab');

        // Escape closes a peek that holds focus and returns to the handle.
        el('jc-deck-options').focus();
        expect(peeking()).toBe(true);
        key('Escape', el('jc-deck-options'));
        expect(peeking()).toBe(false);
        expect(document.activeElement).toBe(handle);

        expect(settings.refreshLayout).not.toHaveBeenCalled();
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);
    });

    it('does not re-peek on stationary pointerenter immediately after Escape, and re-peeks after pointermove', () => {
        start();
        const peeking = () => ui!.hud.classList.contains('is-shelf-peeking');

        key('b');
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);

        el('jc-deck-log').focus();
        expect(peeking()).toBe(true);

        key('Escape', el('jc-deck-log'));
        expect(peeking()).toBe(false);
        expect(document.activeElement).toBe(el('jc-shelf-handle'));

        // Stationary hit-test pointerenter during CSS slide without pointermove must not re-open
        pointer('pointerenter', el('jc-deck'));
        expect(peeking()).toBe(false);

        // Genuine pointermove followed by pointerenter re-opens the shelf
        pointer('pointermove', document);
        pointer('pointerenter', el('jc-deck'));
        expect(peeking()).toBe(true);
    });

    it('does not peek while the shelf is in its normal place', () => {
        start();
        pointer('pointerenter', el('jc-deck'));
        el('jc-deck-speed').focus();
        expect(ui!.hud.classList.contains('is-shelf-peeking')).toBe(false);
    });

    it.each([false, true])('H and Full view return to the shelf state they left (receded: %s)', (receded) => {
        if (receded) localStorage.setItem(SHELF_SETTING_KEY, 'receded');
        start();
        const state = () => [
            document.body.classList.contains('jc-shelf-receded'),
            el('jc-shelf-handle').hidden,
            localStorage.getItem(SHELF_SETTING_KEY),
        ];
        const before = state();
        if (receded) el('jc-shelf-handle').click();

        key('h');
        expect(ui!.hud.inert).toBe(true);
        expect(ui!.hud.classList.contains('is-shelf-peeking')).toBe(false);
        key('b'); // Nothing to recede while the Island TV is hidden.
        expect(state()).toEqual(before);
        key('h');
        expect(ui!.hud.inert).toBe(false);
        expect(state()).toEqual(before);

        key('f');
        expect(document.body.classList.contains('jc-full-view')).toBe(true);
        expect(ui!.hud.inert).toBe(true);
        key('Escape');
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(state()).toEqual(before);
        key('f');
        key('f');
        expect(ui!.hud.inert).toBe(false);
        expect(state()).toEqual(before);
    });

    it('Escape brings back a hidden TV with its Log still open', () => {
        start();
        el('jc-deck-log').click();
        key('h');
        expect(ui!.hud.inert).toBe(true);
        key('Escape');
        expect(ui!.hud.inert).toBe(false);
        expect(el('jc-log').hidden).toBe(false);
        key('Escape');
        expect(el('jc-log').hidden).toBe(true);
    });

    it('keeps the Log state and reachability across receding', () => {
        start();
        el('jc-deck-log').click();
        key('b');
        expect(el('jc-log').hidden).toBe(false);
        expect(el('jc-deck-log').getAttribute('aria-expanded')).toBe('true');
        key('Escape');
        expect(el('jc-log').hidden).toBe(true);
        // Focus goes to the handle: returning it to the tucked Log button would pull the shelf out.
        expect(document.activeElement).toBe(el('jc-shelf-handle'));
        expect(ui!.hud.classList.contains('is-shelf-peeking')).toBe(false);
    });

    it('comes back from H, Full view and the Log with the shelf still tucked away', () => {
        localStorage.setItem(SHELF_SETTING_KEY, 'receded');
        start();
        const peeking = () => ui!.hud.classList.contains('is-shelf-peeking');
        const handle = el('jc-shelf-handle');

        handle.focus();
        key('h', handle);
        key('h', el('jc-deck-restore'));
        expect(ui!.hud.inert).toBe(false);
        expect([peeking(), document.activeElement]).toEqual([false, handle]);

        el('jc-deck-restore').hidden = false; // As when the TV is hidden.
        key('h');
        el('jc-deck-restore').click();
        expect([peeking(), document.activeElement]).toEqual([false, handle]);

        // Full view from a peeking shelf, then Esc.
        pointer('pointerenter', el('jc-shelf-edge'));
        el('jc-deck-fullscreen').focus();
        el('jc-deck-fullscreen').click();
        key('Escape');
        vi.advanceTimersByTime(2000);
        expect(peeking()).toBe(false);

        // Closing the Log with its own button.
        el('jc-deck-log').click();
        (document.querySelector('.jc-log-close') as HTMLButtonElement).click();
        expect([peeking(), document.activeElement]).toEqual([false, handle]);
    });

    it('starts hidden without a slide when the shelf was saved hidden', () => {
        localStorage.setItem(SHELF_SETTING_KEY, 'receded');
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn((callback: FrameRequestCallback) => frames.push(callback)),
        );
        const layouts: boolean[] = [];
        settings = { refreshLayout: vi.fn(() => layouts.push(document.body.classList.contains('jc-shelf-receded'))) };
        ui = setupTestEnhancedUI({ settings: settings as never });
        // Every layout, including the first, already sees the hidden mode.
        expect(layouts.length).toBeGreaterThan(0);
        expect(layouts.every(Boolean)).toBe(true);
        expect(ui.hud.classList.contains('is-shelf-instant')).toBe(true);
        // The slide is allowed again once the first frames have been painted.
        for (let i = 0; i < 4 && frames.length; i++) frames.shift()!(0);
        expect(ui.hud.classList.contains('is-shelf-instant')).toBe(false);
    });

    it('does not tuck a hover-revealed shelf when the handle click carries no pointer type', () => {
        localStorage.setItem(SHELF_SETTING_KEY, 'receded');
        start();
        const handle = el('jc-shelf-handle');
        const peeking = () => ui!.hud.classList.contains('is-shelf-peeking');
        pointer('pointerenter', handle);
        expect(peeking()).toBe(true);
        pointer('pointerdown', handle); // The press that leads to the click.
        handle.click(); // A plain click event, as some browsers send.
        expect(peeking()).toBe(true);
        // A touch press toggles, since touch has no hover to have revealed it.
        pointer('pointerdown', handle, 'touch');
        handle.click();
        expect(peeking()).toBe(false);
        // So does the keyboard.
        key('Enter', handle);
        handle.click();
        expect(peeking()).toBe(true);
    });

    it('raises a tucked shelf when you scroll down, and tucks it when you scroll up', () => {
        localStorage.setItem(SHELF_SETTING_KEY, 'receded');
        start();
        const peeking = () => ui!.hud.classList.contains('is-shelf-peeking');
        const wheel = (deltaY: number, target: EventTarget = document.body, init: WheelEventInit = {}) =>
            target.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, ...init }));
        wheel(1); // Too slight to mean anything.
        expect(peeking()).toBe(false);
        wheel(60, document.body, { ctrlKey: true }); // A pinch-zoom.
        expect(peeking()).toBe(false);
        wheel(60);
        expect(peeking()).toBe(true);
        wheel(-60);
        expect(peeking()).toBe(false);
        // A panel that scrolls keeps the wheel to itself.
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        document.body.appendChild(dialog);
        wheel(60, dialog);
        expect(peeking()).toBe(false);
        dialog.remove();
        // With the shelf showing normally there is nothing to raise.
        key('b');
        wheel(60);
        expect(peeking()).toBe(false);
    });

    it('ignores key repeat on B', () => {
        start();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', repeat: true, bubbles: true, cancelable: true }));
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
    });

    it('offers both ways to clear the furniture in one cluster above the shelf', () => {
        start();
        const tabs = el('jc-deck-tabs');
        expect([...tabs.children].map((tab) => tab.id)).toEqual(['jc-deck-recede', 'enhanced-hud-dismiss']);
        expect([...tabs.children].map((tab) => tab.textContent)).toEqual(['Hide shelf · B', 'Hide TV · H']);
        // Accessible names start with the visible words.
        expect(el('enhanced-hud-dismiss').getAttribute('aria-label')).toMatch(/^Hide TV/);
        el('enhanced-hud-dismiss').click();
        expect(ui!.hud.inert).toBe(true);
        const restore = el('jc-deck-restore');
        expect([restore.hidden, restore.textContent]).toEqual([false, 'Show TV · H']);
        expect(restore.getAttribute('aria-label')).toMatch(/^Show TV/);
        restore.click();
        expect(ui!.hud.inert).toBe(false);
    });

    it('lets the Show TV tab be removed for a bare picture, and Options bring it back', () => {
        const uiState = createJohnnyUIState();
        start(uiState);
        const bar = el('jc-deck-restore-bar'),
            close = el('jc-deck-restore-close');
        expect(bar.hidden).toBe(true); // Only offered while the TV is hidden.
        key('h');
        expect([bar.hidden, el('jc-deck-restore').hidden]).toEqual([false, false]);
        expect(close.getAttribute('aria-label')).toBe('Remove the Show TV tab');

        close.click();
        expect([bar.hidden, el('jc-deck-restore').hidden]).toEqual([true, true]);
        expect(localStorage.getItem(TV_TAB_SETTING_KEY)).toBe('hidden');
        expect(document.getElementById('jc-tv-osd')!.textContent).toContain('Options brings the tab back');

        // H still restores the TV, and hiding it again stays bare, with no focus left on a hidden tab.
        key('h');
        expect(ui!.hud.inert).toBe(false);
        el('jc-deck-log').focus();
        key('h', el('jc-deck-log'));
        expect(bar.hidden).toBe(true);
        expect(document.activeElement).toBe(document.body);

        // The Options setting brings it back at once.
        uiState.setTvTab('shown');
        expect(bar.hidden).toBe(false);
        key('h');
        expect(bar.hidden).toBe(true);
    });

    it('starts without the tab when it was removed earlier, and synchronizes Options via PreferencesStore', () => {
        localStorage.setItem(TV_TAB_SETTING_KEY, 'hidden');
        start();
        key('h');
        expect(el('jc-deck-restore-bar').hidden).toBe(true);
        ui!.destroy();

        localStorage.clear();
        resetSharedPreferencesStore();
        const uiState = createJohnnyUIState();
        const preferences = createPreferencesStore();
        setupSettingsUI({ uiState, preferences });
        ui = setupTestEnhancedUI({ uiState, preferences });
        const control = document.querySelector('[data-setting="tv-tab"]') as HTMLSelectElement;
        expect(control.value).toBe('shown');
        key('h');
        el('jc-deck-restore-close').click();
        expect(control.value).toBe('hidden');
        expect(preferences.get('jc-tv-tab')).toBe('hidden');
        expect(uiState.getState().tvTab).toBe('hidden');
    });

    it('guards shortcuts strictly on uiState.activeDialog rather than uncoordinated DOM overlays', () => {
        const uiState = createJohnnyUIState();
        start(uiState);
        browserPlayback.reset();

        const rogueSettings = document.createElement('div');
        rogueSettings.id = 'settings-overlay';
        rogueSettings.setAttribute('aria-hidden', 'false');
        const rogueTimeline = document.createElement('div');
        rogueTimeline.id = 'scene-flow-overlay';
        rogueTimeline.setAttribute('aria-hidden', 'false');
        document.body.append(rogueSettings, rogueTimeline);

        // Uncoordinated DOM overlays do NOT block when uiState.activeDialog === 'none'
        key('h');
        expect(ui!.hud.classList.contains('is-hidden')).toBe(true);
        key('h');
        expect(ui!.hud.classList.contains('is-hidden')).toBe(false);

        // Coordinated dialog state blocks H, F, B, Space, and Escape
        for (const dialog of ['settings', 'timeline'] as const) {
            uiState.setActiveDialog(dialog);
            key('h');
            expect(ui!.hud.classList.contains('is-hidden')).toBe(false);
            key('f');
            expect(uiState.getState().fullView).toBe(false);
            key('b');
            expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
            expect(browserPlayback.paused).toBe(false);
        }

        uiState.setActiveDialog('none');
        rogueSettings.remove();
        rogueTimeline.remove();
    });

    it('ignores repeated keydown events on H, F, B, and Space toggles', () => {
        const uiState = createJohnnyUIState();
        browserPlayback.reset();
        start(uiState);

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', repeat: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', repeat: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', repeat: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true }));

        expect(ui!.hud.classList.contains('is-hidden')).toBe(false);
        expect(uiState.getState().fullView).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
        expect(browserPlayback.paused).toBe(false);
    });

    it('tears down rAF, ResizeObserver, subscriptions, listeners, fullView, and playback on destroy', () => {
        const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(99);
        const cancelSpy = vi.spyOn(globalThis, 'cancelAnimationFrame');
        const disconnectSpy = vi.fn();
        class MockResizeObserver {
            observe = vi.fn();
            unobserve = vi.fn();
            disconnect = disconnectSpy;
        }
        vi.stubGlobal('ResizeObserver', MockResizeObserver);

        const uiState = createJohnnyUIState({ fullView: true });
        browserPlayback.reset();
        browserPlayback.setPaused(true);
        browserPlayback.setRate(2);
        start(uiState);

        settings.refreshLayout.mockClear();
        ui!.destroy();
        ui = null;

        expect(rafSpy).toHaveBeenCalled();
        expect(cancelSpy).toHaveBeenCalledWith(99);
        expect(disconnectSpy).toHaveBeenCalledOnce();
        expect(uiState.getState().fullView).toBe(false);
        expect(browserPlayback.paused).toBe(false);
        expect(browserPlayback.rate).toBe(1);
        expect(settings.refreshLayout).toHaveBeenCalled();
        expect(document.getElementById('enhanced-hud')).toBeNull();
        expect(document.getElementById('jc-deck-restore-bar')).toBeNull();
        expect(document.getElementById('jc-pause-overlay')).toBeNull();
        expect(document.getElementById('jc-tv-osd')).toBeNull();

        // Subsequent events after destroy are no-ops
        settings.refreshLayout.mockClear();
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
        window.dispatchEvent(new WheelEvent('wheel', { deltaY: 60 }));
        document.dispatchEvent(new Event('pointerdown'));
        document.dispatchEvent(new Event('visibilitychange'));
        vi.advanceTimersByTime(5000);
        expect(settings.refreshLayout).not.toHaveBeenCalled();
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);

        vi.unstubAllGlobals();
    });
});
