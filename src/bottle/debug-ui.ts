import './debug-ui.css';
import { __DEBUG__ } from '../dgds/hosts/browser-process.ts';
import { diagnostics, type DiagnosticsMode } from '../dgds/hosts/browser-diagnostics.ts';
import { browserLogger, type BrowserLogSource } from '../dgds/hosts/browser-logger.ts';
import { applicationInfo } from '../dgds/hosts/browser-session-info.ts';
import { isTextInput } from '../dgds/hosts/dom-input.ts';
import { createMemoryStorage } from '../dgds/utils/memory-storage.ts';
import type { ResourceProvider } from '../dgds/resource-provider.ts';
import { createDebugConsole } from './debug-console.ts';
import { attachDebugPanelDrag } from './debug-drag.ts';
import { mountDebugRunControls } from './debug-run-controls.ts';
import type {
    BottleSessionController,
    BottleStorageAdapter,
    StorySequenceApi,
    StorySequenceSelection,
    StorySequenceStatus,
} from './game-package.ts';

interface DebugThemeOption {
    value: string;
    label: string;
}

export interface DebugThemeConfig {
    storageKey: string;
    label?: string;
    options: readonly DebugThemeOption[];
}

export interface DebugUIHandle {
    open: () => void;
    close: () => void;
    toggle: () => void;
    destroy: () => void;
}

export interface SetupDebugUIOptions {
    themes?: DebugThemeConfig | null;
    sequenceTools?: StorySequenceApi | null;
    resourceProvider?: ResourceProvider | null;
    storage?: BottleStorageAdapter | null;
    onStageHashChange?: ((hash: string) => void) | null;
    initialStageHash?: string;
    dayCount?: number;
    scriptExtensions?: readonly string[];
    debugStoryDayKey?: string;
    session?: BottleSessionController<StorySequenceSelection> | null;
    onDebugAdapterReady?: ((adapter: typeof __DEBUG__) => void) | null;
    logSource?: BrowserLogSource | null;
}

