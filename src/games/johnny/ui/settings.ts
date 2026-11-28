import './island-cabinet.css';
import { isolateDialog } from './dialog-background.ts';
import './island-theme.css';
import './island-objects.css';
import './splash.css';
import {
    islandLayout,
    shelfTopFor,
    titleScale,
    halfStepScale,
    deviceStepScale,
    isDeviceSharp,
    deviceSnapOffset,
    prefersDeviceStep,
    RESAMPLE_MIN_DEVICE_PIXELS,
} from './island-layout.ts';
import { setupCrtSettings } from './crt/settings.ts';
import { diagnostics, type DiagnosticsMode } from '../../../dgds/hosts/browser-diagnostics.ts';
import type { BrowserAudioManager } from '../../../dgds/hosts/browser-audio-manager.ts';
import { iconTooltipCss, labelIconShortcut } from './icon-tooltip.ts';
import { saverLinkFor } from './saver-mode.ts';
import { DEFAULT_START_TIME, formatStartTime, stepStartTime } from '../start-time.ts';
import {
    getSharedPreferencesStore,
    type PreferencesStore,
    type ScaleMode,
    type SoundPreference,
    type TimeModePreference,
    type TogglePreference,
} from '../state/preferences-store.ts';
import { createJohnnyUIState, type JohnnyUIState, type TvTabVisibility } from '../state/ui-events.ts';

export const SOUND_SETTING_KEY = 'jc-sound';
// Whether a CRT look is running; Automatic sizing depends on it (see applyScaling).
let crtActive = false;
// Asks the picture compositor for even GPU resampling when Automatic sizing has no clean step.
let requestResample: (wanted: boolean) => void = () => {};

const isTyping = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    Boolean(target.matches?.('input, select, textarea, button, a, [contenteditable="true"]'));

export interface SettingsStoryController {
    getStoryDay?: () => number;
    resetStory?: () => number;
}

export interface SettingsUIHandle {
    open: () => void;
    close: () => void;
    restart: () => void;
    cyclePicturePreset: () => string;
    openPicture: () => void;
    refreshLayout: () => void;
}

