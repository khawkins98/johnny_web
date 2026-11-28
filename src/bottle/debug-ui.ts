import { __DEBUG__, stopProcess } from '../dgds/hosts/browser-process.ts';
import { diagnostics, type DiagnosticsMode } from '../dgds/hosts/browser-diagnostics.ts';
import { applicationInfo } from '../dgds/hosts/browser-session-info.ts';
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
}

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
}: SetupDebugUIOptions = {}): void {
    onDebugAdapterReady?.(__DEBUG__);
    const resolvedStorage = storage ?? createMemoryStorage();
    const resolvedExtensions = (scriptExtensions?.length ? scriptExtensions : ['.ADS']).map((ext) =>
        (ext.startsWith('.') ? ext : `.${ext}`).toUpperCase(),
    );
    const stageHash = initialStageHash ?? (typeof window !== 'undefined' ? window.location.hash : '');
    const linkedStage = sequenceTools
        ? parseDebugStageHash(stageHash, { dayCount, extensions: resolvedExtensions })
        : null;
    const container = document.createElement('div');
    container.id = 'debug-menu';
    container.style.position = 'fixed';
    container.style.top = '10px';
    container.style.right = '10px';
    container.style.zIndex = '1000';
    container.style.background = '#d4c4a8';
    container.style.backgroundImage =
        'url(\'data:image/svg+xml;utf8,<svg width="200" height="200" xmlns="http://www.w3.org/2000/svg"><filter id="noise"><feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="3" stitchTiles="stitch"/></filter><rect width="100%" height="100%" filter="url(%23noise)" opacity="0.1"/></svg>\')';
    container.style.color = '#4a3520';
    container.style.padding = '15px';
    container.style.borderRadius = '8px';
    container.style.border = '4px solid #8b5a2b';
    container.style.boxShadow = '0 5px 15px rgba(0,0,0,0.5), inset 0 0 10px rgba(139, 90, 43, 0.3)';
    container.style.fontFamily = "'VT323', monospace";
    container.style.fontSize = '16px';
    container.style.display = 'none'; // Hidden by default
    container.style.flexDirection = 'column';
    container.style.gap = '10px';
    container.style.width = '400px';
    container.style.minWidth = '320px';
    container.style.minHeight = '240px';
    container.style.maxHeight = '80vh';
    container.style.resize = 'both';
    container.style.overflow = 'auto';
    container.style.scrollbarGutter = 'stable';
    container.style.overscrollBehavior = 'contain';

    // Drag capability
    let isDragging = false;
    let dragStartX = 0,
        dragStartY = 0,
        initialX = 0,
        initialY = 0;

    const title = document.createElement('div');
    title.style.display = 'flex';
    title.style.alignItems = 'baseline';
    title.style.justifyContent = 'space-between';
    title.style.gap = '12px';
    title.style.fontFamily = "'Caveat', cursive";
    title.style.fontSize = '24px';
    title.style.fontWeight = 'bold';
    title.style.marginBottom = '4px';
    title.style.color = '#4a3520';
    title.style.borderBottom = '2px dashed #8b5a2b';
    title.style.paddingBottom = '5px';
    title.style.cursor = 'move';
    title.style.userSelect = 'none';
    title.style.textWrap = 'balance';
    title.style.flexShrink = '0';

    const titleText = document.createElement('span');
    titleText.innerText = '⎈ Developer Tools';
    const buildBadge = document.createElement('span');
    buildBadge.dataset.debugStatus = 'build';
    buildBadge.innerText = `Build ${applicationInfo.build}`;
    buildBadge.title = `Bottle DGDS ${applicationInfo.version}, build ${applicationInfo.build}`;
    buildBadge.style.fontFamily = "'VT323', monospace";
    buildBadge.style.fontSize = '14px';
    buildBadge.style.fontWeight = 'normal';
    buildBadge.style.whiteSpace = 'nowrap';
    buildBadge.style.opacity = '0.72';
    title.appendChild(titleText);
    title.appendChild(buildBadge);

    const anchorPanelToLeft = () => {
        if (container.style.right === 'auto') return;
        const rect = container.getBoundingClientRect();
        container.style.left = `${Math.max(10, rect.left)}px`;
        container.style.right = 'auto';
    };

    title.addEventListener('mousedown', (e) => {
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

    window.addEventListener('mousemove', (e) => {
        if (!isDragging) return;
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        container.style.left = initialX + dx + 'px';
        container.style.top = initialY + dy + 'px';
    });

    window.addEventListener('mouseup', () => {
        isDragging = false;
    });

    container.appendChild(title);

    // Toggle on "D" keypress
    window.addEventListener('keydown', (e) => {
        if (e.key === 'd' || e.key === 'D') {
            if (!diagnostics.enabled) diagnostics.setMode('on');
            if (container.style.display === 'none') {
                container.style.display = 'flex';
                // Native CSS resize grows from the bottom-right. Convert the
                // initial right anchor to a stable left coordinate so dragging
                // horizontally follows the pointer instead of moving opposite it.
                anchorPanelToLeft();
                originalPopulateSelect(); // Load actual scenes from engine
            } else {
                container.style.display = 'none';
            }
        }
    });

    const controlStyle = `
        background: #f4e4c8;
        border: 2px solid #8b5a2b;
        color: #4a3520;
        font-family: 'VT323', monospace;
        font-size: 16px;
        padding: 4px 8px;
        border-radius: 4px;
        cursor: pointer;
    `;

    const scriptsRow = document.createElement('div');
    scriptsRow.style.display = 'flex';
    scriptsRow.style.flexDirection = 'column';
    scriptsRow.style.gap = '3px';
    scriptsRow.style.alignItems = 'stretch';

    const makeSectionLabel = (text: string) => {
        const label = document.createElement('div');
        label.innerText = text;
        label.style.fontSize = '14px';
        label.style.fontWeight = 'bold';
        label.style.letterSpacing = '0.04em';
        label.style.textTransform = 'uppercase';
        label.style.opacity = '0.78';
        label.style.textWrap = 'balance';
        return label;
    };

    const targetLabel = makeSectionLabel('Debug Run');
    targetLabel.dataset.debugSection = 'debug-run';

    const targetHelp = document.createElement('div');
    targetHelp.innerText = 'Following the host event now playing. Change a selector to choose a different target.';
    targetHelp.style.fontSize = '14px';
    targetHelp.style.opacity = '0.78';
    targetHelp.style.textWrap = 'pretty';

    const followPlaybackRow = document.createElement('label');
    followPlaybackRow.style.display = sequenceTools ? 'flex' : 'none';
    followPlaybackRow.style.alignItems = 'center';
    followPlaybackRow.style.gap = '8px';
    followPlaybackRow.style.minHeight = '40px';
    followPlaybackRow.style.cursor = 'pointer';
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
    sceneRow.style.display = 'flex';
    sceneRow.style.flexDirection = 'column';
    sceneRow.style.gap = '3px';
    sceneRow.style.alignItems = 'stretch';

    const storyRow = document.createElement('label');
    storyRow.dataset.debugRow = 'story-day';
    storyRow.style.display = sequenceTools ? 'flex' : 'none';
    storyRow.style.flexDirection = 'column';
    storyRow.style.gap = '3px';
    storyRow.style.alignItems = 'stretch';
    const storyDayLabel = document.createElement('span');
    storyDayLabel.innerText = 'Simulated day for this run';
    storyDayLabel.title = 'The story day counter used for this debug run.';
    storyRow.appendChild(storyDayLabel);
    const storyDayHelp = document.createElement('span');
    storyDayHelp.dataset.debugStatus = 'fixed-chapter';
    storyDayHelp.style.display = 'none';
    storyDayHelp.style.fontSize = '13px';
    storyDayHelp.style.opacity = '0.72';
    storyDayHelp.innerText = 'Fixed by this scene.';

    const sceneContext = document.createElement('div');
    sceneContext.dataset.debugStatus = 'scene-context';
    sceneContext.style.display = sequenceTools ? 'block' : 'none';
    sceneContext.style.padding = '7px 9px';
    sceneContext.style.borderRadius = '6px';
    sceneContext.style.background = 'rgba(244, 228, 200, 0.5)';
    sceneContext.style.boxShadow = 'inset 0 0 0 1px rgba(74, 53, 32, 0.12)';
    sceneContext.style.textWrap = 'pretty';

    const actionRow = document.createElement('div');
    actionRow.style.display = 'grid';
    actionRow.style.gridTemplateColumns = '1fr';
    actionRow.style.gap = '8px';

    const scriptSelect = document.createElement('select');
    scriptSelect.style.cssText = controlStyle;
    scriptSelect.style.flex = '1';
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
    sceneSelect.style.cssText = controlStyle;
    sceneSelect.style.flex = '1';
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
    storyDaySelect.style.cssText = controlStyle;
    storyDaySelect.style.flex = '1';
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
    playbackModeRow.style.display = sequenceTools ? 'flex' : 'none';
    playbackModeRow.style.flexDirection = 'column';
    playbackModeRow.style.gap = '3px';
    const playbackModeLabel = document.createElement('span');
    playbackModeLabel.innerText = 'Playback mode';
    const playbackModeSelect = document.createElement('select');
    playbackModeSelect.dataset.debugControl = 'playback-mode';
    playbackModeSelect.style.cssText = controlStyle;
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
            storyRow.style.display = 'flex';
            storyDaySelect.disabled = false;
            storyDaySelect.value = preferredStoryDay;
            storyDayHelp.style.display = 'none';
            sceneContext.innerText = `Run plan: Play ${selectedSceneName()} using decoded resource data; host-catalogue metadata is unavailable.`;
            return;
        }

        if (metadata.fixedDay) {
            ensureStoryDayOption(metadata.fixedDay);
            storyDaySelect.value = String(metadata.fixedDay);
            storyDaySelect.disabled = true;
            storyRow.style.display = 'none';
            storyDayHelp.style.display = 'none';
        } else {
            storyRow.style.display = 'flex';
            storyDaySelect.disabled = false;
            ensureStoryDayOption(Number(preferredStoryDay));
            storyDaySelect.value = preferredStoryDay;
            storyDayHelp.style.display = 'none';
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
        button.style.cssText = `${controlStyle}
            min-height: 40px;
            box-shadow: 0 2px 0 rgba(74, 53, 32, 0.28);
            transition-property: transform, box-shadow;
            transition-duration: 120ms;
            transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
        `;
        button.addEventListener('pointerdown', () => {
            button.style.transform = 'scale(0.96)';
            button.style.boxShadow = '0 1px 0 rgba(74, 53, 32, 0.22)';
        });
        const release = () => {
            button.style.transform = 'scale(1)';
            button.style.boxShadow = '0 2px 0 rgba(74, 53, 32, 0.28)';
        };
        button.addEventListener('pointerup', release);
        button.addEventListener('pointercancel', release);
        button.addEventListener('pointerleave', release);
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
    actionFeedback.style.position = 'absolute';
    actionFeedback.style.width = '1px';
    actionFeedback.style.height = '1px';
    actionFeedback.style.overflow = 'hidden';
    actionFeedback.style.clipPath = 'inset(50%)';

    const showActionFeedback = (message: string) => {
        actionFeedback.innerText = message;
    };

    const startBtn = makeActionButton(sequenceTools ? 'Start Debug Run' : 'Jump to Script/Gag', () => {
        if (!sequenceTools) return legacyJump();
        const { script, tagId, storyDay } = selectedScene();
        onStageHashChange?.(formatDebugStageHash({ script, tagId, storyDay, mode: playbackModeSelect.value }));
        if (sequenceTools.startRun) {
            sequenceTools.startRun({
                mode: playbackModeSelect.value as 'sequence' | 'preview',
                script,
                tagId,
                storyDay,
            });
            showActionFeedback(
                playbackModeSelect.value === 'preview'
                    ? 'Selected-scene run started; the current chapter will resume afterward.'
                    : 'Complete-chapter run started.',
            );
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
        if (session) session.stopRuntime('script_override');
        else stopProcess('script_override');
    });

    const copyStageBtn = makeActionButton('Copy Stage Link', async () => {
        const { script, tagId, storyDay } = selectedScene();
        const hash = formatDebugStageHash({ script, tagId, storyDay, mode: playbackModeSelect.value });
        onStageHashChange?.(hash);
        const baseHref = window.location.href.split('#')[0] ?? '';
        await navigator.clipboard?.writeText?.(`${baseHref}${hash}`);
        showActionFeedback('Stage link copied.');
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
            console.warn('[stage link] ignored:', (error as Error)?.message ?? error);
        }
    }

    const playbackLabel = makeSectionLabel('Now playing — host event');
    playbackLabel.dataset.debugSection = 'playback';
    playbackLabel.style.display = sequenceTools ? 'block' : 'none';
    container.appendChild(playbackLabel);

    const sequenceStatus = document.createElement('div');
    sequenceStatus.dataset.debugStatus = 'sequence';
    sequenceStatus.style.display = sequenceTools ? 'block' : 'none';
    sequenceStatus.style.padding = '8px 10px';
    sequenceStatus.style.borderRadius = '6px';
    sequenceStatus.style.background = 'rgba(244, 228, 200, 0.72)';
    sequenceStatus.style.boxShadow = 'inset 0 0 0 1px rgba(74, 53, 32, 0.16)';
    sequenceStatus.style.fontVariantNumeric = 'tabular-nums';
    sequenceStatus.style.textWrap = 'pretty';
    const renderSequenceStatus = () => {
        if (!sequenceTools) return;
        const status = sequenceTools.status?.();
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
    storyDayControlRow.style.display = sequenceTools ? 'flex' : 'none';
    storyDayControlRow.style.flexDirection = 'column';
    storyDayControlRow.style.gap = '3px';
    const storyDayControlLabel = document.createElement('span');
    storyDayControlLabel.innerText = 'Saved day for normal playback';
    storyDayControlLabel.title = 'Sets the saved story day counter. Takes effect starting the next scene.';
    const storyDayControls = document.createElement('div');
    storyDayControls.style.display = 'flex';
    storyDayControls.style.gap = '6px';
    const storyDayInput = document.createElement('input');
    storyDayInput.type = 'number';
    storyDayInput.min = '1';
    if (typeof dayCount === 'number' && Number.isInteger(dayCount) && dayCount >= 1) {
        storyDayInput.max = String(dayCount);
    }
    storyDayInput.dataset.debugControl = 'story-day-value';
    storyDayInput.style.cssText = controlStyle;
    storyDayInput.style.width = '64px';
    storyDayInput.value = String(sequenceTools?.getStoryDay?.() ?? 1);
    storyDayInput.style.fontVariantNumeric = 'tabular-nums';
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
    savedStorySection.style.display = sequenceTools ? 'flex' : 'none';
    savedStorySection.style.flexDirection = 'column';
    savedStorySection.style.gap = '8px';
    savedStorySection.style.marginTop = '8px';
    savedStorySection.style.paddingTop = '12px';
    savedStorySection.style.boxShadow = 'inset 0 1px 0 rgba(74, 53, 32, 0.16)';
    savedStorySection.appendChild(makeSectionLabel('Saved Story Progress'));
    savedStorySection.appendChild(storyDayControlRow);
    container.appendChild(savedStorySection);
    updateSavedDayAction();

    if (sequenceTools?.subscribeStatus) sequenceTools.subscribeStatus(renderSequenceStatus);
    // Reconcile as well as subscribe: host playback can cross runtime and
    // interlude boundaries where a title-specific notification may be missed.
    if (sequenceTools) window.setInterval(() => renderSequenceStatus(), 250);

    // Patch original populateSelect call
    const originalPopulateSelect = () => {
        populateScripts();
        populateScenes();
        syncSelectedSceneContext();
        renderSequenceStatus();
        syncNightCheckbox();
    };

    const traceBtn = document.createElement('button');
    traceBtn.innerText = 'Download JSONL Trace';
    traceBtn.style.cssText = controlStyle;
    traceBtn.addEventListener('click', async () => {
        try {
            diagnostics.record('user-control', { control: 'download-trace' });
            const result = await __DEBUG__.saveTrace();
            console.log(`DGDS trace downloaded as ${result.filename}`);
        } catch (error) {
            console.error((error as Error).message);
        }
    });
    container.appendChild(traceBtn);

    const diagnosticsModeRow = document.createElement('label');
    diagnosticsModeRow.style.display = 'flex';
    diagnosticsModeRow.style.flexDirection = 'column';
    diagnosticsModeRow.style.gap = '3px';
    const diagnosticsModeLabel = document.createElement('span');
    diagnosticsModeLabel.innerText = 'Console detail';
    const diagnosticsModeSelect = document.createElement('select');
    diagnosticsModeSelect.dataset.debugControl = 'diagnostics-mode';
    diagnosticsModeSelect.style.cssText = controlStyle;
    diagnosticsModeSelect.style.minHeight = '40px';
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
    diagnostics.subscribe((current) => {
        diagnosticsModeSelect.value = current.verbose ? 'verbose' : 'on';
    });
    diagnosticsModeRow.appendChild(diagnosticsModeLabel);
    diagnosticsModeRow.appendChild(diagnosticsModeSelect);
    container.appendChild(diagnosticsModeRow);

    // Day/Night Toggle
    const timeRow = document.createElement('div');
    timeRow.style.display = 'flex';
    timeRow.style.gap = '8px';
    timeRow.style.alignItems = 'center';

    const timeLabel = document.createElement('label');
    timeLabel.innerText = 'Night Mode: ';
    timeLabel.style.cursor = 'pointer';
    timeLabel.style.display = 'flex';
    timeLabel.style.alignItems = 'center';
    timeLabel.style.gap = '5px';

    const timeCheckbox = document.createElement('input');
    timeCheckbox.type = 'checkbox';
    timeCheckbox.dataset.debugControl = 'night-mode';
    timeCheckbox.style.cursor = 'pointer';
    timeCheckbox.addEventListener('change', (e) => {
        __DEBUG__.setNightMode((e.target as HTMLInputElement).checked);
    });

    const syncNightCheckbox = () => {
        const state = __DEBUG__.getState();
        if (state) timeCheckbox.checked = state.titleState?.night ?? state.isNightMode === true;
    };

    timeLabel.prepend(timeCheckbox);
    timeLabel.title = 'Override day/night for the currently playing sequence.';
    timeRow.appendChild(timeLabel);
    container.appendChild(timeRow);

    if (themes?.storageKey && Array.isArray(themes.options)) {
        const themeRow = document.createElement('label');
        themeRow.style.display = 'flex';
        themeRow.style.gap = '8px';
        themeRow.style.alignItems = 'center';
        themeRow.innerText = `${themes.label || 'Theme'}: `;

        const themeSelect = document.createElement('select');
        themeSelect.style.cssText = controlStyle;
        themeSelect.style.flex = '1';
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
    consoleArea.style.flex = '1';
    consoleArea.style.background = '#2b2118';
    consoleArea.style.color = '#a8ccd4';
    consoleArea.style.border = '2px solid #8b5a2b';
    consoleArea.style.padding = '8px';
    consoleArea.style.borderRadius = '4px';
    consoleArea.style.overflowY = 'auto';
    consoleArea.style.minHeight = '150px';
    consoleArea.style.fontSize = '12px';
    consoleArea.style.fontFamily = 'monospace';
    consoleArea.style.userSelect = 'text';

    container.appendChild(consoleArea);

    // Hook console
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;

    function appendLog(color: string, args: unknown[]) {
        if (!diagnostics.console) return;
        const line = document.createElement('div');
        line.style.color = color;
        line.style.borderBottom = '1px solid #4a3520';
        line.style.paddingBottom = '2px';
        line.style.marginBottom = '2px';
        line.style.whiteSpace = 'pre-wrap';
        line.innerText = Array.from(args)
            .map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a)))
            .join(' ');
        consoleArea.appendChild(line);
        consoleArea.scrollTop = consoleArea.scrollHeight;
    }

    console.log = function (...args) {
        origLog.apply(console, args);
        appendLog('#a8ccd4', args);
    };
    console.warn = function (...args) {
        origWarn.apply(console, args);
        appendLog('#e6d5a7', args);
    };
    console.error = function (...args) {
        origError.apply(console, args);
        appendLog('#e69a9a', args);
    };

    document.body.appendChild(container);
}
