// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJohnnyUIState } from '../../state/ui-events.ts';
import { getSharedPreferencesStore, resetSharedPreferencesStore } from '../../state/preferences-store.ts';
import { setupSettingsUI, SOUND_SETTING_KEY } from '../settings.ts';

const setupTestSettingsUI = (options: Partial<Parameters<typeof setupSettingsUI>[0]> = {}) =>
    setupSettingsUI({
        preferences: getSharedPreferencesStore(),
        uiState: createJohnnyUIState(),
        ...options,
    });

afterEach(() => {
    localStorage.clear();
    resetSharedPreferencesStore();
});

describe('settings UI', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
        localStorage.clear();
        resetSharedPreferencesStore();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('opens before playback and persists live sound changes', () => {
        const audioManager = { setEnabled: vi.fn() };
        const settings = setupTestSettingsUI({ getAudioManager: () => audioManager as never });
        const overlay = document.getElementById('settings-overlay')!;
        const sound = overlay.querySelector('[data-setting="sound"]') as HTMLSelectElement;

        expect(sound.value).toBe('on');
        settings.open();
        expect(overlay.style.display).toBe('flex');
        expect(overlay.getAttribute('aria-hidden')).toBe('false');

        sound.value = 'off';
        sound.dispatchEvent(new Event('change'));
        expect(localStorage.getItem(SOUND_SETTING_KEY)).toBe('off');
        expect(audioManager.setEnabled).toHaveBeenCalledWith(false);

        settings.close();
        expect(overlay.style.display).toBe('none');
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
    });

    it('starts with one set of good defaults and exposes tuning only on request', () => {
        setupTestSettingsUI();
        const setting = (name: string) => document.querySelector(`[data-setting="${name}"]`) as HTMLSelectElement;
        expect(setting('experience')).toBeNull();
        expect(setting('scale').value).toBe('auto');
        expect(setting('clouds').value).toBe('on');
        expect(setting('waves').value).toBe('on');
        expect(setting('time').value).toBe('original');
        expect((document.querySelector('#jc-crt-look') as HTMLSelectElement).value).toBe('balanced');
        expect((document.querySelector('#jc-crt-enabled') as HTMLInputElement).checked).toBe(true);
        expect(
            [...document.querySelectorAll<HTMLDetailsElement>('#settings-modal details')].every((d) => !d.open),
        ).toBe(true);
        expect(setting('scale').closest('details')!.id).toBe('settings-fine-tuning');
        expect(document.querySelector('#jc-crt-look')!.closest('details')).toBeNull();
    });

    it('preserves individual preferences from an old profile across launches', () => {
        localStorage.setItem('jc-experience', 'classic');
        localStorage.setItem('jc-scale-mode', 'integer');
        localStorage.setItem('jc-clouds', 'off');
        localStorage.setItem('jc-time', 'local');
        localStorage.setItem('jc-sound', 'off');
        localStorage.setItem('jc-crt-v1', JSON.stringify({ enabled: false }));
        setupTestSettingsUI();
        expect((document.querySelector('#jc-crt-look') as HTMLSelectElement).value).toBe('original');
        expect(localStorage.getItem('jc-experience')).toBeNull();
        for (const [key, value] of [
            ['scale', 'integer'],
            ['clouds', 'off'],
            ['time', 'local'],
            ['sound', 'off'],
        ] as const) {
            expect((document.querySelector(`[data-setting="${key}"]`) as HTMLSelectElement).value).toBe(value);
        }
    });

    it('remembers picture models independently while keeping CRT off', () => {
        localStorage.setItem('jc-crt-v1', JSON.stringify({ enabled: false }));
        setupTestSettingsUI();
        const model = document.querySelector('#jc-crt-model') as HTMLSelectElement;
        model.value = 'vga';
        model.dispatchEvent(new Event('change'));
        const beam = document.querySelector('#vga-beam') as HTMLInputElement;
        beam.value = '0.45';
        beam.dispatchEvent(new Event('input'));
        let saved = JSON.parse(localStorage.getItem('jc-crt-v1')!);
        expect(saved.model).toBe('vga');
        expect(saved.vga.beam).toBe(0.45);
        expect(saved.settings.blur).toBe(1);
        model.value = 'lottes';
        model.dispatchEvent(new Event('change'));
        saved = JSON.parse(localStorage.getItem('jc-crt-v1')!);
        expect(saved.lottes.maskType).toBe(3);
        expect(saved.vga.beam).toBe(0.45);
        expect((document.querySelector('#jc-crt-enabled') as HTMLInputElement).checked).toBe(false);
        expect(document.querySelector('#johnny-crt-output')).toBeNull();
        document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
        setupTestSettingsUI();
        expect((document.querySelector('#jc-crt-model') as HTMLSelectElement).value).toBe('lottes');
        expect((document.querySelector('[data-crt-panel="vga"]') as HTMLElement).hidden).toBe(true);
    });

    it('clears the Integer canvas filter when changing scaling modes', () => {
        setupTestSettingsUI();
        const scale = document.querySelector('[data-setting="scale"]') as HTMLSelectElement;
        const canvas = document.querySelector('#root canvas') as HTMLCanvasElement;
        for (const mode of ['native', 'freeform', 'stretch']) {
            scale.value = 'integer';
            scale.dispatchEvent(new Event('change'));
            expect(canvas.style.imageRendering).toBe('pixelated');
            scale.value = mode;
            scale.dispatchEvent(new Event('change'));
            expect(canvas.style.imageRendering).toBe('auto');
        }
    });

    it('offers full screen and a footer close action', () => {
        const settings = setupTestSettingsUI();
        settings.open();

        expect(document.querySelector('[data-setting="fullscreen"]')).not.toBeNull();
        const done = document.querySelector('.settings-done') as HTMLElement;
        done.click();
        expect(document.getElementById('settings-overlay')!.getAttribute('aria-hidden')).toBe('true');
    });

    it('offers a screensaver link to drag out, among the everyday options', () => {
        window.history.replaceState(null, '', '/?reset#stage=FISHING.ADS:3');
        setupTestSettingsUI();
        const link = document.querySelector('a[data-setting="saver-link"]') as HTMLAnchorElement;
        expect(link.href).toBe(`${window.location.origin}/?saver`);
        expect(link.draggable).toBe(true);
        // The dragged bookmark or desktop file is named after the link's text.
        expect(link.textContent).toBe('Johnny Castaway screensaver');
        expect(document.getElementById(link.getAttribute('aria-describedby')!)!.textContent).toMatch(
            /desktop or bookmarks bar/,
        );
        expect(link.closest('details')).toBeNull();
        expect(link.closest('section')!.getAttribute('aria-label')).toBe('Everyday options');
        window.history.replaceState(null, '', '/');
    });

    it('reveals a temporary settings cog on mouse movement', () => {
        vi.useFakeTimers();
        setupTestSettingsUI();
        const cog = document.getElementById('settings-cog')!;

        window.dispatchEvent(new MouseEvent('mousemove'));
        expect(cog.classList.contains('is-visible')).toBe(true);
        expect(cog.getAttribute('aria-hidden')).toBe('false');

        vi.advanceTimersByTime(2400);
        expect(cog.classList.contains('is-visible')).toBe(false);
        expect(cog.getAttribute('aria-hidden')).toBe('true');
    });

    it('shows the key guide and can return to the title', () => {
        const onRestart = vi.fn();
        setupTestSettingsUI({ onRestart });

        expect(
            [...document.querySelectorAll<HTMLElement>('.settings-shortcut kbd')].map((key) => key.innerText),
        ).toEqual(['←', '→', '↑', '↓', 'H', 'B', 'S', 'T', 'D', 'F', 'Space', 'R', 'Esc']);

        (document.querySelector('[data-setting="restart"]') as HTMLElement).click();
        expect(onRestart).toHaveBeenCalledOnce();

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
        expect(onRestart).toHaveBeenCalledTimes(2);
    });

    it('shows the story day and restarts the story on request', () => {
        const storyController = {
            getStoryDay: vi.fn(() => 4),
            getStartTime: vi.fn(() => 1030),
            resetStory: vi.fn(() => 1),
        };
        setupTestSettingsUI({ storyController: storyController as never });

        const status = document.getElementById('settings-story-status')!;
        expect(status.innerText).toBe('Day 4 of 11');

        storyController.getStoryDay.mockReturnValue(1);
        (document.querySelector('[data-setting="restart-story"]') as HTMLElement).click();
        expect(storyController.resetStory).toHaveBeenCalledOnce();
        expect(status.innerText).toBe('Day 1 of 11');
    });

    describe('Start Time', () => {
        const control = (name: string) => document.querySelector(`[data-setting="${name}"]`) as HTMLButtonElement;

        it('shows 09:00 by default with one line of help', () => {
            setupTestSettingsUI();
            expect(control('start-time').textContent).toBe('09:00');
            const help = document.getElementById('settings-start-time-help')!;
            expect(help.textContent).toContain('Night falls 6 hours after this time, for 2 hours, every 8 hours.');
            expect(help.textContent).toContain('Live Local Clock');
            expect(control('start-time-earlier').getAttribute('aria-describedby')).toBe('settings-start-time-help');
        });

        it('steps by half an hour, wraps at midnight and persists HHMM', () => {
            setupTestSettingsUI();
            control('start-time-later').click();
            expect(control('start-time').textContent).toBe('09:30');
            expect(localStorage.getItem('jc-start-time-hhmm')).toBe('930');

            for (let i = 0; i < 3; i++) control('start-time-earlier').click();
            expect(control('start-time').textContent).toBe('08:00');
            expect(localStorage.getItem('jc-start-time-hhmm')).toBe('800');

            localStorage.setItem('jc-start-time-hhmm', '2330');
            document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
            setupTestSettingsUI();
            expect(control('start-time').textContent).toBe('23:30');
            control('start-time-later').click();
            expect(control('start-time').textContent).toBe('00:00');
            expect(localStorage.getItem('jc-start-time-hhmm')).toBe('0');
            control('start-time-earlier').click();
            expect(control('start-time').textContent).toBe('23:30');
        });

        it('drops a legacy first-run date and shows 09:00', () => {
            localStorage.setItem('jc-start-time', '1022');
            setupTestSettingsUI();
            expect(control('start-time').textContent).toBe('09:00');
            expect(localStorage.getItem('jc-start-time')).toBeNull();
        });

        it('resets to 09:00 and clears the override', () => {
            localStorage.setItem('jc-start-time-hhmm', '1500');
            setupTestSettingsUI();
            expect(control('start-time').textContent).toBe('15:00');
            expect(control('start-time-reset').disabled).toBe(false);
            control('start-time-reset').click();
            expect(control('start-time').textContent).toBe('09:00');
            expect(localStorage.getItem('jc-start-time-hhmm')).toBeNull();
            expect(control('start-time-reset').disabled).toBe(true);
        });

        it('is reachable from the keyboard and announces the new time', () => {
            setupTestSettingsUI();
            const value = control('start-time');
            expect(value.getAttribute('aria-live')).toBe('polite');
            for (const name of ['start-time-earlier', 'start-time-later', 'start-time-reset']) {
                expect(control(name).tagName).toBe('BUTTON');
                expect(control(name).getAttribute('aria-label')).toMatch(/start time/i);
            }
        });
    });

    it('omits the story section entirely without a story controller', () => {
        setupTestSettingsUI();
        expect(document.querySelector('[data-setting="restart-story"]')).toBeNull();
    });

    it('degrades gracefully when the controller lacks the story-day API (does not throw)', () => {
        // Regression: browser-app once passed a limited sequence-tools object as
        // storyController (no getStoryDay), which hard-crashed settings init.
        const limited = { status: () => null, subscribeStatus: () => () => {} };
        expect(() => setupTestSettingsUI({ storyController: limited as never })).not.toThrow();
        const status = document.getElementById('settings-story-status');
        if (status) expect(status.innerText).toBe('');
    });
});