export function setupSettingsUI({
    getAudioManager = () => null,
    onRestart = () => {},
    storyController = null,
    preferences = getSharedPreferencesStore(),
    uiState = createJohnnyUIState(),
}: {
    getAudioManager?: () => BrowserAudioManager | null;
    onRestart?: () => void;
    storyController?: SettingsStoryController | null;
    preferences?: PreferencesStore;
    uiState?: JohnnyUIState;
} = {}): SettingsUIHandle {
    preferences.migrateRetired();
    preferences.seedDefaults();
    const savedScaleMode = (): ScaleMode => preferences.get('jc-scale-mode');
    const syncOverlayState = (): void => {
        if (document.getElementById('data-error')?.classList.contains('visible')) {
            uiState.setOverlay('data-error');
        } else if (document.getElementById('start-overlay')?.classList.contains('visible')) {
            uiState.setOverlay('title');
        } else {
            uiState.setOverlay('none');
        }
    };
    const applyLayout = (mode: ScaleMode = savedScaleMode()): void => {
        applyScaling(mode, uiState.getState().fullView);
    };
    const recordSetting = (setting: string, value: string | boolean): void => {
        diagnostics.record('user-control', { control: 'setting', setting, value });
    };
    // Inject some whimsical CSS
    const style = document.createElement('style');
    style.innerHTML = `
        html {
            -webkit-font-smoothing: antialiased;
            -moz-osx-font-smoothing: grayscale;
        }

        .johnny-crt [hidden] { display: none !important; }
        .johnny-crt { margin: 16px 0; font-family: 'VT323', monospace; font-size: 18px; }
        .johnny-crt summary { cursor: pointer; padding: 8px 0; }
        .johnny-crt p { font-size: 16px; line-height: 1.25; }
        .johnny-crt .crt-tools, .johnny-crt .crt-saved { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; }
        .johnny-crt .crt-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
        .johnny-crt .crt-control { background: #ffffff30; padding: 10px; border-radius: 6px; }
        .johnny-crt .crt-toggle, .johnny-crt .crt-slider-label { display: block; }
        .johnny-crt input[type=range] { width: 100%; accent-color: #8b5a2b; }
        .johnny-crt output { display: block; font-variant-numeric: tabular-nums; }
        .johnny-crt input[type=text], .johnny-crt select { min-width: 0; max-width: 100%; }
        .johnny-crt button, .johnny-crt select, .johnny-crt input[type=text] {
            min-height: 40px; padding: 5px 8px; font: inherit; color: #4a3520;
            background: #f4e4c8; border: 2px solid #8b5a2b; border-radius: 4px; box-sizing: border-box;
        }
        .johnny-crt button { cursor: pointer; }
        .johnny-crt .crt-toggle, .johnny-crt > label { min-height: 40px; display: flex; align-items: center; gap: 6px; }
        .johnny-crt .crt-tools > label:not(.crt-toggle) { display: grid; gap: 6px; flex: 1 1 210px; }
        .johnny-crt .crt-tools > .crt-toggle { flex: 0 0 100%; }
        .johnny-crt > label:has(select) { display: grid; gap: 6px; margin: 8px 0; }
        .johnny-crt input[type=range] { min-height: 40px; }
        .johnny-crt button:hover { background: #fff4dc; }
        .johnny-crt button:active { transform: scale(0.96); }
        .johnny-crt :focus-visible { outline: 3px solid #8b5a2b; outline-offset: 2px; }
        .johnny-crt :disabled { opacity: 0.5; cursor: default; }
        @media(max-width: 420px) { .johnny-crt .crt-grid { grid-template-columns: 1fr; } }
        #settings-overlay {
            display: none;
            position: fixed;
            inset: 0;
            z-index: 2000;
            background: transparent;
            justify-content: center;
            align-items: center;
        }

        #settings-modal {
            background: #d4c4a8;
            background-image: url('data:image/svg+xml;utf8,<svg width="200" height="200" xmlns="http://www.w3.org/2000/svg"><filter id="noise"><feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="3" stitchTiles="stitch"/></filter><rect width="100%" height="100%" filter="url(%23noise)" opacity="0.1"/></svg>');
            border: 3px solid #8b5a2b;
            border-radius: 8px;
            box-shadow: 0 18px 44px rgba(0,0,0,0.52), 0 3px 8px rgba(0,0,0,0.32), inset 0 0 20px rgba(139, 90, 43, 0.25);
            width: 540px;
            max-width: calc(100vw - 40px);
            max-height: calc(100vh - 40px);
            box-sizing: border-box;
            overflow-y: auto;
            overflow-x: hidden;
            padding: 30px 34px 26px;
            font-family: 'Caveat', cursive;
            color: #4a3520;
            position: relative;
            transform: rotate(-0.35deg);
        }

        #settings-modal::before {
            content: '';
            position: absolute;
            top: -15px;
            left: 50%;
            transform: translateX(-50%);
            width: 80px;
            height: 30px;
            background: rgba(255,255,255,0.4);
            box-shadow: 0 2px 5px rgba(0,0,0,0.2);
            transform: translateX(-50%) rotate(2deg);
        }

        #settings-title {
            font-size: 40px;
            margin: 0 0 22px 0;
            text-align: center;
            text-shadow: 1px 1px 0px rgba(255,255,255,0.5);
            border-bottom: 2px dashed #8b5a2b;
            padding-bottom: 10px;
            text-wrap: balance;
        }

        .settings-row {
            display: grid;
            grid-template-columns: minmax(150px, 0.85fr) minmax(230px, 1.15fr);
            gap: 18px;
            align-items: center;
            margin-bottom: 13px;
            font-size: 24px;
        }

        .settings-row select, .settings-row button {
            font-family: 'VT323', monospace;
            font-size: 18px;
            padding: 5px 10px;
            background: #f4e4c8;
            border: 2px solid #8b5a2b;
            color: #4a3520;
            cursor: pointer;
            border-radius: 4px;
            min-height: 40px;
            width: 100%;
            box-sizing: border-box;
            box-shadow: 0 2px 4px rgba(74,53,32,0.16), inset 0 1px rgba(255,255,255,0.5);
            transition-property: transform, background-color;
            transition-duration: 140ms;
            transition-timing-function: ease-out;
        }

        .settings-row select:hover, .settings-row button:hover {
            background: #fff;
        }

        .settings-row button:active {
            transform: scale(0.96);
        }

        .settings-row select:focus-visible, .settings-row button:focus-visible,
        .close-btn:focus-visible, .settings-done:focus-visible,
        .settings-return:focus-visible {
            outline: 3px solid rgba(74, 53, 32, 0.35);
            outline-offset: 2px;
        }

        .settings-inline {
            display: flex;
            gap: 6px;
            min-width: 0;
        }

        .settings-inline > * {
            min-width: 0;
        }

        .settings-start-time {
            display: grid;
            grid-template-columns: 44px minmax(64px, 1fr) 44px minmax(64px, auto);
            gap: 6px;
            align-items: center;
        }

        .settings-start-time output {
            font-family: 'VT323', monospace;
            font-size: 26px;
            font-variant-numeric: tabular-nums;
            text-align: center;
            color: #4a3520;
            background: rgba(244, 228, 200, 0.55);
            border: 2px dashed rgba(139, 90, 43, 0.6);
            border-radius: 4px;
            line-height: 34px;
        }

        .settings-row .settings-start-time button {
            padding: 5px 4px;
        }

        .settings-row .settings-start-time button:disabled {
            opacity: 0.5;
            cursor: default;
            background: #f4e4c8;
        }

        .settings-help {
            margin: -7px 0 15px;
            font-family: 'VT323', monospace;
            font-size: 16px;
            line-height: 1.15;
            color: #6b4a2a;
            text-wrap: pretty;
        }

        #diagnostics-status {
            font-variant-numeric: tabular-nums;
            text-wrap: pretty;
        }

        .settings-link {
            font-size: 20px;
            color: #2c5e8b;
            text-decoration: underline;
            text-decoration-style: wavy;
        }

        .settings-link:hover {
            color: #1a3c5c;
        }

        #settings-cog {
            position: fixed;
            top: 14px;
            left: 14px;
            z-index: 1800;
            width: 44px;
            height: 44px;
            padding: 0;
            border: 0;
            border-radius: 50%;
            background: #d4c4a8;
            color: #4a3520;
            box-shadow:
                0 0 0 2px rgba(139, 90, 43, 0.72),
                0 5px 14px rgba(0, 0, 0, 0.34),
                inset 0 1px rgba(255, 255, 255, 0.48);
            cursor: pointer;
            font-family: sans-serif;
            font-size: 22px;
            line-height: 44px;
            opacity: 0;
            scale: 0.25;
            filter: blur(4px);
            pointer-events: none;
            transition-property: opacity, scale, filter, background-color;
            transition-duration: 180ms;
            transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
        }

        #settings-cog.is-visible {
            opacity: 1;
            scale: 1;
            filter: blur(0);
            pointer-events: auto;
        }

        #settings-cog:hover {
            background: #f4e4c8;
        }

        #settings-cog.is-visible:active {
            scale: 0.96;
        }

        #settings-cog:focus-visible {
            outline: 3px solid rgba(244, 228, 200, 0.86);
            outline-offset: 3px;
        }

        .close-btn {
            position: absolute;
            top: 12px;
            right: 14px;
            background: rgba(244, 228, 200, 0.72);
            color: #4a3520;
            border: 2px solid #8b5a2b;
            border-radius: 50%;
            width: 40px;
            height: 40px;
            font-size: 20px;
            font-weight: bold;
            cursor: pointer;
            font-family: 'VT323', monospace;
            display: flex;
            justify-content: center;
            align-items: center;
            box-shadow: 0 3px 7px rgba(0,0,0,0.22), inset 0 1px rgba(255,255,255,0.5);
            transition-property: transform, background-color;
            transition-duration: 140ms;
        }

        .close-btn:hover {
            background: #fff4dc;
        }

        .close-btn:active, .settings-done:active, .settings-return:active {
            transform: scale(0.96);
        }

        .settings-footer {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 18px;
            margin-top: 24px;
            padding-top: 18px;
            border-top: 2px dashed rgba(139, 90, 43, 0.72);
        }

        .settings-shortcuts {
            margin-top: 18px;
            padding-top: 14px;
            border-top: 2px dashed rgba(139, 90, 43, 0.58);
        }

        .settings-shortcuts h3 {
            margin: 0 0 10px;
            font-family: 'Caveat', cursive;
            font-size: 23px;
            text-wrap: balance;
        }

        .settings-shortcut-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 7px 18px;
            font-family: 'VT323', monospace;
            font-size: 16px;
        }

        .settings-shortcut {
            display: flex;
            align-items: center;
            gap: 8px;
            min-width: 0;
        }

        .settings-shortcut-keys {
            display: flex;
            flex: 0 0 58px;
            gap: 3px;
        }

        .settings-shortcut kbd {
            min-width: 24px;
            height: 24px;
            padding: 0 4px;
            box-sizing: border-box;
            border-radius: 3px;
            background: #f4e4c8;
            box-shadow:
                0 0 0 1px rgba(139, 90, 43, 0.62),
                0 2px 0 rgba(139, 90, 43, 0.42);
            color: #4a3520;
            font-family: 'VT323', monospace;
            font-size: 15px;
            line-height: 24px;
            text-align: center;
        }

        .settings-footer-actions {
            display: flex;
            gap: 8px;
        }

        .settings-done, .settings-return {
            min-width: 112px;
            min-height: 42px;
            padding: 6px 16px;
            border: 2px solid #8b5a2b;
            border-radius: 4px;
            background: #f4e4c8;
            color: #4a3520;
            box-shadow: 0 2px 4px rgba(74,53,32,0.18), inset 0 1px rgba(255,255,255,0.5);
            font-family: 'VT323', monospace;
            font-size: 20px;
            cursor: pointer;
            transition-property: transform, background-color;
            transition-duration: 140ms;
        }

        .settings-done:hover, .settings-return:hover {
            background: #fff4dc;
        }

        .settings-return {
            min-width: 142px;
            background: rgba(244, 228, 200, 0.58);
        }

        @media (max-width: 560px) {
            #settings-modal {
                padding: 26px 22px 22px;
            }
            .settings-row {
                grid-template-columns: 1fr;
                gap: 4px;
            }
            .settings-footer {
                align-items: stretch;
                flex-direction: column-reverse;
            }
            .settings-footer-actions {
                flex-direction: column-reverse;
            }
            .settings-shortcut-grid {
                grid-template-columns: 1fr;
            }
            .settings-link {
                text-align: center;
            }
        }
        ${iconTooltipCss}
    `;
    document.head.appendChild(style);

    const overlay = document.createElement('div');
    overlay.id = 'settings-overlay';

    const modal = document.createElement('div');
    modal.id = 'settings-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'settings-title');

    const closeBtn = document.createElement('button');
    closeBtn.className = 'close-btn';
    closeBtn.innerText = '×';
    closeBtn.setAttribute('aria-label', 'Close settings');
    let previousFocus: HTMLElement | null = null;
    let releaseBackground: (() => void) | null = null;
    const close = (): void => {
        overlay.style.display = 'none';
        overlay.setAttribute('aria-hidden', 'true');
        releaseBackground?.();
        releaseBackground = null;
        previousFocus?.focus?.();
    };
    const open = (): void => {
        if (
            overlay.getAttribute('aria-hidden') === 'false' ||
            document.querySelector('#scene-flow-overlay[aria-hidden="false"]')
        ) {
            return;
        }
        renderFullscreen();
        startTime = preferences.get('jc-start-time-hhmm');
        renderStartTime();
        timeSelect.value = preferences.get('jc-time');
        previousFocus = document.activeElement === cog ? null : (document.activeElement as HTMLElement | null);
        overlay.style.display = 'flex';
        overlay.setAttribute('aria-hidden', 'false');
        releaseBackground = isolateDialog(overlay);
        hideCog();
        closeBtn.focus();
    };
    closeBtn.onclick = close;
    const header = document.createElement('header');
    header.className = 'settings-header';
    header.appendChild(closeBtn);
    modal.appendChild(header);

    const cog = document.createElement('button');
    cog.id = 'settings-cog';
    cog.type = 'button';
    cog.innerText = '⚙';
    cog.tabIndex = -1;
    labelIconShortcut(cog, 'Island Options', 'S');
    cog.setAttribute('aria-hidden', 'true');
    let cogTimer: number | null = null;
    const hideCog = (): void => {
        if (cogTimer !== null) window.clearTimeout(cogTimer);
        cogTimer = null;
        cog.classList.remove('is-visible');
        cog.tabIndex = -1;
        cog.setAttribute('aria-hidden', 'true');
    };
    const scheduleCogHide = (): void => {
        if (cogTimer !== null) window.clearTimeout(cogTimer);
        cogTimer = window.setTimeout(() => {
            if (document.activeElement === cog || cog.matches(':hover')) scheduleCogHide();
            else hideCog();
        }, 2400);
    };
    const showCog = (): void => {
        if (overlay.getAttribute('aria-hidden') === 'false') return;
        cog.classList.add('is-visible');
        cog.tabIndex = 0;
        cog.setAttribute('aria-hidden', 'false');
        scheduleCogHide();
    };
    cog.addEventListener('click', open);
    cog.addEventListener('focus', showCog);
    cog.addEventListener('blur', scheduleCogHide);
    window.addEventListener('mousemove', showCog, { passive: true });
    document.body.appendChild(cog);

    const title = document.createElement('h2');
    title.id = 'settings-title';
    title.innerText = 'Island Options';
    header.appendChild(title);

    // Scaling
    const scaleRow = document.createElement('div');
    scaleRow.className = 'settings-row';
    const scaleLabel = document.createElement('label');
    scaleLabel.innerText = 'Picture size:';
    const scaleSelect = document.createElement('select');
    scaleSelect.dataset.setting = 'scale';
    scaleSelect.id = 'jc-setting-scale';
    scaleLabel.htmlFor = scaleSelect.id;
    const scaleOpts = [
        { val: 'auto', text: 'Automatic' },
        { val: 'native', text: 'Native size (1×)' },
        { val: 'integer', text: 'Whole-pixel steps' },
        { val: 'freeform', text: 'Fit to TV' },
        { val: 'stretch', text: 'Stretch to fill' },
    ];
    scaleOpts.forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.val;
        opt.innerText = o.text;
        scaleSelect.appendChild(opt);
    });

    // Load saved scale
    const savedScale = savedScaleMode();
    scaleSelect.value = savedScale;

    scaleSelect.onchange = () => {
        const mode = scaleSelect.value as ScaleMode;
        preferences.set('jc-scale-mode', mode);
        applyLayout(mode);
        recordSetting('scale', mode);
    };
    scaleRow.appendChild(scaleLabel);
    scaleRow.appendChild(scaleSelect);
    modal.appendChild(scaleRow);

    crtActive = false;
    requestResample = () => {};
    const crt = setupCrtSettings(modal, {
        preferences,
        onActiveChange: (active) => {
            crtActive = active;
            applyLayout();
        },
    });
    requestResample = (wanted) => crt.setResample?.(wanted);

    const fullscreenRow = document.createElement('div');
    fullscreenRow.className = 'settings-row';
    const fullscreenLabel = document.createElement('span');
    fullscreenLabel.innerText = 'Full view:';
    const fullscreenBtn = document.createElement('button');
    fullscreenBtn.dataset.setting = 'fullscreen';
    const renderFullscreen = (): void => {
        fullscreenBtn.innerText = 'Fill page with screensaver';
        fullscreenBtn.disabled = !document.getElementById('enhanced-hud');
    };
    fullscreenBtn.onclick = () => {
        close();
        uiState.setFullView(true);
        recordSetting('full-view', true);
    };
    renderFullscreen();
    fullscreenRow.appendChild(fullscreenLabel);
    fullscreenRow.appendChild(fullscreenBtn);
    modal.appendChild(fullscreenRow);

    // A link that opens the app as a screensaver: no title screen, straight to Full view.
    // Dragged out of the page it becomes a bookmark, or a file on the desktop to double-click,
    // named after its text.
    const saverRow = document.createElement('div');
    saverRow.className = 'settings-row settings-saver-row';
    const saverLabel = document.createElement('span');
    saverLabel.textContent = 'Screensaver link:';
    const saverLink = document.createElement('a');
    saverLink.className = 'settings-saver-link';
    saverLink.dataset.setting = 'saver-link';
    saverLink.href = saverLinkFor(window.location);
    saverLink.textContent = 'Johnny Castaway screensaver';
    saverLink.draggable = true;
    saverLink.addEventListener('dragstart', () => recordSetting('saver-link', 'dragged'));
    const saverHelp = document.createElement('p');
    saverHelp.className = 'settings-help';
    saverHelp.id = 'jc-setting-saver-help';
    saverHelp.textContent =
        'Drag this to your desktop or bookmarks bar. Opening it skips the title screen and fills the page with the screensaver; press Esc to leave.';
    saverLink.setAttribute('aria-describedby', saverHelp.id);
    saverRow.append(saverLabel, saverLink);
    modal.append(saverRow, saverHelp);

    // Persistent sound compatibility setting. The AudioManager may not exist
    // yet when Settings opens on the intro screen.
    const audioRow = document.createElement('div');
    audioRow.className = 'settings-row';
    const audioLabel = document.createElement('label');
    audioLabel.innerText = 'Sound:';
    const audioSelect = document.createElement('select');
    audioSelect.dataset.setting = 'sound';
    audioSelect.id = 'jc-setting-sound';
    audioLabel.htmlFor = audioSelect.id;
    [
        { val: 'on', text: 'On' },
        { val: 'off', text: 'Off' },
    ].forEach(({ val, text }) => {
        const option = document.createElement('option');
        option.value = val;
        option.innerText = text;
        audioSelect.appendChild(option);
    });
    audioSelect.value = preferences.get('jc-sound');
    audioSelect.onchange = () => {
        const value = audioSelect.value as SoundPreference;
        preferences.set('jc-sound', value);
        getAudioManager()?.setEnabled(value === 'on');
        recordSetting('sound', value);
    };
    preferences.subscribe('jc-sound', (value) => {
        audioSelect.value = value;
        getAudioManager()?.setEnabled(value === 'on');
    });
    audioRow.appendChild(audioLabel);
    audioRow.appendChild(audioSelect);
    modal.appendChild(audioRow);

    // The Show TV tab that remains when the Island TV is hidden (H or Full view).
    const tvTabRow = document.createElement('div');
    tvTabRow.className = 'settings-row';
    const tvTabLabel = document.createElement('label');
    tvTabLabel.textContent = 'With the TV hidden:';
    const tvTabSelect = document.createElement('select');
    tvTabSelect.dataset.setting = 'tv-tab';
    tvTabSelect.id = 'jc-setting-tv-tab';
    tvTabLabel.htmlFor = tvTabSelect.id;
    tvTabSelect.append(
        new Option('Keep a “Show TV” tab', 'shown'),
        new Option('Picture only (H brings the TV back)', 'hidden'),
    );
    const initialTvTab = preferences.get('jc-tv-tab');
    tvTabSelect.value = initialTvTab;
    uiState.setTvTab(initialTvTab);
    tvTabSelect.onchange = () => {
        const value = tvTabSelect.value as TvTabVisibility;
        preferences.set('jc-tv-tab', value);
        uiState.setTvTab(value);
        recordSetting('tv-tab', value);
    };
    uiState.on('tvTab', (value) => {
        tvTabSelect.value = value;
    });
    preferences.subscribe('jc-tv-tab', (value) => {
        tvTabSelect.value = value;
        uiState.setTvTab(value);
    });
    tvTabRow.append(tvTabLabel, tvTabSelect);
    modal.appendChild(tvTabRow);

    // Moving Clouds Toggle
    const cloudsRow = document.createElement('div');
    cloudsRow.className = 'settings-row';
    const cloudsLabel = document.createElement('label');
    cloudsLabel.innerText = 'Moving Clouds:';
    const cloudsSelect = document.createElement('select');
    cloudsSelect.dataset.setting = 'clouds';
    cloudsSelect.id = 'jc-setting-clouds';
    cloudsLabel.htmlFor = cloudsSelect.id;
    [
        { val: 'on', text: 'Drifting' },
        { val: 'off', text: 'Static (Original)' },
    ].forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.val;
        opt.innerText = o.text;
        cloudsSelect.appendChild(opt);
    });
    cloudsSelect.value = preferences.get('jc-clouds');
    cloudsSelect.onchange = () => {
        const value = cloudsSelect.value as TogglePreference;
        preferences.set('jc-clouds', value);
        recordSetting('clouds', value);
    };
    cloudsRow.appendChild(cloudsLabel);
    cloudsRow.appendChild(cloudsSelect);
    modal.appendChild(cloudsRow);

    // Animated Waves Toggle
    const wavesRow = document.createElement('div');
    wavesRow.className = 'settings-row';
    const wavesLabel = document.createElement('label');
    wavesLabel.innerText = 'Animated Waves:';
    const wavesSelect = document.createElement('select');
    wavesSelect.dataset.setting = 'waves';
    wavesSelect.id = 'jc-setting-waves';
    wavesLabel.htmlFor = wavesSelect.id;
    [
        { val: 'on', text: 'Rolling (Original)' },
        { val: 'off', text: 'Static' },
    ].forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.val;
        opt.innerText = o.text;
        wavesSelect.appendChild(opt);
    });
    wavesSelect.value = preferences.get('jc-waves');
    wavesSelect.onchange = () => {
        const value = wavesSelect.value as TogglePreference;
        preferences.set('jc-waves', value);
        recordSetting('waves', value);
    };
    wavesRow.appendChild(wavesLabel);
    wavesRow.appendChild(wavesSelect);
    modal.appendChild(wavesRow);

    // Time of Day
    const timeRow = document.createElement('div');
    timeRow.className = 'settings-row';
    const timeLabel = document.createElement('label');
    timeLabel.innerText = 'Time of Day:';
    const timeSelect = document.createElement('select');
    timeSelect.dataset.setting = 'time';
    timeSelect.id = 'jc-setting-time';
    timeLabel.htmlFor = timeSelect.id;
    [
        { val: 'original', text: 'Sequence Clock (Original)' },
        { val: 'local', text: 'Live Local Clock' },
    ].forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.val;
        opt.innerText = o.text;
        timeSelect.appendChild(opt);
    });
    timeSelect.value = preferences.get('jc-time');
    timeSelect.onchange = () => {
        const value = timeSelect.value as TimeModePreference;
        preferences.set('jc-time', value);
        recordSetting('time', value);
    };
    preferences.subscribe('jc-time', (value) => {
        timeSelect.value = value;
    });
    timeRow.appendChild(timeLabel);
    timeRow.appendChild(timeSelect);
    modal.appendChild(timeRow);

    // Start Time: the original settings dialog's HHMM "Start Time" (FUN_1008_12f7),
    // half-hour steps, default 09:00. The story clock counts half hours from it, so
    // it sets when the night sky falls and which gags can appear. The controller
    // reads it when it plans the next batch, as the original does per New Scene.
    const startRow = document.createElement('div');
    startRow.className = 'settings-row';
    const startLabel = document.createElement('span');
    startLabel.id = 'settings-start-time-label';
    startLabel.innerText = 'Story clock offset (Start Time):';
    const startControls = document.createElement('span');
    startControls.className = 'settings-start-time';
    startControls.setAttribute('role', 'group');
    startControls.setAttribute('aria-labelledby', 'settings-start-time-label');
    const startValue = document.createElement('output');
    startValue.dataset.setting = 'start-time';
    startValue.setAttribute('aria-live', 'polite');
    const startButton = (setting: string, text: string, label: string): HTMLButtonElement => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.setting = setting;
        button.textContent = text;
        button.setAttribute('aria-label', label);
        button.setAttribute('aria-describedby', 'settings-start-time-help');
        return button;
    };
    const earlierBtn = startButton('start-time-earlier', '−30', 'Start time 30 minutes earlier');
    const laterBtn = startButton('start-time-later', '+30', 'Start time 30 minutes later');
    const resetStartBtn = startButton('start-time-reset', 'Reset', 'Reset start time to 09:00');
    let startTime = preferences.get('jc-start-time-hhmm');
    const renderStartTime = (): void => {
        startValue.textContent = formatStartTime(startTime);
        resetStartBtn.disabled = startTime === DEFAULT_START_TIME;
    };
    const setStartTime = (value: number): void => {
        preferences.set('jc-start-time-hhmm', value);
        startTime = preferences.get('jc-start-time-hhmm');
        renderStartTime();
        recordSetting('start-time', formatStartTime(startTime));
    };
    preferences.subscribe('jc-start-time-hhmm', (next) => {
        startTime = next;
        renderStartTime();
    });
    earlierBtn.onclick = () => setStartTime(stepStartTime(startTime, -1));
    laterBtn.onclick = () => setStartTime(stepStartTime(startTime, 1));
    resetStartBtn.onclick = () => {
        setStartTime(DEFAULT_START_TIME);
        // The disabled Reset button would drop focus to the page; keep it in the row.
        laterBtn.focus();
    };
    renderStartTime();
    startControls.append(earlierBtn, startValue, laterBtn, resetStartBtn);
    startRow.appendChild(startLabel);
    startRow.appendChild(startControls);
    modal.appendChild(startRow);
    const startHelp = document.createElement('p');
    startHelp.id = 'settings-start-time-help';
    startHelp.className = 'settings-help';
    startHelp.textContent =
        'This offsets the repeating 8-hour story clock; it does not set the current hour. ' +
        'Night falls 6 hours after this time, for 2 hours, every 8 hours. Also changes which gags can appear. ' +
        'Applies from the next visit. Live Local Clock changes only the sky immediately (night before 06:00 or from 18:00). ' +
        'Explicit timeline playback temporarily overrides both clocks; scene requirements still apply.';
    modal.appendChild(startHelp);

    const debugRow = document.createElement('div');
    debugRow.className = 'settings-row';
    const debugLabel = document.createElement('label');
    debugLabel.innerText = 'Diagnostics:';
    const debugControls = document.createElement('span');
    debugControls.className = 'settings-inline';
    const debugSelect = document.createElement('select');
    debugSelect.id = 'jc-setting-diagnostics';
    debugLabel.htmlFor = debugSelect.id;
    [
        { val: 'off', text: 'Off' },
        { val: 'on', text: 'On' },
        { val: 'verbose', text: 'Verbose' },
    ].forEach(({ val, text }) => {
        const option = document.createElement('option');
        option.value = val;
        option.innerText = text;
        debugSelect.appendChild(option);
    });
    debugSelect.value = diagnostics.mode;
    debugSelect.onchange = () => {
        const mode = debugSelect.value as DiagnosticsMode;
        diagnostics.setMode(mode);
        recordSetting('diagnostics', mode);
    };
    const debugBtn = document.createElement('button');
    debugBtn.innerText = 'Panel (D)';
    debugBtn.onclick = () => {
        if (!diagnostics.enabled) diagnostics.setMode('on');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
    };
    debugControls.appendChild(debugSelect);
    debugControls.appendChild(debugBtn);
    debugRow.appendChild(debugLabel);
    debugRow.appendChild(debugControls);
    modal.appendChild(debugRow);

    const debugStatus = document.createElement('div');
    debugStatus.id = 'diagnostics-status';
    debugStatus.style.fontFamily = "'VT323', monospace";
    debugStatus.style.fontSize = '14px';
    debugStatus.style.textAlign = 'right';
    debugStatus.style.marginTop = '-10px';
    debugStatus.style.marginBottom = '15px';
    let enabledAt: Date | null = diagnostics.enabled ? new Date() : null;
    const renderDebugStatus = (): void => {
        debugStatus.innerText = enabledAt
            ? `Enabled ${enabledAt.toLocaleTimeString()}${diagnostics.verbose ? ' · verbose console' : ''}`
            : 'Diagnostics disabled';
    };
    diagnostics.subscribe((current, previous) => {
        debugSelect.value = current.mode;
        if (current.enabled && !previous.enabled) enabledAt = new Date();
        if (!current.enabled) enabledAt = null;
        renderDebugStatus();
    });
    renderDebugStatus();
    modal.appendChild(debugStatus);

    // Story: the 11-day keyframe arc (see story-controller.ts) unfolds across real
    // screensaver runs over real days, not within one sitting. Let a player see where
    // they are in it and start it over if they'd like.
    const storyRow = document.createElement('div');
    storyRow.className = 'settings-row';
    const storyLabel = document.createElement('span');
    storyLabel.innerText = 'Story:';
    const storyStatus = document.createElement('span');
    storyStatus.id = 'settings-story-status';
    const renderStoryStatus = (): void => {
        // Degrade gracefully if the injected controller doesn't expose the story-day
        // API (e.g. a limited sequence-tools object): hide the status rather than
        // throwing and taking down the whole settings init.
        if (typeof storyController?.getStoryDay !== 'function') {
            storyStatus.innerText = '';
            return;
        }
        storyStatus.innerText = `Day ${storyController.getStoryDay()} of 11`;
    };
    renderStoryStatus();
    const restartStoryBtn = document.createElement('button');
    restartStoryBtn.innerText = 'Restart story';
    restartStoryBtn.dataset.setting = 'restart-story';
    restartStoryBtn.onclick = () => {
        storyController?.resetStory?.();
        renderStoryStatus();
        recordSetting('restart-story', '1');
    };
    storyRow.appendChild(storyLabel);
    storyRow.appendChild(storyStatus);
    if (storyController) storyRow.appendChild(restartStoryBtn);
    storyRow.style.display = storyController ? '' : 'none';
    modal.appendChild(storyRow);

    const shortcuts = document.createElement('section');
    shortcuts.className = 'settings-shortcuts';
    shortcuts.setAttribute('aria-labelledby', 'settings-shortcuts-title');
    const shortcutsTitle = document.createElement('h3');
    shortcutsTitle.id = 'settings-shortcuts-title';
    shortcutsTitle.innerText = 'Deck Shortcuts';
    const shortcutGrid = document.createElement('div');
    shortcutGrid.className = 'settings-shortcut-grid';
    const shortcutItems: ReadonlyArray<readonly [readonly string[], string]> = [
        [['←', '→'], 'Previous / next scene'],
        [['↑', '↓'], 'Slower / faster'],
        [['H'], 'Show / hide Island UI'],
        [['B'], 'Hide / show the shelf · bigger TV'],
        [['S'], 'Island Options'],
        [['T'], 'Story timeline'],
        [['D'], 'Developer panel'],
        [['F'], 'Full view · screensaver only'],
        [['Space'], 'Pause / resume screensaver'],
        [['R'], 'Return to title'],
        [['Esc'], 'Close this panel'],
    ];
    shortcutItems.forEach(([keys, description]) => {
        const item = document.createElement('div');
        item.className = 'settings-shortcut';
        const keyGroup = document.createElement('span');
        keyGroup.className = 'settings-shortcut-keys';
        keys.forEach((key) => {
            const keycap = document.createElement('kbd');
            keycap.innerText = key;
            keyGroup.appendChild(keycap);
        });
        const label = document.createElement('span');
        label.innerText = description;
        item.append(keyGroup, label);
        shortcutGrid.appendChild(item);
    });
    shortcuts.append(shortcutsTitle, shortcutGrid);
    modal.appendChild(shortcuts);

    const footer = document.createElement('div');
    footer.className = 'settings-footer';

    const githubLink = document.createElement('a');
    githubLink.className = 'settings-link';
    githubLink.href = 'https://github.com/khawkins98/johnny_web';
    githubLink.target = '_blank';
    githubLink.rel = 'noopener';
    githubLink.innerText = 'Message in a Bottle (GitHub)';
    footer.appendChild(githubLink);

    const footerActions = document.createElement('div');
    footerActions.className = 'settings-footer-actions';
    const restart = (): void => {
        diagnostics.record('user-control', { control: 'return-to-title' });
        close();
        onRestart();
    };
    const returnBtn = document.createElement('button');
    returnBtn.className = 'settings-return';
    returnBtn.dataset.setting = 'restart';
    returnBtn.innerText = '↶ Return to Title';
    returnBtn.onclick = restart;
    footerActions.appendChild(returnBtn);

    const doneBtn = document.createElement('button');
    doneBtn.className = 'settings-done';
    doneBtn.innerText = 'Done';
    doneBtn.onclick = close;
    footerActions.appendChild(doneBtn);
    footer.appendChild(footerActions);
    modal.appendChild(footer);

    const disclose = (id: string, heading: string, ...children: Element[]): HTMLDetailsElement => {
        const section = document.createElement('details');
        section.id = id;
        section.className = 'island-disclosure';
        const summary = document.createElement('summary');
        summary.textContent = heading;
        section.append(summary, ...children);
        modal.insertBefore(section, footer);
        return section;
    };
    // Everyday choices first. Technical controls remain available without dominating.
    const essentials = document.createElement('section');
    essentials.setAttribute('aria-label', 'Everyday options');
    const johnnyPicture = modal.querySelector('.johnny-picture');
    if (johnnyPicture) essentials.append(johnnyPicture);
    essentials.append(audioRow, timeRow, fullscreenRow, saverRow, saverHelp, tvTabRow);
    modal.insertBefore(essentials, scaleRow);
    disclose('settings-fine-tuning', 'Picture & clock fine tuning', scaleRow, cloudsRow, wavesRow, startRow, startHelp);
    const crtDetails = modal.querySelector('.johnny-crt');
    if (crtDetails) modal.insertBefore(crtDetails, footer);
    if (storyController) disclose('settings-story-tools', 'Story tools', storyRow);
    disclose('settings-diagnostics', 'Developer diagnostics', debugRow, debugStatus);
    disclose('settings-shortcuts', 'Keyboard shortcuts', shortcuts);

    overlay.appendChild(modal);
    overlay.setAttribute('aria-hidden', 'true');
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (event) => {
        if (event.target === overlay) close();
    });

    // Keyboard shortcut 'S'
    window.addEventListener('keydown', (e) => {
        if (document.querySelector('#scene-flow-overlay[aria-hidden="false"]')) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (isTyping(e.target) && e.key !== 'Escape') return;

        if (e.key === 's' || e.key === 'S') {
            e.preventDefault();
            if (overlay.style.display === 'flex') close();
            else open();
        }
        if (e.key === 'r' || e.key === 'R') {
            e.preventDefault();
            restart();
        }
        if (e.key === 'Escape' && overlay.style.display === 'flex') {
            close();
        }
    });

    // Handle Resize
    window.addEventListener('resize', () => applyLayout());
    // Moving to a display with another pixel ratio changes the clean steps without a resize.
    const watchPixelRatio = (): void => {
        const query = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
        query?.addEventListener?.(
            'change',
            () => {
                applyLayout();
                watchPixelRatio();
            },
            { once: true },
        );
    };
    watchPixelRatio();
    uiState.on('fullView', () => applyLayout());

    // Apply initial
    syncOverlayState();
    applyLayout(savedScale);

    return {
        open,
        close,
        restart,
        cyclePicturePreset: () => crt.cyclePreset?.() ?? '',
        openPicture: () => {
            open();
            crt.openPicture?.();
        },
        refreshLayout: () => {
            syncOverlayState();
            applyLayout();
        },
    };
}

