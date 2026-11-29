import type { BottleMountTargets, StorySequenceApi } from '../../bottle/game-package.ts';
import { runBrowserPresentation } from '../../bottle/browser-presentation.ts';
import { setupDebugUI } from '../../bottle/debug-ui.ts';
import { johnnyCastaway } from './manifest.ts';
import './ui/styles/index.ts';
import { setupEnhancedUI, type IslandLogSequenceTools } from './ui/enhanced.ts';
import { setupSettingsUI, SOUND_SETTING_KEY, type SettingsStoryController } from './ui/settings.ts';
import { createTimelineDialog, type TimelineSequenceTools } from './ui/timeline/timeline-dialog.ts';
import { setupShareLink, type ShareLinkSequenceTools } from './ui/share-link.ts';
import { createHolidayOverlay, HOLIDAY_SETTING_KEY, HOLIDAY_THEME_OPTIONS } from './ui/holidays.ts';
import { createJohnnyStoryController } from './story-controller.ts';
import { runJohnnySequenceTransition } from './ui/transitions.ts';
import { runJohnnyWalk, runJohnnyPose } from './walking.ts';
import { createJohnnySelectionPresenter } from './island-presenter.ts';
import { bandForGag, gagFacts } from './story-steps.ts';
import { setupSaverMode } from './ui/saver-mode.ts';
import { getSharedPreferencesStore, type PreferencesStore } from './state/preferences-store.ts';
import { createJohnnyUIState, type JohnnyUIState } from './state/ui-events.ts';
import { createUrlSyncService, type UrlSyncService } from './state/url-sync.ts';

interface JohnnyAppOptions {
    uiState?: JohnnyUIState;
    urlSync?: UrlSyncService;
    preferences?: PreferencesStore;
    doc?: Document;
    onDebugAdapterReady?: ((adapter: unknown) => void) | null;
}

// A time of day asked for from outside (a shared link, a pasted hash) may be one this gag cannot
// play at, or not a time at all. Whatever the route, the story only ever gets one it can show.
const withPlayableBand = (
    script: string,
    tagId: number,
    options?: { storyDay?: number; band?: string | null },
): { storyDay?: number; band?: string | null } | undefined =>
    options?.band == null ? options : { ...options, band: bandForGag(gagFacts({ script, tagId }), options.band) };

const resolveMountTargets = ({
    doc,
    uiState,
    urlSync,
    preferences,
    isSaverArmed,
}: {
    doc: Document;
    uiState: JohnnyUIState;
    urlSync: UrlSyncService;
    preferences: PreferencesStore;
    isSaverArmed: () => boolean;
}): BottleMountTargets => {
    const mainCanvas = doc.getElementById('mainCanvas');
    const canvas = doc.getElementById('canvas');
    if (!(mainCanvas instanceof HTMLCanvasElement) || !(canvas instanceof HTMLCanvasElement)) {
        throw new TypeError('Johnny Castaway requires #mainCanvas and #canvas elements');
    }
    const titlePicture = doc.getElementById('start-title-picture');
    const dataErrorOverlay = doc.getElementById('data-error');
    const filePicker = doc.getElementById('file-picker');

    return {
        mainCanvas,
        canvas,
        startOverlay: doc.getElementById('start-overlay'),
        titlePicture: titlePicture instanceof HTMLCanvasElement ? titlePicture : null,
        startPlayButton: doc.getElementById('start-play-btn'),
        startPictureButton: doc.getElementById('start-picture-btn'),
        startHelpButton: doc.getElementById('start-help-btn'),
        startHelp: doc.getElementById('start-help'),
        startSettingsButton: doc.getElementById('start-settings-btn'),
        dataErrorOverlay,
        dataErrorCard: doc.getElementById('data-error-card'),
        dataErrorDetail: dataErrorOverlay?.querySelector<HTMLElement>('.detail') ?? null,
        dataErrorInstruction: dataErrorOverlay?.querySelector<HTMLElement>('.instruction') ?? null,
        uploadInstruction: doc.getElementById('upload-instruction'),
        filePicker: filePicker instanceof HTMLInputElement ? filePicker : null,
        onOverlayChange: (overlay) => {
            if (overlay === 'title') uiState.setPlaying(false);
            uiState.setOverlay(overlay);
        },
        onPlaybackChange: (playing) => {
            uiState.setPlaying(playing);
            if (playing && isSaverArmed()) uiState.setFullView(true);
        },
        onStageHashChange: urlSync.onStageHashChange,
        initialStageHash: urlSync.getStageHash(),
        storage: preferences.asStorageAdapter(),
        isSoundEnabled: () => preferences.get(SOUND_SETTING_KEY) !== 'off',
    };
};