export function setupDebugUI({
    themes = null,
    sequenceTools = null,
    resourceProvider = null,
    storage = null,
    onStageHashChange = null,
    initialStageHash,
    dayCount,
    scriptExtensions,
    debugStoryDayKey = 'bottle-debug-story-day',
    session = null,
    onDebugAdapterReady = null,
    logSource,
}: SetupDebugUIOptions = {}): DebugUIHandle {
    onDebugAdapterReady?.(__DEBUG__);
    const resolvedStorage = storage ?? createMemoryStorage();
    const resolvedLogSource = logSource === undefined ? browserLogger : logSource;
    const stageHash = initialStageHash ?? (typeof window !== 'undefined' ? window.location.hash : '');

    const container = document.createElement('div');
    container.id = 'debug-menu';
    container.classList.toggle('has-sequence-tools', Boolean(sequenceTools));
    container.setAttribute('aria-hidden', 'true');

    let isOpen = false;
    let destroyed = false;

    const title = document.createElement('div');
    title.className = 'debug-menu-title';

    const titleText = document.createElement('span');
    titleText.textContent = '⎈ Developer Tools';
    const buildBadge = document.createElement('span');
    buildBadge.dataset.debugStatus = 'build';
    buildBadge.textContent = `Build ${applicationInfo.build}`;
    buildBadge.title = `Bottle DGDS ${applicationInfo.version}, build ${applicationInfo.build}`;
    title.appendChild(titleText);
    title.appendChild(buildBadge);
    container.appendChild(title);

    const drag = attachDebugPanelDrag(container, title, () => destroyed);

    const runControls = mountDebugRunControls({
        container,
        sequenceTools,
        resourceProvider,
        storage: resolvedStorage,
        onStageHashChange,
        stageHash,
        dayCount,
        scriptExtensions,
        debugStoryDayKey,
        session,
        isDestroyed: () => destroyed,
    });

    // Keep traceBtn as a direct child of #debug-menu (`#debug-menu > button.debug-control`).
    const traceBtn = document.createElement('button');
    traceBtn.textContent = 'Download JSONL Trace';
    traceBtn.className = 'debug-control';
    traceBtn.addEventListener('click', async () => {
        try {
            diagnostics.record('user-control', { control: 'download-trace' });
            const result = await __DEBUG__.saveTrace();
            browserLogger.log(`DGDS trace downloaded as ${result.filename}`);
        } catch (error) {
            browserLogger.error((error as Error).message);
        }
    });
    container.appendChild(traceBtn);

    const diagnosticsModeRow = document.createElement('label');
    diagnosticsModeRow.className = 'debug-field-row';
    const diagnosticsModeLabel = document.createElement('span');
    diagnosticsModeLabel.textContent = 'Console detail';
    const diagnosticsModeSelect = document.createElement('select');
    diagnosticsModeSelect.dataset.debugControl = 'diagnostics-mode';
    diagnosticsModeSelect.className = 'debug-control debug-diagnostics-select';
    for (const [value, label] of [
        ['on', 'Standard logs'],
        ['verbose', 'Verbose logs'],
    ] as const) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        diagnosticsModeSelect.appendChild(option);
    }
    diagnosticsModeSelect.value = diagnostics.verbose ? 'verbose' : 'on';
    diagnosticsModeSelect.addEventListener('change', () =>
        diagnostics.setMode(diagnosticsModeSelect.value as DiagnosticsMode),
    );
    diagnosticsModeRow.appendChild(diagnosticsModeLabel);
    diagnosticsModeRow.appendChild(diagnosticsModeSelect);
    container.appendChild(diagnosticsModeRow);

    // Day/Night Toggle
    const timeRow = document.createElement('div');
    timeRow.className = 'debug-inline-row';

    const timeLabel = document.createElement('label');
    timeLabel.textContent = 'Night Mode: ';
    timeLabel.className = 'debug-checkbox-label';

    const timeCheckbox = document.createElement('input');
    timeCheckbox.type = 'checkbox';
    timeCheckbox.dataset.debugControl = 'night-mode';
    timeCheckbox.addEventListener('change', (e) => {
        __DEBUG__.setNightMode((e.target as HTMLInputElement).checked);
    });

    const syncNightCheckbox = (status?: StorySequenceStatus | null, preferRuntimeState = true): void => {
        const state = __DEBUG__.getState();
        if (preferRuntimeState && state && (state.titleState?.night !== undefined || state.isNightMode !== undefined)) {
            timeCheckbox.checked = state.titleState?.night ?? state.isNightMode === true;
            return;
        }
        if (typeof status?.night === 'boolean') {
            timeCheckbox.checked = status.night;
            return;
        }
        if (state) timeCheckbox.checked = state.titleState?.night ?? state.isNightMode === true;
    };

    const unsubscribeNightStatus =
        sequenceTools?.subscribeStatus?.((nextStatus) => {
            if (destroyed) return;
            const status = nextStatus !== undefined ? nextStatus : sequenceTools.status?.();
            syncNightCheckbox(status, nextStatus === undefined);
        }) ?? null;

    timeLabel.prepend(timeCheckbox);
    timeLabel.title = 'Override day/night for the currently playing sequence.';
    timeRow.appendChild(timeLabel);
    container.appendChild(timeRow);

    if (themes?.storageKey && Array.isArray(themes.options)) {
        const themeRow = document.createElement('label');
        themeRow.className = 'debug-inline-row';
        themeRow.textContent = `${themes.label || 'Theme'}: `;

        const themeSelect = document.createElement('select');
        themeSelect.className = 'debug-control debug-control--grow';
        for (const theme of themes.options) {
            const option = document.createElement('option');
            option.value = theme.value;
            option.textContent = theme.label;
            themeSelect.appendChild(option);
        }
        let initialTheme = themes.options[0]?.value || '';
        try {
            initialTheme = resolvedStorage.getItem(themes.storageKey) || initialTheme;
        } catch {
            // Default theme remains active if storage read fails.
        }
        themeSelect.value = initialTheme;
        themeSelect.addEventListener('change', () => {
            try {
                resolvedStorage.setItem(themes.storageKey, themeSelect.value);
            } catch {
                // Ignore storage write failure.
            }
            __DEBUG__.refreshBackground();
        });
        themeRow.appendChild(themeSelect);
        container.appendChild(themeRow);
    }

    const debugConsole = createDebugConsole({
        logSource: resolvedLogSource,
        isDestroyed: () => destroyed,
    });
    container.appendChild(debugConsole.element);

    const unsubscribeDiagnostics = diagnostics.subscribe((current) => {
        diagnosticsModeSelect.value = current.verbose ? 'verbose' : 'on';
        if (current.console) debugConsole.syncBufferedLogs();
    });

    const open = (): void => {
        if (destroyed) return;
        if (!diagnostics.enabled) diagnostics.setMode('on');
        if (!isOpen) {
            isOpen = true;
            container.classList.add('is-open');
            container.setAttribute('aria-hidden', 'false');
            // Native CSS resize grows from the bottom-right. Convert the
            // initial right anchor to a stable left coordinate so dragging
            // horizontally follows the pointer instead of moving opposite it.
            drag.anchorToLeft();
        }
        runControls.populate();
        syncNightCheckbox(sequenceTools?.status?.(), true);
        debugConsole.syncBufferedLogs();
    };

    const close = (): void => {
        if (destroyed || !isOpen) return;
        isOpen = false;
        drag.cancel();
        container.classList.remove('is-open');
        container.setAttribute('aria-hidden', 'true');
    };

    const hasOpenModalDialog = (): boolean => {
        if (container.inert) return true;
        const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
        for (const dialog of dialogs) {
            if (dialog.closest('[aria-hidden="true"], [hidden], [inert]')) continue;
            return true;
        }
        return false;
    };

    const toggle = (): void => {
        if (destroyed) return;
        if (isOpen) close();
        else if (!hasOpenModalDialog()) open();
    };

    const onKeydown = (e: KeyboardEvent): void => {
        if (destroyed || e.repeat) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (isTextInput(e.target)) return;
        if (e.key === 'd' || e.key === 'D') {
            toggle();
        }
    };

    window.addEventListener('keydown', onKeydown);
    document.body.appendChild(container);

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        isOpen = false;
        drag.destroy();
        window.removeEventListener('keydown', onKeydown);
        runControls.destroy();
        unsubscribeNightStatus?.();
        unsubscribeDiagnostics();
        debugConsole.destroy();
        container.remove();
    };

    return {
        open,
        close,
        toggle,
        destroy,
    };
}
