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

interface SettingsSectionsOptions {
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

interface SettingsSectionsHandle {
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
    const createSelectRow = <T extends string>({
        id,
        label,
        options,
        setting,
        value,
        onChange,
        extra,
        useTextContent = false,
    }: {
        id: string;
        label: string;
        options: ReadonlyArray<readonly [T, string]>;
        setting?: string;
        value: T;
        onChange: (next: T) => void;
        extra?: HTMLElement;
        useTextContent?: boolean;
    }): { row: HTMLDivElement; select: HTMLSelectElement } => {
        const row = document.createElement('div');
        row.className = 'settings-row';
        const labelEl = document.createElement('label');
        if (useTextContent) labelEl.textContent = label;
        else labelEl.innerText = label;
        const select = document.createElement('select');
        if (setting) select.dataset.setting = setting;
        select.id = id;
        labelEl.htmlFor = id;
        for (const [val, text] of options) {
            const option = document.createElement('option');
            option.value = val;
            if (useTextContent) option.textContent = text;
            else option.innerText = text;
            select.appendChild(option);
        }
        select.value = value;
        select.onchange = () => onChange(select.value as T);
        if (extra) {
            const controls = document.createElement('span');
            controls.className = 'settings-inline';
            controls.append(select, extra);
            row.append(labelEl, controls);
        } else {
            row.append(labelEl, select);
        }
        return { row, select };
    };

    // Scaling
    const { row: scaleRow } = createSelectRow<ScaleMode>({
        id: 'jc-setting-scale',
        label: 'Picture size:',
        setting: 'scale',
        options: [
            ['auto', 'Automatic'],
            ['native', 'Native size (1×)'],
            ['integer', 'Whole-pixel steps'],
            ['freeform', 'Fit to TV'],
            ['stretch', 'Stretch to fill'],
        ],
        value: preferences.get('jc-scale-mode'),
        onChange: (mode) => {
            preferences.set('jc-scale-mode', mode);
            onScaleChange(mode);
            recordSetting('scale', mode);
        },
    });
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
    const { row: audioRow, select: audioSelect } = createSelectRow<SoundPreference>({
        id: 'jc-setting-sound',
        label: 'Sound:',
        setting: 'sound',
        options: [
            ['on', 'On'],
            ['off', 'Off'],
        ],
        value: preferences.get('jc-sound'),
        onChange: (value) => {
            preferences.set('jc-sound', value);
            getAudioManager()?.setEnabled(value === 'on');
            recordSetting('sound', value);
        },
    });
    cleanups.push(
        preferences.subscribe('jc-sound', (value) => {
            audioSelect.value = value;
            getAudioManager()?.setEnabled(value === 'on');
        }),
    );
    modal.appendChild(audioRow);

    // The Show TV tab that remains when the Island TV is hidden (H or Full view).
    const initialTvTab = preferences.get('jc-tv-tab');
    const { row: tvTabRow, select: tvTabSelect } = createSelectRow<TvTabVisibility>({
        id: 'jc-setting-tv-tab',
        label: 'With the TV hidden:',
        setting: 'tv-tab',
        options: [
            ['shown', 'Keep a “Show TV” tab'],
            ['hidden', 'Picture only (H brings the TV back)'],
        ],
        value: initialTvTab,
        useTextContent: true,
        onChange: (value) => {
            preferences.set('jc-tv-tab', value);
            uiState.setTvTab(value);
            recordSetting('tv-tab', value);
        },
    });
    uiState.setTvTab(initialTvTab);
    cleanups.push(
        uiState.on('tvTab', (value) => {
            tvTabSelect.value = value;
        }),
        preferences.subscribe('jc-tv-tab', (value) => {
            tvTabSelect.value = value;
            uiState.setTvTab(value);
        }),
    );
    modal.appendChild(tvTabRow);

    // Moving Clouds Toggle
    const { row: cloudsRow } = createSelectRow<TogglePreference>({
        id: 'jc-setting-clouds',
        label: 'Moving Clouds:',
        setting: 'clouds',
        options: [
            ['on', 'Drifting'],
            ['off', 'Static (Original)'],
        ],
        value: preferences.get('jc-clouds'),
        onChange: (value) => {
            preferences.set('jc-clouds', value);
            recordSetting('clouds', value);
        },
    });
    modal.appendChild(cloudsRow);

    // Animated Waves Toggle
    const { row: wavesRow } = createSelectRow<TogglePreference>({
        id: 'jc-setting-waves',
        label: 'Animated Waves:',
        setting: 'waves',
        options: [
            ['on', 'Rolling (Original)'],
            ['off', 'Static'],
        ],
        value: preferences.get('jc-waves'),
        onChange: (value) => {
            preferences.set('jc-waves', value);
            recordSetting('waves', value);
        },
    });
    modal.appendChild(wavesRow);

    // Time of Day
    const { row: timeRow, select: timeSelect } = createSelectRow<TimeModePreference>({
        id: 'jc-setting-time',
        label: 'Time of Day:',
        setting: 'time',
        options: [
            ['original', 'Sequence Clock (Original)'],
            ['local', 'Live Local Clock'],
        ],
        value: preferences.get('jc-time'),
        onChange: (value) => {
            preferences.set('jc-time', value);
            recordSetting('time', value);
        },
    });
    cleanups.push(
        preferences.subscribe('jc-time', (value) => {
            timeSelect.value = value;
        }),
    );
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

    const debugBtn = document.createElement('button');
    debugBtn.innerText = 'Panel (D)';
    debugBtn.onclick = () => {
        if (!diagnostics.enabled) diagnostics.setMode('on');
        onOpenDebugPanel?.();
    };
    const { row: debugRow, select: debugSelect } = createSelectRow<DiagnosticsMode>({
        id: 'jc-setting-diagnostics',
        label: 'Diagnostics:',
        options: [
            ['off', 'Off'],
            ['on', 'On'],
            ['verbose', 'Verbose'],
        ],
        value: diagnostics.mode,
        onChange: (mode) => {
            diagnostics.setMode(mode);
            recordSetting('diagnostics', mode);
        },
        extra: debugBtn,
    });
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
    let syncStoryStatus = (): void => {};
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
        syncStoryStatus = renderStoryStatus;
        cleanups.push(preferences.subscribe('jc-story-day', () => renderStoryStatus()));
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
            syncStoryStatus();
        },
        destroy: () => {
            for (const cleanup of cleanups) cleanup();
            cleanups.length = 0;
        },
    };
}