it('fits the live picture into the cabinet and keeps its rectangle stable when Log opens', () => {
    document.body.innerHTML =
        '<div id="root"><canvas></canvas></div><section id="enhanced-hud"><div id="jc-cabinet"></div><nav id="jc-deck"></nav><aside id="jc-log" hidden></aside></section>';
    document.body.classList.add('jc-deck-visible');
    const deck = document.getElementById('jc-deck')!;
    vi.spyOn(deck, 'getBoundingClientRect').mockReturnValue({ top: 600 } as DOMRect);
    try {
        const settings = setupTestSettingsUI();
        const root = document.getElementById('root')!;
        const rectStyles = [root.style.left, root.style.top, root.style.width, root.style.height];
        expect(parseFloat(root.style.width) / parseFloat(root.style.height)).toBeCloseTo(4 / 3, 5);
        document.getElementById('jc-log')!.hidden = false;
        settings.refreshLayout();
        expect([root.style.left, root.style.top, root.style.width, root.style.height]).toEqual(rectStyles);
        document.body.classList.remove('jc-deck-visible');
        document.getElementById('enhanced-hud')!.classList.add('is-hidden');
        settings.refreshLayout();
        expect(root.style.left).toBe('50%');
        expect(root.style.top).toBe('50%');
    } finally {
        document.body.classList.remove('jc-deck-visible');
    }
});