const adaptEnhancedSequenceTools = (api: StorySequenceApi | null | undefined): IslandLogSequenceTools | null => {
    if (!api) return null;
    const { status, subscribeStatus, startRun, getStoryDay, setStoryDay } = api;
    return {
        ...(status ? { status: () => status.call(api) } : {}),
        ...(subscribeStatus ? { subscribeStatus: (listener) => subscribeStatus.call(api, listener) } : {}),
        ...(startRun ? { startRun: (request) => startRun.call(api, request) } : {}),
        ...(getStoryDay ? { getStoryDay: () => getStoryDay.call(api) } : {}),
        ...(setStoryDay ? { setStoryDay: (day) => setStoryDay.call(api, day) } : {}),
    };
};

const adaptSettingsStoryController = (api: StorySequenceApi | null | undefined): SettingsStoryController | null => {
    if (!api) return null;
    const { getStoryDay, resetStory } = api;
    return {
        ...(getStoryDay ? { getStoryDay: () => getStoryDay.call(api) } : {}),
        ...(resetStory ? { resetStory: () => resetStory.call(api) } : {}),
    };
};

const adaptTimelineSequenceTools = (api: StorySequenceApi | null | undefined): TimelineSequenceTools | null => {
    if (!api) return null;
    const { preview, status, subscribeStatus, startRun, keepVisit, getStoryDay, getStartTime, snapshot } = api;
    return {
        preview: (script, tagId, options) => {
            const selection = preview.call(api, script, tagId, options);
            return selection ? { titleState: selection.titleState } : null;
        },
        ...(status ? { status: () => status.call(api) } : {}),
        ...(subscribeStatus ? { subscribeStatus: (listener) => subscribeStatus.call(api, listener) } : {}),
        ...(startRun ? { startRun: (request) => startRun.call(api, request) } : {}),
        ...(keepVisit ? { keepVisit: () => keepVisit.call(api) } : {}),
        ...(getStoryDay ? { getStoryDay: () => getStoryDay.call(api) } : {}),
        ...(getStartTime ? { getStartTime: () => getStartTime.call(api) } : {}),
        ...(snapshot ? { snapshot: () => snapshot.call(api) } : {}),
    };
};

const adaptShareLinkSequenceTools = (api: StorySequenceApi | null | undefined): ShareLinkSequenceTools | null => {
    if (!api) return null;
    const { subscribeStatus, startRun } = api;
    return {
        ...(subscribeStatus ? { subscribeStatus: (listener) => subscribeStatus.call(api, listener) } : {}),
        ...(startRun ? { startRun: (request) => startRun.call(api, request) } : {}),
    };
};

