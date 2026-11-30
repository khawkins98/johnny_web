import { diagnostics } from '../dgds/hosts/browser-diagnostics.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import { __DEBUG__, stopProcess } from '../dgds/hosts/browser-process.ts';
import type { ResourceProvider } from '../dgds/resource-provider.ts';
import type { LoadedAdsResource } from '../dgds/resources/ads.ts';
import { formatDebugStageHash, parseDebugStageHash } from './debug-stage-link.ts';
import type {
    BottleSessionController,
    BottleStorageAdapter,
    StorySequenceApi,
    StorySequenceSelection,
    StorySequenceStatus,
} from './game-package.ts';

interface DebugRunControlsHandle {
    populate: () => void;
    destroy: () => void;
}

const makeSectionLabel = (text: string): HTMLDivElement => {
    const label = document.createElement('div');
    label.className = 'debug-section-label';
    label.textContent = text;
    return label;
};

const makeActionButton = (label: string, action: () => void): HTMLButtonElement => {
    const button = document.createElement('button');
    button.textContent = label;
    button.className = 'debug-control debug-action-btn';
    button.addEventListener('click', () => {
        diagnostics.record('user-control', { control: 'debug-action', action: label });
        action();
    });
    return button;
};

export const mountDebugRunControls = ({
    container,
    sequenceTools,
    resourceProvider,
    storage,
    onStageHashChange,
    stageHash,
    dayCount,
    scriptExtensions,
    debugStoryDayKey,
    session,
    isDestroyed,
}: {
    container: HTMLElement;
    sequenceTools: StorySequenceApi | null;
    resourceProvider: ResourceProvider | null;
    storage: BottleStorageAdapter;
    onStageHashChange: ((hash: string) => void) | null;
    stageHash: string;
    dayCount: number | undefined;
    scriptExtensions: readonly string[] | undefined;
    debugStoryDayKey: string;
    session: BottleSessionController<StorySequenceSelection> | null;
    isDestroyed: () => boolean;
}): DebugRunControlsHandle => {
    const resolvedExtensions = (scriptExtensions?.length ? scriptExtensions : ['.ADS']).map((ext) =>
        (ext.startsWith('.') ? ext : `.${ext}`).toUpperCase(),
    );
    const linkedStage = sequenceTools
        ? parseDebugStageHash(stageHash, { dayCount, extensions: resolvedExtensions })
        : null;

    const scriptsRow = document.createElement('div');
    scriptsRow.className = 'debug-field-row';

    const targetLabel = makeSectionLabel('Debug Run');
    targetLabel.dataset.debugSection = 'debug-run';

    const targetHelp = document.createElement('div');
    targetHelp.className = 'debug-help';
    targetHelp.textContent = 'Following the host event now playing. Change a selector to choose a different target.';

    const followPlaybackRow = document.createElement('label');
    followPlaybackRow.className = 'debug-checkbox-row debug-sequence-only';
    followPlaybackRow.title = 'Keep the debug target synchronized with the event currently playing.';
    const followPlaybackCheckbox = document.createElement('input');
    followPlaybackCheckbox.type = 'checkbox';
    followPlaybackCheckbox.checked = true;
    followPlaybackCheckbox.dataset.debugControl = 'follow-playback';
    const followPlaybackText = document.createElement('span');
    followPlaybackText.textContent = 'Follow host event';
    followPlaybackRow.appendChild(followPlaybackCheckbox);
    followPlaybackRow.appendChild(followPlaybackText);

    const sceneRow = document.createElement('div');
    sceneRow.className = 'debug-field-row';

    const storyRow = document.createElement('label');
    storyRow.dataset.debugRow = 'story-day';
    storyRow.className = 'debug-field-row debug-sequence-only';
    const storyDayLabel = document.createElement('span');
    storyDayLabel.textContent = 'Simulated day for this run';
    storyDayLabel.title = 'The story day counter used for this debug run.';
    storyRow.appendChild(storyDayLabel);
    const storyDayHelp = document.createElement('span');
    storyDayHelp.dataset.debugStatus = 'fixed-chapter';
    storyDayHelp.textContent = 'Fixed by this scene.';

    const sceneContext = document.createElement('div');
    sceneContext.dataset.debugStatus = 'scene-context';
    sceneContext.className = 'debug-context-box debug-sequence-only';

    const actionRow = document.createElement('div');
    actionRow.className = 'debug-action-row';

    const scriptSelect = document.createElement('select');
    scriptSelect.className = 'debug-control debug-control--grow';
    const scriptLabel = document.createElement('span');
    scriptLabel.textContent = 'Script';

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
        scriptSelect.replaceChildren();
        for (const file of scripts) {
            const opt = document.createElement('option');
            opt.value = file;
            opt.textContent = file;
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
    sceneLabel.textContent = 'Scene';

    const populateScenes = (): void => {
        const previousTag = sceneSelect.value;
        sceneSelect.replaceChildren();
        const activeResourceProvider = resourceProvider ?? __DEBUG__.getState()?.resourceProvider ?? null;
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
                    stub.textContent = `${i}: [MISSING IN ORIGINAL GAME]`;
                    stub.disabled = true;
                    sceneSelect.appendChild(stub);
                }
                const option = document.createElement('option');
                option.value = String(currentId);
                option.textContent = `${currentId}: ${scene.tagId.description}`;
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
        option.textContent = `Day ${day}`;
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
        storedStoryDayRaw = storage.getItem(debugStoryDayKey);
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
            storage.setItem(debugStoryDayKey, storyDaySelect.value);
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
    playbackModeLabel.textContent = 'Playback mode';
    const playbackModeSelect = document.createElement('select');
    playbackModeSelect.dataset.debugControl = 'playback-mode';
    playbackModeSelect.className = 'debug-control';
    for (const [value, label] of [
        ['sequence', 'Complete chapter sequence'],
        ['preview', 'Selected scene only'],
    ] as const) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        playbackModeSelect.appendChild(option);
    }
    playbackModeRow.appendChild(playbackModeLabel);
    playbackModeRow.appendChild(playbackModeSelect);
    if (linkedStage) playbackModeSelect.value = linkedStage.mode;

    const selectedSceneName = () =>
        sceneSelect.selectedOptions?.[0]?.textContent?.replace(/^\d+:\s*/, '') ||
        `${scriptSelect.value} #${sceneSelect.value}`;

    const syncSelectedSceneContext = () => {
        if (!sequenceTools) return;
        const metadata = sequenceTools.describe?.(scriptSelect.value, Number(sceneSelect.value));
        if (!metadata) {
            storyRow.classList.remove('is-hidden');
            storyDaySelect.disabled = false;
            storyDaySelect.value = preferredStoryDay;
            sceneContext.textContent = `Run plan: Play ${selectedSceneName()} using decoded resource data; host-catalogue metadata is unavailable.`;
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
            sceneContext.textContent = `Run plan: Play ${sceneName} once, then resume the current chapter.`;
        } else if (metadata.action === 'solo-finale') {
            sceneContext.textContent = `Run plan: Chapter ${chapter} — ${sceneName} only.`;
        } else if (metadata.action === 'ending-finale') {
            sceneContext.textContent = `Run plan: Chapter ${chapter} — compatible events → ${sceneName} finale.`;
        } else {
            sceneContext.textContent = `Run plan: Chapter ${chapter} — ${sceneName} → compatible events → finale.`;
        }
    };
    scriptSelect.addEventListener('change', syncSelectedSceneContext);
    sceneSelect.addEventListener('change', syncSelectedSceneContext);
    playbackModeSelect.addEventListener('change', syncSelectedSceneContext);

    let syncingPlaybackTarget = false;
    const updateFollowPlaybackHelp = () => {
        targetHelp.textContent = followPlaybackCheckbox.checked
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

    const syncTargetToPlayback = (status: StorySequenceStatus | null | undefined) => {
        if (!followPlaybackCheckbox.checked || !status?.active) return;
        populateScripts();
        const { script, tagId } = status.active;
        const matchedScript = findScriptOption(
            [...scriptSelect.options].map((option) => option.value),
            script,
        );
        if (!matchedScript) return;

        syncingPlaybackTarget = true;
        if (scriptSelect.value !== matchedScript || sceneSelect.options.length === 0) {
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

    // Fallback for non-sequenced Bottle packages (`sequenceTools === null`).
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
        actionFeedback.textContent = message;
    };

    let renderSequenceStatus: (nextStatus?: StorySequenceStatus | null) => void = () => {};

    const finishSequenceRunStart = (script: string, tagId: number, storyDay: number, mode: 'sequence' | 'preview') => {
        onStageHashChange?.(formatDebugStageHash({ script, tagId, storyDay, mode }));
        showActionFeedback(
            mode === 'preview'
                ? 'Selected-scene run started; the current chapter will resume afterward.'
                : 'Complete-chapter run started.',
        );
        renderSequenceStatus();
    };

    const startBtn = makeActionButton(sequenceTools ? 'Start Debug Run' : 'Jump to Script/Gag', () => {
        if (!sequenceTools) return legacyJump();
        const { script, tagId, storyDay } = selectedScene();
        if (!script || !Number.isInteger(tagId) || tagId < 1) {
            showActionFeedback('Choose a valid script and scene first.');
            return;
        }
        const mode = playbackModeSelect.value as 'sequence' | 'preview';
        try {
            if (sequenceTools.startRun) {
                sequenceTools.startRun({ mode, script, tagId, storyDay });
                finishSequenceRunStart(script, tagId, storyDay, mode);
                return;
            }
            // Fallback when a caller supplies StorySequenceApi without `startRun`.
            if (mode === 'preview') {
                session?.setNextSelectionOverride(sequenceTools.preview(script, tagId, { storyDay }));
            } else {
                session?.setNextSelectionOverride(null);
                sequenceTools.planFrom(script, tagId, { storyDay });
            }
            if (session) session.stopRuntime('script_override');
            else stopProcess('script_override');
            finishSequenceRunStart(script, tagId, storyDay, mode);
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
        updateFollowPlaybackHelp();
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
    renderSequenceStatus = (nextStatus?: StorySequenceStatus | null): void => {
        if (!sequenceTools || isDestroyed()) return;
        const status = nextStatus !== undefined ? nextStatus : sequenceTools.status?.();
        if (!status) {
            sequenceStatus.textContent = 'No sequence is queued yet.';
            return;
        }
        syncTargetToPlayback(status);
        if (status.preview) {
            const resume = status.resume;
            const resumeText = resume?.next
                ? `Resume: Chapter ${resume.storyDay} · Next ${resume.next.script} #${resume.next.tagId}`
                : 'Resume: normal story playback';
            sequenceStatus.textContent = `Selected-scene preview\nHost event: ${status.active?.script} #${status.active?.tagId}\n${resumeText}`;
            return;
        }
        const tideSuffix = typeof status.lowTide === 'boolean' ? ` · ${status.lowTide ? 'Low tide' : 'High tide'}` : '';
        if (status.current === 0) {
            sequenceStatus.textContent = `Chapter ${status.storyDay} · ${status.total} event${status.total === 1 ? '' : 's'} queued\nFirst: ${status.next?.script} #${status.next?.tagId}\nFinale: ${status.final?.script} #${status.final?.tagId}${tideSuffix}`;
            return;
        }
        const active = status.active ? `${status.active.script} #${status.active.tagId}` : 'loading';
        const next = status.next ? `${status.next.script} #${status.next.tagId}` : 'Finale in progress';
        sequenceStatus.textContent = `Chapter ${status.storyDay} · Event ${status.current} of ${status.total}\nHost event: ${active}\nNext: ${next} · ${status.remaining} remaining\nFinale: ${status.final?.script} #${status.final?.tagId}${tideSuffix}`;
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
    storyDayControlLabel.textContent = 'Saved day for normal playback';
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
            storage.removeItem?.(debugStoryDayKey);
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

    return {
        populate() {
            populateScripts();
            populateScenes();
            syncSelectedSceneContext();
            if (typeof document === 'undefined' || document.activeElement !== storyDayInput) {
                storyDayInput.value = String(sequenceTools?.getStoryDay?.() ?? 1);
                updateSavedDayAction();
            }
            renderSequenceStatus();
        },
        destroy() {
            unsubscribeStatus?.();
        },
    };
};