it('gives the core settings their visible associated labels and keeps the close button in the header', () => {
    document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
    setupTestSettingsUI();
    for (const key of ['scale', 'sound', 'clouds', 'waves', 'time', 'diagnostics']) {
        const select = document.getElementById('jc-setting-' + key) as HTMLSelectElement;
        expect(select.labels).toHaveLength(1);
        expect(select.labels![0]!.htmlFor).toBe(select.id);
    }
    expect(document.querySelector('.settings-header .close-btn')).not.toBeNull();
    expect(document.querySelector('.settings-header #settings-title')).not.toBeNull();
});

it('isolates Settings from launch/playback controls and preserves an already hidden HUD on close', () => {
    document.body.innerHTML =
        '<div id="root"><canvas></canvas></div><section id="enhanced-hud"></section><div id="start-overlay"><button>Launch</button></div>';
    const hud = document.getElementById('enhanced-hud')!;
    hud.inert = true;
    const settings = setupTestSettingsUI();
    settings.open();
    expect(document.getElementById('start-overlay')!.inert).toBe(true);
    expect(document.getElementById('root')!.inert).toBe(true);
    settings.open(); // Repeated opening must not overwrite the saved background state.
    settings.close();
    expect(document.getElementById('root')!.inert).toBe(false);
    expect(document.getElementById('start-overlay')!.inert).toBe(false);
    expect(hud.inert).toBe(true);
});

