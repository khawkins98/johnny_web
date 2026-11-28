import './debug-ui.css';
import { __DEBUG__, stopProcess } from '../dgds/hosts/browser-process.ts';
import { diagnostics, type DiagnosticsMode } from '../dgds/hosts/browser-diagnostics.ts';
import { browserLogger, type BrowserLogEntry, type BrowserLogSource } from '../dgds/hosts/browser-logger.ts';
import { applicationInfo } from '../dgds/hosts/browser-session-info.ts';
import { isTextInput } from '../dgds/hosts/dom-input.ts';
import { formatLogArg } from '../dgds/scripting/log.ts';
import { formatDebugStageHash, parseDebugStageHash } from './debug-stage-link.ts';
import type { DebugSequenceSelection, DebugSequenceStatus, DebugSequenceTools } from './debug-run-coordinator.ts';
import type { LoadedAdsResource } from '../dgds/resources/ads.ts';
import type { ResourceProvider } from '../dgds/resource-provider.ts';
import type { BottleSessionController, BottleStorageAdapter } from './game-package.ts';

export interface DebugThemeOption {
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
    sequenceTools?: DebugSequenceTools | null;
    resourceProvider?: ResourceProvider | null;
    storage?: BottleStorageAdapter | null;
    onStageHashChange?: ((hash: string) => void) | null;
    initialStageHash?: string;
    dayCount?: number;
    scriptExtensions?: readonly string[];
    debugStoryDayKey?: string;
    session?: BottleSessionController<DebugSequenceSelection> | null;
    onDebugAdapterReady?: ((adapter: typeof __DEBUG__) => void) | null;
    logSource?: BrowserLogSource | null;
}

const MAX_RENDERED_LOGS = 500;

