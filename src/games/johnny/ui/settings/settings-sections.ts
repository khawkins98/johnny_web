import { setupCrtSettings } from '../crt/settings.ts';
import type { CrtPresentationController } from '../crt/presentation.ts';
import { saverLinkFor } from '../saver-mode.ts';
import { DEFAULT_START_TIME, formatStartTime, stepStartTime } from '../../start-time.ts';
import type {
    PreferencesStore,
    ScaleMode,
    SoundPreference,
    TimeModePreference,
    TogglePreference,
} from '../../state/preferences-store.ts';
import type { JohnnyUIState, TvTabVisibility } from '../../state/ui-events.ts';
import { diagnostics, type DiagnosticsMode } from '../../../../dgds/hosts/browser-diagnostics.ts';
import type { BrowserAudioManager } from '../../../../dgds/hosts/browser-audio-manager.ts';

export interface SettingsStoryController {
    getStoryDay?: () => number;
    resetStory?: () => number;
}

export interface SettingsSectionsOptions {
    getAudioManager: () => BrowserAudioManager | null;
    storyController: SettingsStoryController | null;
    preferences: PreferencesStore;
    uiState: JohnnyUIState;
    onClose: () => void;
    onRestart: () => void;
    onOpenDebugPanel?: () => void;
    onScaleChange: (mode: ScaleMode) => void;
    onCrtActiveChange: (active: boolean) => void;
}

export interface SettingsSectionsHandle {
    crt: CrtPresentationController;
    syncOnOpen: () => void;
    destroy: () => void;
}

export function buildSettingsSections(
    modal: HTMLElement,
    {
        getAudioManager,
        storyController,
        preferences,
        uiState,
        onClose,
        onRestart,
        onOpenDebugPanel,
        onScaleChange,
        onCrtActiveChange,
    }: SettingsSectionsOptions,
): SettingsSectionsHandle {
    const cleanups: Array<() => void> = [];
    const recordSetting = (setting: string, value: string | boolean): void => {
        diagnostics.record('user-control', { control: 'setting', setting, value });
    };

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
    scaleSelect.value = preferences.get('jc-scale-mode');
    scaleSelect.onchange = () => {
        const mode = scaleSelect.value as ScaleMode;
        preferences.set('jc-scale-mode', mode);
        onScaleChange(mode);
        recordSetting('scale', mode);
    };
    scaleRow.appendChild(scaleLabel);
    scaleRow.appendChild(scaleSelect);
    modal.appendChild(scaleRow);

    const crt = setupCrtSettings(modal, {
        preferences,
        onActiveChange: onCrtActiveChange,
    });
    cleanups.push(() => crt.dispose());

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
        onClose();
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
    saverRow.className = 'settings-row';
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
    cleanups.push(
        preferences.subscribe('jc-sound', (value) => {
            audioSelect.value = value;
            getAudioManager()?.setEnabled(value === 'on');
        }),
    );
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
    cleanups.push(
        uiState.on('tvTab', (value) => {
            tvTabSelect.value = value;
        }),
        preferences.subscribe('jc-tv-tab', (value) => {
            tvTabSelect.value = value;
            uiState.setTvTab(value);
        }),
    );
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
    cleanups.push(
        preferences.subscribe('jc-time', (value) => {
            timeSelect.value = value;
        }),
    );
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
    cleanups.push(
        preferences.subscribe('jc-start-time-hhmm', (next) => {
            startTime = next;
            renderStartTime();
        }),
    );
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
        onOpenDebugPanel?.();
    };
    debugControls.appendChild(debugSelect);
    debugControls.appendChild(debugBtn);
    debugRow.appendChild(debugLabel);
    debugRow.appendChild(debugControls);
    modal.appendChild(debugRow);

    const debugStatus = document.createElement('div');
    debugStatus.id = 'diagnostics-status';
    let enabledAt: Date | null = diagnostics.enabled ? new Date() : null;
    const renderDebugStatus = (): void => {
        debugStatus.innerText = enabledAt
            ? `Enabled ${enabledAt.toLocaleTimeString()}${diagnostics.verbose ? ' · verbose console' : ''}`
            : 'Diagnostics disabled';
    };
    cleanups.push(
        diagnostics.subscribe((current, previous) => {
            debugSelect.value = current.mode;
            if (current.enabled && !previous.enabled) enabledAt = new Date();
            if (!current.enabled) enabledAt = null;
            renderDebugStatus();
        }),
    );
    renderDebugStatus();
    modal.appendChild(debugStatus);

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
    const returnBtn = document.createElement('button');
    returnBtn.className = 'settings-return';
    returnBtn.dataset.setting = 'restart';
    returnBtn.innerText = '↶ Return to Title';
    returnBtn.onclick = onRestart;
    footerActions.appendChild(returnBtn);

    const doneBtn = document.createElement('button');
    doneBtn.className = 'settings-done';
    doneBtn.innerText = 'Done';
    doneBtn.onclick = onClose;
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

    // Story: the 11-day keyframe arc (see story-controller.ts) unfolds across real
    // screensaver runs over real days, not within one sitting. Let a player see where
    // they are in it and start it over if they'd like.
    if (storyController) {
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
            if (typeof storyController.getStoryDay !== 'function') {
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
            storyController.resetStory?.();
            renderStoryStatus();
            recordSetting('restart-story', '1');
        };
        storyRow.append(storyLabel, storyStatus, restartStoryBtn);
        disclose('settings-story-tools', 'Story tools', storyRow);
    }

    disclose('settings-diagnostics', 'Developer diagnostics', debugRow, debugStatus);
    disclose('settings-shortcuts', 'Keyboard shortcuts', shortcuts);

    return {
        crt,
        syncOnOpen: () => {
            renderFullscreen();
            startTime = preferences.get('jc-start-time-hhmm');
            renderStartTime();
            timeSelect.value = preferences.get('jc-time');
        },
        destroy: () => {
            for (const cleanup of cleanups) cleanup();
            cleanups.length = 0;
        },
    };
}