it('cycles the physical picture dial through actual CRT presets and models', () => {
    document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
    localStorage.clear();
    resetSharedPreferencesStore();
    const settings = setupTestSettingsUI();
    expect((document.getElementById('jc-crt-look') as HTMLSelectElement).value).toBe('balanced');
    expect(settings.cyclePicturePreset()).toBe('Soft CRT');
    expect((document.getElementById('jc-crt-enabled') as HTMLInputElement).checked).toBe(true);
    expect(settings.cyclePicturePreset()).toBe('VGA beam');
    expect((document.getElementById('jc-crt-model') as HTMLSelectElement).value).toBe('vga');
    expect(settings.cyclePicturePreset()).toBe('CRT-Lottes');
    expect((document.getElementById('jc-crt-model') as HTMLSelectElement).value).toBe('lottes');
    expect(settings.cyclePicturePreset()).toBe('Original picture');
    expect((document.getElementById('jc-crt-enabled') as HTMLInputElement).checked).toBe(false);
});

it('reports and publishes picture preset changes made through Options', () => {
    document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
    localStorage.clear();
    resetSharedPreferencesStore();
    const settings = setupTestSettingsUI();
    const changes: string[] = [];
    const unsubscribe = settings.subscribePicturePreset((name) => changes.push(name));
    expect(settings.getPicturePresetName()).toBe('Balanced CRT');

    const look = document.getElementById('jc-crt-look') as HTMLSelectElement;
    look.value = 'original';
    look.dispatchEvent(new Event('change'));
    expect(settings.getPicturePresetName()).toBe('Original picture');

    look.value = 'balanced';
    look.dispatchEvent(new Event('change'));
    expect(settings.getPicturePresetName()).toBe('Balanced CRT');
    expect(changes).toEqual(['Original picture', 'Balanced CRT']);

    unsubscribe();
    look.value = 'soft';
    look.dispatchEvent(new Event('change'));
    expect(changes).toEqual(['Original picture', 'Balanced CRT']);
    settings.destroy();
});