/** Top of an element where it rests, ignoring any vertical slide still in progress. */
function restingTop(element: Element): number {
    const top = element.getBoundingClientRect().top;
    const shift = /^matrix\((?:[^,]+,){5}\s*([^)]+)\)$/.exec(getComputedStyle(element).transform || '')?.[1];
    return top - (Number(shift) || 0);
}

function applyScaling(mode: string, fullView: boolean): void {
    const root = document.getElementById('root');
    if (!root) return;

    const width = 640;
    const height = 480;
    const dpr = window.devicePixelRatio || 1;
    let automatic = mode === 'auto';
    let smoothScale = 0; // Uniform scale of a picture the browser would otherwise filter smoothly.
    // TV-off and Full view choose the size themselves, whatever size is saved for the cabinet,
    // so they are as free as Automatic to resample evenly.
    if (document.getElementById('enhanced-hud')?.classList.contains('is-hidden')) {
        mode = 'half-step';
        automatic = true;
    }
    if (fullView) {
        mode = 'freeform';
        automatic = true;
    }
    const splash = Boolean(document.getElementById('start-overlay')?.classList.contains('visible'));
    const deck = splash
        ? document.getElementById('start-actions')
        : document.body.classList.contains('jc-deck-visible')
          ? document.getElementById('jc-deck')
          : null;
    const cabinet = splash
        ? document.getElementById('start-cabinet')
        : deck
          ? document.getElementById('jc-cabinet')
          : null;
    // A receded shelf slides and peeks with a transform; the cabinet follows the mode, not the motion.
    const receded = !splash && document.body.classList.contains('jc-shelf-receded');
    const deckTop = deck ? shelfTopFor(window.innerHeight, restingTop(deck), receded) : 0;
    if (deck) document.body.style.setProperty('--jc-deck-top', `${deckTop}px`);
    const bottom = deck ? window.innerHeight - deckTop + 12 : 0;
    const titleCanvas = splash ? (document.getElementById('start-title-picture') as HTMLCanvasElement | null) : null;
    const minimumPicture = titleCanvas ? { width: titleCanvas.width * 0.5, height: titleCanvas.height * 0.5 } : null;
    const layout = cabinet
        ? islandLayout(window.innerWidth, window.innerHeight, deckTop + (splash ? 12 : 0), minimumPicture)
        : null;
    if (layout) {
        const hud = splash ? document.body : document.getElementById('enhanced-hud');
        for (const key of ['left', 'top', 'width', 'height'] as const) {
            hud?.style.setProperty(`--cabinet-${key}`, `${layout[key]}px`);
        }
    }
    const vw = Math.max(1, layout?.picture.width ?? window.innerWidth);
    const vh = Math.max(1, layout?.picture.height ?? window.innerHeight - bottom);
    // Automatic: a CRT look reconstructs the picture at any size, so fill the opening. Without one,
    // take the whole-device-pixel step when it is nearly as large; otherwise fit smoothly at 4:3.
    if (mode === 'auto') {
        mode = crtActive ? 'stretch' : prefersDeviceStep(vw, vh, dpr, width, height) ? 'integer' : 'freeform';
    }
    const centerX = layout ? layout.picture.left + vw / 2 : vw / 2;
    const centerY = layout ? layout.picture.top + vh / 2 : vh / 2;

    // A source-pixel title canvas avoids baking one fractional scale into another.
    if (splash && layout) {
        const title = document.getElementById('start-title-picture') as HTMLCanvasElement | null;
        if (title?.width && title?.height) {
            const chosen = titleScale(vw, vh, title.width, title.height);
            title.style.width = `${title.width * chosen}px`;
            title.style.height = `${title.height * chosen}px`;
            const titleTarget = title.closest('button') || title;
            titleTarget.style.left = `${centerX - (title.width * chosen) / 2}px`;
            titleTarget.style.top = `${centerY - (title.height * chosen) / 2}px`;
            title.dataset.scale = String(chosen);
        }
        mode = 'freeform';
    }

    // Reset basics
    root.style.transform = 'none';
    root.style.width = '640px';
    root.style.height = '480px';
    root.style.top = deck ? `${centerY}px` : '50%';
    root.style.left = deck ? `${centerX}px` : '50%';
    root.style.marginTop = '-240px';
    root.style.marginLeft = '-320px';
    root.style.imageRendering = 'auto';

    Array.from(root.getElementsByTagName('canvas')).forEach((c) => {
        c.style.imageRendering = 'auto';
        c.style.width = '640px';
        c.style.height = '480px';
    });

    if (mode === 'native' || mode === 'integer' || mode === 'half-step') {
        const fit = Math.min(vw / width, vh / height);
        let scale: number;
        if (mode === 'native') {
            // Keep the native picture within the physical cabinet on small windows.
            scale = layout ? Math.min(1, fit) : 1;
            if (layout) root.style.transform = `scale(${scale})`;
        } else {
            // Integer counts device pixels, so DPR 2 gains a clean 1.5× stop and DPR 1.25 avoids uneven blocks.
            scale =
                mode === 'half-step'
                    ? fit < 0.5
                        ? fit
                        : halfStepScale(vw, vh, width, height)
                    : deviceStepScale(vw, vh, dpr, width, height);
            root.style.transform = `scale(${scale})`;
        }
        // Nearest-neighbour is only even at whole device multiples; other sizes stay smooth.
        if (isDeviceSharp(scale, dpr)) {
            // Native at one device pixel per source pixel needs no filter, only whole-pixel placement.
            if (mode !== 'native' || dpr > 1) {
                root.style.imageRendering = 'pixelated';
                Array.from(root.getElementsByTagName('canvas')).forEach((c) => {
                    c.style.imageRendering = 'pixelated';
                });
            }
            root.style.marginLeft = `${-320 + deviceSnapOffset(centerX - 320 * scale, dpr)}px`;
            root.style.marginTop = `${-240 + deviceSnapOffset(centerY - 240 * scale, dpr)}px`;
        } else smoothScale = scale;
    } else if (mode === 'freeform') {
        const scale = Math.min(vw / width, vh / height);
        root.style.transform = `scale(${scale})`;
        smoothScale = scale;
    } else if (mode === 'stretch') {
        root.style.width = deck ? `${vw}px` : '100vw';
        root.style.height = deck ? `${vh}px` : '100vh';
        root.style.top = layout ? `${layout.picture.top}px` : '0';
        root.style.left = layout ? `${layout.picture.left}px` : '0';
        root.style.marginTop = '0';
        root.style.marginLeft = '0';
        Array.from(root.getElementsByTagName('canvas')).forEach((c) => {
            c.style.width = '100%';
            c.style.height = '100%';
        });
    }
    // With enough device pixels per source pixel, even GPU resampling beats the browser's blur.
    // Smaller pictures gain nothing from it, so they keep the browser's fit and no GPU canvas.
    // An explicitly chosen cabinet size is left exactly as the browser draws it.
    requestResample(automatic && !crtActive && !splash && smoothScale * dpr >= RESAMPLE_MIN_DEVICE_PIXELS);
}