export const runJohnnyCastaway = ({
    uiState = createJohnnyUIState(),
    urlSync = createUrlSyncService(),
    preferences = getSharedPreferencesStore(),
    doc = document,
    onDebugAdapterReady = null,
}: JohnnyAppOptions = {}): Promise<void> => {
    const resetStorage = urlSync.consumeResetParam();
    const story = createJohnnyStoryController({ preferences });
    // A `?saver` link: no title screen, straight to Full view (docs/screensaver-mode.md).
    const saver = setupSaverMode({ uiState, urlSync });
    const mountTargets = resolveMountTargets({
        doc,
        uiState,
        urlSync,
        preferences,
        isSaverArmed: () => saver.armed,
    });

    return runBrowserPresentation({
        game: johnnyCastaway,
        mountTargets,
        resetStorage,
        soundSettingKey: SOUND_SETTING_KEY,
        debugStoryDayKey: 'jc-debug-story-day',
        onDebugAdapterReady,
        setupDebugUI,
        setupEnhancedUI: (options) => {
            const ui = setupEnhancedUI({
                settings: options.settings,
                sceneFlow: options.sceneFlow,
                resolveEntry: options.resolveEntry,
                sequenceTools: adaptEnhancedSequenceTools(options.sequenceTools),
                preferences,
                uiState,
            });
            uiState.setPlaying(true);
            if (saver.armed) uiState.setFullView(true);
            return ui;
        },
        autoStart: () => saver.armed,
        setupSettingsUI: (options) =>
            setupSettingsUI({
                getAudioManager: options.getAudioManager,
                onRestart: options.onRestart,
                onOpenDebugPanel: options.onOpenDebugPanel,
                storyController: adaptSettingsStoryController(options.storyController),
                preferences,
                uiState,
            }),
        // The Timeline, plus the address bar following what is playing (same story tools).
        setupSceneFlowUI: (options) => {
            const panel = createTimelineDialog({
                resolveEntry: options.resolveEntry,
                sequenceTools: adaptTimelineSequenceTools(options.sequenceTools),
                preferences,
                uiState,
            });
            const share = setupShareLink({
                sequenceTools: adaptShareLinkSequenceTools(options.sequenceTools),
                urlSync,
            });
            return {
                ...panel,
                destroy: () => {
                    share.destroy();
                    panel.destroy();
                },
            };
        },
        createBackgroundDecorator: ({ resourceProvider }) =>
            createHolidayOverlay({
                resourceProvider,
                storage: preferences.asStorageAdapter(),
            }),
        selectScene: () => story.next(),
        runSequenceTransition: (options) => runJohnnySequenceTransition(options),
        runInterlude: (options) => runJohnnyWalk(options),
        runPose: (options) =>
            runJohnnyPose({
                ...options,
                pose:
                    options.pose && options.pose.spot != null && options.pose.heading != null
                        ? { spot: options.pose.spot, heading: options.pose.heading }
                        : null,
            }),
        createSelectionPresenter: createJohnnySelectionPresenter,
        configureStoryRandom: (source) => story.setRandomSource(source),
        debugThemes: {
            label: 'Holiday Theme',
            storageKey: HOLIDAY_SETTING_KEY,
            options: HOLIDAY_THEME_OPTIONS,
        },
        debugSequence: {
            preview: (script, tagId, options) => story.preview(script, tagId, withPlayableBand(script, tagId, options)),
            planFrom: (script, tagId, options) =>
                story.planFrom(script, tagId, withPlayableBand(script, tagId, options)),
            returnToLive: () => story.returnToLive(),
            holdPlace: (kind) => story.holdPlace(kind === 'visit' ? 'visit' : 'preview'),
            keepVisit: (options) => story.keepVisit(options),
            clearRun: () => story.clearRun(),
            status: () => story.status(),
            snapshot: () => story.snapshot(),
            subscribeStatus: (listener) => story.subscribeStatus(listener),
            describe: (script, tagId) => story.describe(script, tagId),
            // Story-day API consumed by the Settings "Story" section + the dev panel.
            getStoryDay: () => story.getStoryDay(),
            getStartTime: () => story.getStartTime(),
            setStoryDay: (day) => story.setStoryDay(day),
            advanceStoryDay: () => story.advanceStoryDay(),
            resetStory: () => story.resetStory(),
        },
    });
};