// TV-off fits the page at half steps without changing the saved cabinet preference.
it.each([
    [1940, 1200, 2.5],
    [1440, 1000, 2],
    [1024, 768, 1.5],
    [390, 844, 0.5],
])('fits TV-off playback at half steps in %i×%i', (width, height, scale) => {
    document.body.innerHTML =
        '<div id="root"><canvas width="640" height="480"></canvas></div><section id="enhanced-hud" class="is-hidden"><div id="jc-cabinet"></div><nav id="jc-deck"></nav></section>';
    document.body.classList.remove('jc-deck-visible', 'jc-full-view');
    localStorage.setItem('jc-scale-mode', 'native');
    vi.stubGlobal('innerWidth', width);
    vi.stubGlobal('innerHeight', height);
    try {
        const settings = setupTestSettingsUI();
        const root = document.querySelector('#root') as HTMLElement;
        expect(root.style.transform).toBe(`scale(${scale})`);
        // At DPR 1 only whole steps give equal pixel blocks; .5 steps stay smooth.
        expect(root.style.imageRendering).toBe(Number.isInteger(scale) ? 'pixelated' : 'auto');
        expect(root.querySelector('canvas')!.width).toBe(640);
        expect(root.querySelector('canvas')!.height).toBe(480);
        expect(localStorage.getItem('jc-scale-mode')).toBe('native');
        const hud = document.querySelector('#enhanced-hud')!;
        hud.classList.remove('is-hidden');
        document.body.classList.add('jc-deck-visible');
        vi.spyOn(document.querySelector('#jc-deck')!, 'getBoundingClientRect').mockReturnValue({
            top: height - 170,
        } as DOMRect);
        settings.refreshLayout();
        // Native preference returns in the cabinet, instead of the TV-off auto zoom.
        expect(root.style.transform).not.toBe(`scale(${scale})`);
        expect(localStorage.getItem('jc-scale-mode')).toBe('native');
    } finally {
        document.body.classList.remove('jc-deck-visible', 'jc-full-view');
        vi.unstubAllGlobals();
    }
});

it('does not let the return-to-title shortcut escape the Timeline modal', () => {
    document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
    const onRestart = vi.fn();
    const uiState = createJohnnyUIState();
    setupTestSettingsUI({ onRestart, uiState });
    const timeline = document.createElement('div');
    timeline.innerHTML = '<details><summary>Details</summary></details>';
    document.body.append(timeline);
    uiState.setActiveDialog('timeline');
    timeline.querySelector('summary')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    expect(onRestart).not.toHaveBeenCalled();
    uiState.setActiveDialog('none');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
    expect(onRestart).toHaveBeenCalledOnce();
});