const createMemoryStorage = (): BottleStorageAdapter => {
    const entries = new Map<string, string>();
    return {
        getItem: (key) => entries.get(key) ?? null,
        setItem: (key, value) => {
            entries.set(key, value);
        },
        removeItem: (key) => {
            entries.delete(key);
        },
    };
};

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
    const resolvedExtensions = (scriptExtensions?.length ? scriptExtensions : ['.ADS']).map((ext) =>
        (ext.startsWith('.') ? ext : `.${ext}`).toUpperCase(),
    );
    const stageHash = initialStageHash ?? (typeof window !== 'undefined' ? window.location.hash : '');
    const linkedStage = sequenceTools
        ? parseDebugStageHash(stageHash, { dayCount, extensions: resolvedExtensions })
        : null;

    const container = document.createElement('div');
    container.id = 'debug-menu';
    container.classList.toggle('has-sequence-tools', Boolean(sequenceTools));
    container.setAttribute('aria-hidden', 'true');

    // Drag capability
    let isOpen = false;
    let destroyed = false;
    let isDragging = false;
    let dragStartX = 0,
        dragStartY = 0,
        initialX = 0,
        initialY = 0;

    const title = document.createElement('div');
    title.className = 'debug-menu-title';

    const titleText = document.createElement('span');
    titleText.innerText = '⎈ Developer Tools';
    const buildBadge = document.createElement('span');
    buildBadge.dataset.debugStatus = 'build';
    buildBadge.innerText = `Build ${applicationInfo.build}`;
    buildBadge.title = `Bottle DGDS ${applicationInfo.version}, build ${applicationInfo.build}`;
    title.appendChild(titleText);
    title.appendChild(buildBadge);

    const anchorPanelToLeft = () => {
        if (container.style.right === 'auto') return;
        const rect = container.getBoundingClientRect();
        container.style.left = `${Math.max(10, rect.left)}px`;
        container.style.right = 'auto';
    };

    title.addEventListener('mousedown', (e) => {
        if (destroyed) return;
        isDragging = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        const rect = container.getBoundingClientRect();
        initialX = rect.left;
        initialY = rect.top;

        // Disable transition during drag
        container.style.transition = 'none';

        // Remove right constraint since we are positioning by left/top
        container.style.right = 'auto';
        container.style.left = initialX + 'px';
        container.style.top = initialY + 'px';
    });

    const onMouseMove = (e: MouseEvent): void => {
        if (destroyed || !isDragging) return;
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        container.style.left = initialX + dx + 'px';
        container.style.top = initialY + dy + 'px';
    };

    const onMouseUp = (): void => {
        isDragging = false;
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    container.appendChild(title);

    const scriptsRow = document.createElement('div');
    scriptsRow.className = 'debug-field-row';

    const makeSectionLabel = (text: string) => {
        const label = document.createElement('div');
        label.className = 'debug-section-label';
        label.innerText = text;
        return label;
    };

    const targetLabel = makeSectionLabel('Debug Run');
    targetLabel.dataset.debugSection = 'debug-run';

    const targetHelp = document.createElement('div');
    targetHelp.className = 'debug-help';
    targetHelp.innerText = 'Following the host event now playing. Change a selector to choose a different target.';

    const followPlaybackRow = document.createElement('label');
    followPlaybackRow.className = 'debug-checkbox-row debug-sequence-only';
    followPlaybackRow.title = 'Keep the debug target synchronized with the event currently playing.';
    const followPlaybackCheckbox = document.createElement('input');
    followPlaybackCheckbox.type = 'checkbox';
    followPlaybackCheckbox.checked = true;
    followPlaybackCheckbox.dataset.debugControl = 'follow-playback';
    const followPlaybackText = document.createElement('span');
    followPlaybackText.innerText = 'Follow host event';
    followPlaybackRow.appendChild(followPlaybackCheckbox);
    followPlaybackRow.appendChild(followPlaybackText);

    const sceneRow = document.createElement('div');
    sceneRow.className = 'debug-field-row';

    const storyRow = document.createElement('label');
    storyRow.dataset.debugRow = 'story-day';
    storyRow.className = 'debug-field-row debug-sequence-only';
    const storyDayLabel = document.createElement('span');
    storyDayLabel.innerText = 'Simulated day for this run';
    storyDayLabel.title = 'The story day counter used for this debug run.';
    storyRow.appendChild(storyDayLabel);
    const storyDayHelp = document.createElement('span');
    storyDayHelp.dataset.debugStatus = 'fixed-chapter';
    storyDayHelp.innerText = 'Fixed by this scene.';

    const sceneContext = document.createElement('div');
    sceneContext.dataset.debugStatus = 'scene-context';
    sceneContext.className = 'debug-context-box debug-sequence-only';

    const actionRow = document.createElement('div');
    actionRow.className = 'debug-action-row';

    const scriptSelect = document.createElement('select');
    scriptSelect.className = 'debug-control debug-control--grow';
    const scriptLabel = document.createElement('span');
    scriptLabel.innerText = 'Script';

    const matchesScriptExtension = (name: string): boolean => {
        const upper = name.toUpperCase();
        return resolvedExtensions.some((ext) => upper.endsWith(ext));
    };

    const findScriptOption = (scripts: readonly string[], target: string | null | undefined): string | undefined => {
        if (!target) return undefined;
        const upper = target.toUpperCase();
        return scripts.find((name) => name.toUpperCase() === upper);
    };

    const discoverScripts = (): string[] => {
        const provider = resourceProvider ?? __DEBUG__.getState()?.resourceProvider ?? null;
        const names = provider?.names?.() ?? [];
        const filtered = names.filter(matchesScriptExtension);
        if (filtered.length > 0) {
            return [...new Set(filtered)].sort((a, b) => a.localeCompare(b));
        }
        const activeName = __DEBUG__.getState()?.data?.name;
        if (typeof activeName === 'string' && activeName.length > 0 && matchesScriptExtension(activeName)) {
            return [activeName];
        }
        return [];
    };

    const populateScripts = (): void => {
        const previous = scriptSelect.value;
        const scripts = discoverScripts();
        const currentValues = [...scriptSelect.options].map((option) => option.value);
        if (scripts.length === currentValues.length && scripts.every((name, index) => name === currentValues[index])) {
            return;
        }
        scriptSelect.innerHTML = '';
        for (const file of scripts) {
            const opt = document.createElement('option');
            opt.value = file;
            opt.innerText = file;
            scriptSelect.appendChild(opt);
        }
        const linkedMatch = linkedStage ? findScriptOption(scripts, linkedStage.script) : undefined;
        const previousMatch = findScriptOption(scripts, previous);
        if (linkedMatch) {
            scriptSelect.value = linkedMatch;
        } else if (previousMatch) {
            scriptSelect.value = previousMatch;
        } else if (scripts.length > 0) {
            scriptSelect.value = scripts[0]!;
        }
    };

    populateScripts();

    const sceneSelect = document.createElement('select');
    sceneSelect.className = 'debug-control debug-control--grow';
    const sceneLabel = document.createElement('span');
    sceneLabel.innerText = 'Scene';

    const populateScenes = () => {
        const previousTag = sceneSelect.value;
        sceneSelect.innerHTML = ''; // clear
        const activeResourceProvider = __DEBUG__.getState()?.resourceProvider ?? resourceProvider;
        if (!activeResourceProvider) return;

        const scriptName = scriptSelect.value;
        if (!scriptName) return;
        const scriptData = activeResourceProvider.resolve(scriptName) as LoadedAdsResource | undefined;
        if (!scriptData || !scriptData.scenes) return;

        const sortedScenes = [...scriptData.scenes].sort((a, b) => {
            const idA = a.tagId && a.tagId.id ? a.tagId.id : 0;
            const idB = b.tagId && b.tagId.id ? b.tagId.id : 0;
            return idA - idB;
        });

        let prevId = 0;
        sortedScenes.forEach((scene) => {
            if (scene.tagId && scene.tagId.id) {
                const currentId = scene.tagId.id;
                for (let i = prevId + 1; i < currentId; i++) {
                    const stub = document.createElement('option');
                    stub.value = String(i);
                    stub.innerText = `${i}: [MISSING IN ORIGINAL GAME]`;
                    stub.disabled = true;
                    sceneSelect.appendChild(stub);
                }
                const option = document.createElement('option');
                option.value = String(currentId);
                option.innerText = `${currentId}: ${scene.tagId.description}`;
                sceneSelect.appendChild(option);
                prevId = currentId;
            }
        });
        if ([...sceneSelect.options].some((option) => option.value === previousTag && !option.disabled)) {
            sceneSelect.value = previousTag;
        } else if (
            linkedStage &&
            scriptName.toUpperCase() === linkedStage.script.toUpperCase() &&
            [...sceneSelect.options].some((option) => Number(option.value) === linkedStage.tagId && !option.disabled)
        ) {
            sceneSelect.value = String(linkedStage.tagId);
        }
    };

    if (resourceProvider) populateScenes();

    scriptSelect.addEventListener('change', populateScenes);

    const storyDaySelect = document.createElement('select');
    storyDaySelect.dataset.debugControl = 'story-day';
    storyDaySelect.className = 'debug-control debug-control--grow';
    const maxDay = typeof dayCount === 'number' && Number.isInteger(dayCount) && dayCount >= 1 ? dayCount : undefined;
    const ensureStoryDayOption = (day: number): void => {
        if (!Number.isInteger(day) || day < 1 || (maxDay !== undefined && day > maxDay)) return;
        const value = String(day);
        if ([...storyDaySelect.options].some((option) => option.value === value)) return;
        const option = document.createElement('option');
        option.value = value;
        option.innerText = `Day ${day}`;
        const insertBefore = [...storyDaySelect.options].find((existing) => Number(existing.value) > day) ?? null;
        storyDaySelect.insertBefore(option, insertBefore);
    };
    const initialDayCount = maxDay ?? 1;
    for (let day = 1; day <= initialDayCount; day++) {
        ensureStoryDayOption(day);
    }
    const savedStoryDayAtInit = sequenceTools?.getStoryDay?.() ?? 1;
    let storedStoryDayRaw: string | null = null;
    try {
        storedStoryDayRaw = resolvedStorage.getItem(debugStoryDayKey);
    } catch {
        storedStoryDayRaw = null;
    }
    const parsedStoredDay =
        storedStoryDayRaw !== null && storedStoryDayRaw.trim() !== '' ? Number(storedStoryDayRaw) : NaN;
    const storedStoryDay =
        Number.isInteger(parsedStoredDay) && parsedStoredDay >= 1 && (maxDay === undefined || parsedStoredDay <= maxDay)
            ? parsedStoredDay
            : undefined;
    const initialDay = Number(linkedStage?.storyDay ?? storedStoryDay ?? savedStoryDayAtInit);
    const safeInitialDay =
        Number.isInteger(initialDay) && initialDay >= 1
            ? maxDay !== undefined
                ? Math.min(initialDay, maxDay)
                : initialDay
            : 1;
    ensureStoryDayOption(safeInitialDay);
    storyDaySelect.value = String(safeInitialDay);
    let preferredStoryDay = storyDaySelect.value;
    let updateSavedDayAction = () => {};
    storyDaySelect.addEventListener('change', () => {
        preferredStoryDay = storyDaySelect.value;
        try {
            resolvedStorage.setItem(debugStoryDayKey, storyDaySelect.value);
        } catch {
            // The selected value still applies for this page session.
        }
        updateSavedDayAction();
        syncSelectedSceneContext();
    });
    storyRow.appendChild(storyDaySelect);
    storyRow.appendChild(storyDayHelp);

    const playbackModeRow = document.createElement('label');
    playbackModeRow.className = 'debug-field-row debug-sequence-only';
    const playbackModeLabel = document.createElement('span');
    playbackModeLabel.innerText = 'Playback mode';
    const playbackModeSelect = document.createElement('select');
    playbackModeSelect.dataset.debugControl = 'playback-mode';
    playbackModeSelect.className = 'debug-control';
    for (const [value, label] of [
        ['sequence', 'Complete chapter sequence'],
        ['preview', 'Selected scene only'],
    ] as const) {
        const option = document.createElement('option');
        option.value = value;
        option.innerText = label;
        playbackModeSelect.appendChild(option);
    }
    playbackModeRow.appendChild(playbackModeLabel);
    playbackModeRow.appendChild(playbackModeSelect);
    if (linkedStage) playbackModeSelect.value = linkedStage.mode;

    const selectedSceneName = () =>
        sceneSelect.selectedOptions?.[0]?.innerText?.replace(/^\d+:\s*/, '') ||
        `${scriptSelect.value} #${sceneSelect.value}`;

    const syncSelectedSceneContext = () => {
        if (!sequenceTools) return;
        const metadata = sequenceTools.describe?.(scriptSelect.value, Number(sceneSelect.value));
        if (!metadata) {
            storyRow.classList.remove('is-hidden');
            storyDaySelect.disabled = false;
            storyDaySelect.value = preferredStoryDay;
            sceneContext.innerText = `Run plan: Play ${selectedSceneName()} using decoded resource data; host-catalogue metadata is unavailable.`;
            return;
        }

        if (metadata.fixedDay) {
            ensureStoryDayOption(metadata.fixedDay);
            storyDaySelect.value = String(metadata.fixedDay);
            storyDaySelect.disabled = true;
            storyRow.classList.add('is-hidden');
        } else {
            storyRow.classList.remove('is-hidden');
            storyDaySelect.disabled = false;
            ensureStoryDayOption(Number(preferredStoryDay));
            storyDaySelect.value = preferredStoryDay;
        }

        const chapter = Number(storyDaySelect.value);
        const sceneName = selectedSceneName();
        if (playbackModeSelect.value === 'preview') {
            sceneContext.innerText = `Run plan: Play ${sceneName} once, then resume the current chapter.`;
        } else if (metadata.action === 'solo-finale') {
            sceneContext.innerText = `Run plan: Chapter ${chapter} — ${sceneName} only.`;
        } else if (metadata.action === 'ending-finale') {
            sceneContext.innerText = `Run plan: Chapter ${chapter} — compatible island events → ${sceneName} finale.`;
        } else {
            sceneContext.innerText = `Run plan: Chapter ${chapter} — ${sceneName} → compatible events → finale.`;
        }
    };
    scriptSelect.addEventListener('change', syncSelectedSceneContext);
    sceneSelect.addEventListener('change', syncSelectedSceneContext);
    playbackModeSelect.addEventListener('change', syncSelectedSceneContext);

    let syncingPlaybackTarget = false;
    const updateFollowPlaybackHelp = () => {
        targetHelp.innerText = followPlaybackCheckbox.checked
            ? 'Following the host event now playing. Change a selector to choose a different target.'
            : 'Debug target paused. Turn on Follow host event to track active playback.';
    };
    const stopFollowingPlayback = () => {
        if (syncingPlaybackTarget || !followPlaybackCheckbox.checked) return;
        followPlaybackCheckbox.checked = false;
        updateFollowPlaybackHelp();
    };
    for (const control of [scriptSelect, sceneSelect, storyDaySelect]) {
        control.addEventListener('pointerdown', stopFollowingPlayback);
        control.addEventListener('keydown', (event) => {
            if (['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
                stopFollowingPlayback();
            }
        });
    }

    const syncTargetToPlayback = (status: DebugSequenceStatus | null | undefined) => {
        if (!followPlaybackCheckbox.checked || !status?.active) return;
        populateScripts();
        const { script, tagId } = status.active;
        const matchedScript = findScriptOption(
            [...scriptSelect.options].map((option) => option.value),
            script,
        );
        if (!matchedScript) return;

        syncingPlaybackTarget = true;
        if (scriptSelect.value !== matchedScript) {
            scriptSelect.value = matchedScript;
            populateScenes();
        }
        if ([...sceneSelect.options].some((option) => Number(option.value) === Number(tagId))) {
            sceneSelect.value = String(tagId);
        }
        const playbackDay =
            Number.isInteger(status.storyDay) && status.storyDay >= 1
                ? maxDay !== undefined
                    ? Math.min(status.storyDay, maxDay)
                    : status.storyDay
                : 1;
        ensureStoryDayOption(playbackDay);
        preferredStoryDay = String(playbackDay);
        storyDaySelect.value = preferredStoryDay;
        updateSavedDayAction();
        syncSelectedSceneContext();
        syncingPlaybackTarget = false;
    };

    followPlaybackCheckbox.addEventListener('change', () => {
        updateFollowPlaybackHelp();
        if (followPlaybackCheckbox.checked) syncTargetToPlayback(sequenceTools?.status?.());
    });

    const selectedScene = () => ({
        script: scriptSelect.value,
        tagId: Number(sceneSelect.value),
        storyDay: Number(storyDaySelect.value),
    });

    const makeActionButton = (label: string, action: () => void) => {
        const button = document.createElement('button');
        button.innerText = label;
        button.className = 'debug-control debug-action-btn';
        button.addEventListener('click', () => {
            diagnostics.record('user-control', { control: 'debug-action', action: label });
            action();
        });
        return button;
    };

    const legacyJump = () => {
        const script = scriptSelect.value;
        const tagId = Number(sceneSelect.value);
        const state = __DEBUG__.getState();
        if (state && state.data && state.data.name?.toUpperCase() === script.toUpperCase()) {
            __DEBUG__.jumpToScene(tagId);
        } else {
            session?.setNextSelectionOverride({ script, tagId });
            if (session) session.stopRuntime('script_override');
            else stopProcess('script_override');
        }
    };

    const actionFeedback = document.createElement('div');
    actionFeedback.dataset.debugStatus = 'action-feedback';
    actionFeedback.setAttribute('aria-live', 'polite');

    const showActionFeedback = (message: string) => {
        actionFeedback.innerText = message;
    };

    let renderSequenceStatus: (nextStatus?: DebugSequenceStatus | null) => void = () => {};
    let syncNightCheckbox: (status?: DebugSequenceStatus | null, preferRuntimeState?: boolean) => void = () => {};

    const startBtn = makeActionButton(sequenceTools ? 'Start Debug Run' : 'Jump to Script/Gag', () => {
        if (!sequenceTools) return legacyJump();
        const { script, tagId, storyDay } = selectedScene();
        if (!script || !Number.isInteger(tagId) || tagId < 1) {
            showActionFeedback('Choose a valid script and scene first.');
            return;
        }
        try {
            if (sequenceTools.startRun) {
                sequenceTools.startRun({
                    mode: playbackModeSelect.value as 'sequence' | 'preview',
                    script,
                    tagId,
                    storyDay,
                });
                onStageHashChange?.(formatDebugStageHash({ script, tagId, storyDay, mode: playbackModeSelect.value }));
                showActionFeedback(
                    playbackModeSelect.value === 'preview'
                        ? 'Selected-scene run started; the current chapter will resume afterward.'
                        : 'Complete-chapter run started.',
                );
                renderSequenceStatus();
                return;
            }
            if (playbackModeSelect.value === 'preview') {
                session?.setNextSelectionOverride(sequenceTools.preview(script, tagId, { storyDay }));
                showActionFeedback('Selected-scene run started; the current chapter will resume afterward.');
            } else {
                session?.setNextSelectionOverride(null);
                sequenceTools.planFrom(script, tagId, { storyDay });
                showActionFeedback('Complete-chapter run started.');
            }
            onStageHashChange?.(formatDebugStageHash({ script, tagId, storyDay, mode: playbackModeSelect.value }));
            if (session) session.stopRuntime('script_override');
            else stopProcess('script_override');
            renderSequenceStatus();
        } catch (error) {
            const message = (error as Error)?.message ?? String(error);
            browserLogger.warn('[debug run] ignored:', message);
            showActionFeedback(message);
        }
    });

    const copyStageBtn = makeActionButton('Copy Stage Link', async () => {
        const { script, tagId, storyDay } = selectedScene();
        if (!script || !Number.isInteger(tagId) || tagId < 1) {
            showActionFeedback('Choose a valid script and scene first.');
            return;
        }
        const hash = formatDebugStageHash({ script, tagId, storyDay, mode: playbackModeSelect.value });
        onStageHashChange?.(hash);
        const baseHref = window.location.href.split('#')[0] ?? '';
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(`${baseHref}${hash}`);
                showActionFeedback('Stage link copied.');
            } else {
                showActionFeedback('Stage link updated in URL.');
            }
        } catch (error) {
            browserLogger.warn('[stage link] clipboard write failed:', (error as Error)?.message ?? error);
            showActionFeedback('Could not copy stage link to clipboard.');
        }
    });

    scriptsRow.appendChild(scriptLabel);
    scriptsRow.appendChild(scriptSelect);
    sceneRow.appendChild(sceneLabel);
    sceneRow.appendChild(sceneSelect);
    container.appendChild(targetLabel);
    container.appendChild(targetHelp);
    container.appendChild(followPlaybackRow);
    container.appendChild(scriptsRow);
    container.appendChild(sceneRow);
    container.appendChild(storyRow);
    container.appendChild(playbackModeRow);
    container.appendChild(sceneContext);
    actionRow.appendChild(startBtn);
    if (sequenceTools) actionRow.appendChild(copyStageBtn);
    container.appendChild(actionRow);
    container.appendChild(actionFeedback);

    if (linkedStage) {
        followPlaybackCheckbox.checked = false;
        preferredStoryDay = String(linkedStage.storyDay);
        // A link from outside may name a gag this game does not have. Normal play must still start.
        try {
            sequenceTools?.startRun?.(linkedStage);
        } catch (error) {
            browserLogger.warn('[stage link] ignored:', (error as Error)?.message ?? error);
        }
    }

    const playbackLabel = makeSectionLabel('Now playing — host event');
    playbackLabel.dataset.debugSection = 'playback';
    playbackLabel.classList.add('debug-sequence-only');
    container.appendChild(playbackLabel);

    const sequenceStatus = document.createElement('div');
    sequenceStatus.dataset.debugStatus = 'sequence';
    sequenceStatus.className = 'debug-status-box debug-sequence-only';
    renderSequenceStatus = (nextStatus?: DebugSequenceStatus | null): void => {
        if (!sequenceTools || destroyed) return;
        const status = nextStatus !== undefined ? nextStatus : sequenceTools.status?.();
        syncNightCheckbox(status, nextStatus === undefined);
        if (!status) {
            sequenceStatus.innerText = 'No sequence is queued yet.';
            return;
        }
        syncTargetToPlayback(status);
        if (status.preview) {
            const resume = status.resume;
            const resumeText = resume?.next
                ? `Resume: Chapter ${resume.storyDay} · Next ${resume.next.script} #${resume.next.tagId}`
                : 'Resume: normal story playback';
            sequenceStatus.innerText = `Selected-scene preview\nHost event: ${status.active?.script} #${status.active?.tagId}\n${resumeText}`;
            return;
        }
        const tide = status.lowTide ? 'Low tide' : 'High tide';
        if (status.current === 0) {
            sequenceStatus.innerText = `Chapter ${status.storyDay} · ${status.total} event${status.total === 1 ? '' : 's'} queued\nFirst: ${status.next?.script} #${status.next?.tagId}\nFinale: ${status.final?.script} #${status.final?.tagId} · ${tide}`;
            return;
        }
        const active = status.active ? `${status.active.script} #${status.active.tagId}` : 'loading';
        const next = status.next ? `${status.next.script} #${status.next.tagId}` : 'Finale in progress';
        sequenceStatus.innerText = `Chapter ${status.storyDay} · Event ${status.current} of ${status.total}\nHost event: ${active}\nNext: ${next} · ${status.remaining} remaining\nFinale: ${status.final?.script} #${status.final?.tagId} · ${tide}`;
    };
    container.appendChild(sequenceStatus);

    // Real story-day controls: unlike the per-run simulated selector above
    // (a per-run preview value passed to preview/planFrom), these read/write the
    // persisted story progress state itself via StorySequenceApi
    // (getStoryDay/setStoryDay/advanceStoryDay), so a change here
    // sticks across sequences -- taking effect on the next gag.
    const storyDayControlRow = document.createElement('div');
    storyDayControlRow.dataset.debugRow = 'story-day-control';
    storyDayControlRow.className = 'debug-field-row debug-sequence-only';
    const storyDayControlLabel = document.createElement('span');
    storyDayControlLabel.innerText = 'Saved day for normal playback';
    storyDayControlLabel.title = 'Sets the saved story day counter. Takes effect starting the next scene.';
    const storyDayControls = document.createElement('div');
    storyDayControls.className = 'debug-inline-controls';
    const storyDayInput = document.createElement('input');
    storyDayInput.type = 'number';
    storyDayInput.min = '1';
    if (typeof dayCount === 'number' && Number.isInteger(dayCount) && dayCount >= 1) {
        storyDayInput.max = String(dayCount);
    }
    storyDayInput.dataset.debugControl = 'story-day-value';
    storyDayInput.className = 'debug-control debug-day-input';
    storyDayInput.value = String(sequenceTools?.getStoryDay?.() ?? 1);
    const useSavedDayBtn = makeActionButton('Use saved day', () => {
        ensureStoryDayOption(Number(storyDayInput.value));
        preferredStoryDay = storyDayInput.value;
        storyDaySelect.value = preferredStoryDay;
        try {
            resolvedStorage.removeItem?.(debugStoryDayKey);
        } catch {
            // The page-session value is still synchronized.
        }
        updateSavedDayAction();
        syncSelectedSceneContext();
    });
    useSavedDayBtn.dataset.debugControl = 'use-saved-story-day';
    updateSavedDayAction = () => {
        useSavedDayBtn.disabled = preferredStoryDay === storyDayInput.value;
        useSavedDayBtn.title = useSavedDayBtn.disabled
            ? 'The simulated day already matches saved progress.'
            : 'Use saved progress for the next debug run without changing it.';
    };
    const setStoryDayBtn = makeActionButton('Set', () => {
        const day = sequenceTools?.setStoryDay?.(Number(storyDayInput.value));
        if (day != null) {
            storyDayInput.value = String(day);
            updateSavedDayAction();
            showActionFeedback(`Story day set to ${day}. It applies starting the next gag.`);
        }
    });
    const advanceStoryDayBtn = makeActionButton('+1 day', () => {
        const day = sequenceTools?.advanceStoryDay?.();
        if (day != null) {
            storyDayInput.value = String(day);
            updateSavedDayAction();
            showActionFeedback(`Story day advanced to ${day}. It applies starting the next gag.`);
        }
    });
    storyDayControls.appendChild(storyDayInput);
    storyDayControls.appendChild(setStoryDayBtn);
    storyDayControls.appendChild(advanceStoryDayBtn);
    storyDayControls.appendChild(useSavedDayBtn);
    storyDayControlRow.appendChild(storyDayControlLabel);
    storyDayControlRow.appendChild(storyDayControls);
    const savedStorySection = document.createElement('div');
    savedStorySection.dataset.debugSection = 'saved-story-progress';
    savedStorySection.className = 'debug-saved-section debug-sequence-only';
    savedStorySection.appendChild(makeSectionLabel('Saved Story Progress'));
    savedStorySection.appendChild(storyDayControlRow);
    container.appendChild(savedStorySection);
    updateSavedDayAction();

    const unsubscribeStatus = sequenceTools?.subscribeStatus?.(renderSequenceStatus) ?? null;

    const traceBtn = document.createElement('button');
    traceBtn.innerText = 'Download JSONL Trace';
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
    diagnosticsModeLabel.innerText = 'Console detail';
    const diagnosticsModeSelect = document.createElement('select');
    diagnosticsModeSelect.dataset.debugControl = 'diagnostics-mode';
    diagnosticsModeSelect.className = 'debug-control debug-diagnostics-select';
    for (const [value, label] of [
        ['on', 'Standard logs'],
        ['verbose', 'Verbose logs'],
    ] as const) {
        const option = document.createElement('option');
        option.value = value;
        option.innerText = label;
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
    timeLabel.innerText = 'Night Mode: ';
    timeLabel.className = 'debug-checkbox-label';

    const timeCheckbox = document.createElement('input');
    timeCheckbox.type = 'checkbox';
    timeCheckbox.dataset.debugControl = 'night-mode';
    timeCheckbox.addEventListener('change', (e) => {
        __DEBUG__.setNightMode((e.target as HTMLInputElement).checked);
    });

    syncNightCheckbox = (status?: DebugSequenceStatus | null, preferRuntimeState = true) => {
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

    timeLabel.prepend(timeCheckbox);
    timeLabel.title = 'Override day/night for the currently playing sequence.';
    timeRow.appendChild(timeLabel);
    container.appendChild(timeRow);

    if (themes?.storageKey && Array.isArray(themes.options)) {
        const themeRow = document.createElement('label');
        themeRow.className = 'debug-inline-row';
        themeRow.innerText = `${themes.label || 'Theme'}: `;

        const themeSelect = document.createElement('select');
        themeSelect.className = 'debug-control debug-control--grow';
        for (const theme of themes.options) {
            const option = document.createElement('option');
            option.value = theme.value;
            option.innerText = theme.label;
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

    // Console Log Area
    const consoleArea = document.createElement('div');
    consoleArea.className = 'debug-console';
    container.appendChild(consoleArea);

    const renderedLogIds = new Set<number>();
    const renderedIdsQueue: number[] = [];

    const appendLog = (entry: BrowserLogEntry): void => {
        if (destroyed || !diagnostics.console || renderedLogIds.has(entry.id)) return;
        renderedLogIds.add(entry.id);
        renderedIdsQueue.push(entry.id);
        const line = document.createElement('div');
        line.className = `debug-log-line debug-log-line--${entry.level}`;
        line.innerText = entry.message || entry.args.map(formatLogArg).join(' ');
        consoleArea.appendChild(line);
        while (consoleArea.childElementCount > MAX_RENDERED_LOGS) {
            consoleArea.firstElementChild?.remove();
            const evictedId = renderedIdsQueue.shift();
            if (evictedId !== undefined) renderedLogIds.delete(evictedId);
        }
        consoleArea.scrollTop = consoleArea.scrollHeight;
    };

    const syncBufferedLogs = (): void => {
        if (!diagnostics.console || !resolvedLogSource) return;
        const entries = MAX_RENDERED_LOGS > 0 ? resolvedLogSource.getEntries().slice(-MAX_RENDERED_LOGS) : [];
        for (const entry of entries) {
            appendLog(entry);
        }
    };

    const unsubscribeDiagnostics = diagnostics.subscribe((current) => {
        diagnosticsModeSelect.value = current.verbose ? 'verbose' : 'on';
        if (current.console) syncBufferedLogs();
    });

    const unsubscribeLogs = resolvedLogSource?.subscribe(appendLog) ?? null;
    const unsubscribeLogClear =
        resolvedLogSource?.subscribeClear?.(() => {
            consoleArea.innerHTML = '';
            renderedLogIds.clear();
            renderedIdsQueue.length = 0;
        }) ?? null;

    syncBufferedLogs();

    const populatePanel = (): void => {
        populateScripts();
        populateScenes();
        syncSelectedSceneContext();
        renderSequenceStatus();
        syncNightCheckbox();
    };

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
            anchorPanelToLeft();
        }
        populatePanel();
        syncBufferedLogs();
    };

    const close = (): void => {
        if (destroyed || !isOpen) return;
        isOpen = false;
        isDragging = false;
        container.classList.remove('is-open');
        container.setAttribute('aria-hidden', 'true');
    };

    const toggle = (): void => {
        if (destroyed) return;
        if (isOpen) close();
        else open();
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
        isDragging = false;
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        window.removeEventListener('keydown', onKeydown);
        unsubscribeStatus?.();
        unsubscribeDiagnostics();
        unsubscribeLogs?.();
        unsubscribeLogClear?.();
        renderedLogIds.clear();
        renderedIdsQueue.length = 0;
        container.remove();
    };

    return {
        open,
        close,
        toggle,
        destroy,
    };
}