// Issue #81: sizing counts device pixels, and nearest-neighbour is used only where it is even.
describe('device-pixel-aware picture sizing', () => {
    const scaled = (mode: string | null, { width = 1000, height = 750, dpr = 1, hidden = false } = {}) => {
        document.body.innerHTML = `<div id="root"><canvas width="640" height="480"></canvas></div><section id="enhanced-hud"${hidden ? ' class="is-hidden"' : ''}></section>`;
        document.body.classList.remove('jc-deck-visible', 'jc-full-view');
        localStorage.clear();
        resetSharedPreferencesStore();
        if (mode) localStorage.setItem('jc-scale-mode', mode);
        vi.stubGlobal('innerWidth', width);
        vi.stubGlobal('innerHeight', height);
        vi.stubGlobal('devicePixelRatio', dpr);
        setupTestSettingsUI();
        const root = document.getElementById('root')!;
        // CSS serialization may round the number, so compare the scale numerically.
        const scale = Number(/^scale\((.+)\)$/.exec(root.style.transform)?.[1]);
        return {
            transform: root.style.transform,
            scale,
            filter: root.querySelector('canvas')!.style.imageRendering,
            root,
        };
    };
    afterEach(() => vi.unstubAllGlobals());

    it.each([
        [1, 1], // 1 device pixel per source pixel
        [2, 1.5], // 3 device pixels: a clean stop CSS-pixel stepping skipped
        [1.25, 0.8], // 1 device pixel, rather than an uneven 1.25
        [1.5, 2 / 1.5],
    ])('steps Whole-pixel sizing in device pixels at DPR %s', (dpr, expected) => {
        const { scale, filter } = scaled('integer', { dpr });
        expect(scale).toBeCloseTo(expected, 5);
        expect(filter).toBe('pixelated');
    });

    it('fits smoothly, without cropping, below one device pixel per source pixel', () => {
        const { scale, filter } = scaled('integer', { width: 375, height: 667 });
        expect(scale).toBeCloseTo(375 / 640, 5);
        expect(filter).toBe('auto');
    });

    it('keeps TV-off half steps sharp only at whole device multiples', () => {
        expect(scaled('native', { width: 1024, height: 768, dpr: 1, hidden: true })).toMatchObject({
            transform: 'scale(1.5)',
            filter: 'auto',
        });
        expect(scaled('native', { width: 1024, height: 768, dpr: 2, hidden: true })).toMatchObject({
            transform: 'scale(1.5)',
            filter: 'pixelated',
        });
        expect(scaled('native', { width: 390, height: 844, dpr: 2, hidden: true })).toMatchObject({
            transform: 'scale(0.5)',
            filter: 'pixelated',
        });
    });

    it('doubles Native size cleanly on a high-density display', () => {
        expect(scaled('native', { dpr: 2 }).filter).toBe('pixelated');
        expect(scaled('native', { dpr: 1.5 }).filter).toBe('auto');
    });

    it('places sharp pictures on device-pixel boundaries', () => {
        const { root } = scaled('integer', { width: 1001, height: 751, dpr: 2 });
        // Centre 500.5: the 960px-wide picture's left edge 20.5 is already on a half-CSS-pixel boundary.
        expect(root.style.marginLeft).toBe('-320px');
        const odd = scaled('integer', { width: 1001, height: 751, dpr: 1 }).root;
        // Left edge 180.5 moves to 181 at DPR 1.
        expect(odd.style.marginLeft).toBe('-319.5px');
        expect(odd.style.marginTop).toBe('-239.5px');
    });

    it('defaults to Automatic, which takes a nearby whole-device-pixel step when no CRT look is running', () => {
        // jsdom has no WebGL, so the CRT falls back to the normal picture.
        expect(scaled(null, { dpr: 2 })).toMatchObject({ transform: 'scale(1.5)', filter: 'pixelated' });
        expect(localStorage.getItem('jc-scale-mode')).toBe('auto');
    });

    it('keeps Automatic at a smooth 4:3 fit rather than shrinking far below the available size', () => {
        // The nearest clean step here is half the fitted size.
        expect(scaled(null, { width: 620, height: 465, dpr: 2 })).toMatchObject({
            transform: `scale(${620 / 640})`,
            filter: 'auto',
        });
    });
});

it('sizes the cabinet from the receded mode, not from where a sliding or peeking shelf currently is', () => {
    document.body.innerHTML =
        '<div id="root"><canvas></canvas></div><section id="enhanced-hud"><div id="jc-cabinet"></div><nav id="jc-deck"></nav></section>';
    document.body.classList.add('jc-deck-visible');
    localStorage.clear();
    resetSharedPreferencesStore();
    localStorage.setItem('jc-scale-mode', 'stretch'); // Fills the opening, so the root style shows its size.
    vi.stubGlobal('innerWidth', 1440);
    vi.stubGlobal('innerHeight', 1000);
    const deck = document.getElementById('jc-deck')!;
    const rect = vi.spyOn(deck, 'getBoundingClientRect').mockReturnValue({ top: 829 } as DOMRect);
    const realComputedStyle = window.getComputedStyle.bind(window);
    let transform = 'none';
    vi.stubGlobal('getComputedStyle', (element: Element, pseudoElt?: string | null) =>
        element === deck ? ({ transform } as CSSStyleDeclaration) : realComputedStyle(element, pseudoElt),
    );
    try {
        const settings = setupTestSettingsUI();
        expect(localStorage.getItem('jc-shelf')).toBe('shown');
        const root = document.getElementById('root')!;
        const hud = document.getElementById('enhanced-hud')!;
        const frame = () => [
            root.style.left,
            root.style.top,
            root.style.width,
            root.style.height,
            hud.style.getPropertyValue('--cabinet-width'),
            document.body.style.getPropertyValue('--jc-deck-top'),
        ];
        const normal = frame();
        expect(document.body.style.getPropertyValue('--jc-deck-top')).toBe('829px');

        document.body.classList.add('jc-shelf-receded');
        rect.mockReturnValue({ top: 1054 } as DOMRect); // Tucked below the page.
        transform = 'matrix(1, 0, 0, 1, -696, 225)';
        settings.refreshLayout();
        const receded = frame();
        expect(parseFloat(root.style.width)).toBeGreaterThan(parseFloat(normal[2]!) * 1.1);
        expect(parseFloat(root.style.width) / parseFloat(root.style.height)).toBeCloseTo(4 / 3, 5);
        expect(document.body.style.getPropertyValue('--jc-deck-top')).toBe('952px');

        rect.mockReturnValue({ top: 807 } as DOMRect); // Peeking over the page.
        transform = 'matrix(1, 0, 0, 1, -696, -22)';
        settings.refreshLayout();
        expect(frame()).toEqual(receded);

        // Coming back: the shelf is still mid-slide when the layout is refreshed.
        document.body.classList.remove('jc-shelf-receded');
        rect.mockReturnValue({ top: 1054 } as DOMRect);
        transform = 'matrix(1, 0, 0, 1, -696, 225)';
        settings.refreshLayout();
        expect(frame()).toEqual(normal);
    } finally {
        document.body.classList.remove('jc-deck-visible', 'jc-shelf-receded');
        rect.mockRestore();
        vi.unstubAllGlobals();
    }
});

it('keeps an existing shelf preference when seeding defaults and lists the B shortcut', () => {
    document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
    localStorage.clear();
    resetSharedPreferencesStore();
    localStorage.setItem('jc-shelf', 'receded');
    setupTestSettingsUI();
    expect(localStorage.getItem('jc-shelf')).toBe('receded');
    const keys = [...document.querySelectorAll('.settings-shortcut')].map(
        (item) => item.querySelector('kbd')!.innerText,
    );
    expect(keys.filter((value) => value === 'B')).toHaveLength(1);
});

it('offers the Show TV tab choice among the everyday options and announces changes', () => {
    document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
    localStorage.clear();
    resetSharedPreferencesStore();
    const uiState = createJohnnyUIState();
    setupTestSettingsUI({ uiState });
    const control = document.querySelector('[data-setting="tv-tab"]') as HTMLSelectElement;
    expect(localStorage.getItem('jc-tv-tab')).toBe('shown');
    expect(control.value).toBe('shown');
    expect(control.labels![0]!.textContent).toBe('With the TV hidden:');
    expect(control.closest('details')).toBeNull(); // Not tucked inside a disclosure.
    const heard = vi.fn();
    const unsubscribe = uiState.on('tvTab', heard);
    control.value = 'hidden';
    control.dispatchEvent(new Event('change'));
    unsubscribe();
    expect(localStorage.getItem('jc-tv-tab')).toBe('hidden');
    expect(heard).toHaveBeenCalledWith('hidden');
});

it('closes settings before calling onOpenDebugPanel and keeps #settings-story-status synced with external day changes', () => {
    document.body.innerHTML = '<div id="root"><canvas></canvas></div><div id="debug-menu"></div>';
    localStorage.clear();
    resetSharedPreferencesStore();
    let storyDay = 3;
    const debugPanel = document.getElementById('debug-menu')!;
    const onOpenDebugPanel = vi.fn(() => {
        expect(document.getElementById('settings-overlay')!.getAttribute('aria-hidden')).toBe('true');
        expect(debugPanel.inert).toBe(false);
    });
    const settings = setupTestSettingsUI({
        storyController: {
            getStoryDay: () => storyDay,
            resetStory: () => {
                storyDay = 1;
                return 1;
            },
        },
        onOpenDebugPanel,
    });
    const statusEl = document.getElementById('settings-story-status')!;
    expect(statusEl.innerText).toBe('Day 3 of 11');

    storyDay = 7;
    settings.open();
    expect(statusEl.innerText).toBe('Day 7 of 11');
    expect(debugPanel.inert).toBe(true);

    const debugBtn = [...document.querySelectorAll('#settings-overlay button')].find(
        (btn) => (btn as HTMLButtonElement).innerText === 'Panel (D)',
    ) as HTMLButtonElement;
    debugBtn.click();
    expect(onOpenDebugPanel).toHaveBeenCalledOnce();

    storyDay = 9;
    localStorage.setItem('jc-story-day', '9');
    // Direct preference store updates trigger subscribers cleanly too.
    settings.open();
    expect(statusEl.innerText).toBe('Day 9 of 11');
    settings.destroy();
});
