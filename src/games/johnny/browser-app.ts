import type { BottleMountTargets } from '../../bottle/game-package.ts';
import { runBrowserPresentation } from '../../bottle/browser-presentation.ts';
import { setupDebugUI } from '../../bottle/debug-ui.ts';
import { johnnyCastaway } from './manifest.ts';
import './ui/styles/index.ts';
import { setupEnhancedUI } from './ui/enhanced.ts';
import { setupSettingsUI, SOUND_SETTING_KEY } from './ui/settings.ts';
import { createTimelineDialog } from './ui/timeline/timeline-dialog.ts';
import { deleteCardFaceCache } from './ui/story-card-faces.ts';
import { setupShareLink } from './ui/share-link.ts';
import { createHolidayOverlay, HOLIDAY_SETTING_KEY, HOLIDAY_THEME_OPTIONS } from './ui/holidays.ts';
import { createJohnnyStoryController, tidePhaseFor } from './story-controller.ts';
import { runJohnnySequenceTransition } from './ui/transitions.ts';
import { runJohnnyWalk, runJohnnyPose } from './walking.ts';
import { createJohnnySelectionPresenter } from './island-presenter.ts';
import { bandForGag, bandForPhase, gagFacts } from './story-steps.ts';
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
    const win = (doc.defaultView ?? window) as Window & typeof globalThis;
    const isCanvasElement = (el: Element | null): el is HTMLCanvasElement =>
        (typeof win.HTMLCanvasElement === 'function' && el instanceof win.HTMLCanvasElement) ||
        el instanceof HTMLCanvasElement;
    const isInputElement = (el: Element | null): el is HTMLInputElement =>
        (typeof win.HTMLInputElement === 'function' && el instanceof win.HTMLInputElement) ||
        el instanceof HTMLInputElement;

    const mainCanvas = doc.getElementById('mainCanvas');
    const canvas = doc.getElementById('canvas');
    if (!isCanvasElement(mainCanvas) || !isCanvasElement(canvas)) {
        throw new TypeError('Johnny Castaway requires #mainCanvas and #canvas elements');
    }
    const titlePicture = doc.getElementById('start-title-picture');
    const dataErrorOverlay = doc.getElementById('data-error');
    const filePicker = doc.getElementById('file-picker');

    return {
        mainCanvas,
        canvas,
        startOverlay: doc.getElementById('start-overlay'),
        titlePicture: isCanvasElement(titlePicture) ? titlePicture : null,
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
        filePicker: isInputElement(filePicker) ? filePicker : null,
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

export const runJohnnyCastaway = async ({
    uiState = createJohnnyUIState(),
    urlSync = createUrlSyncService(),
    preferences = getSharedPreferencesStore(),
    doc = document,
    onDebugAdapterReady = null,
}: JohnnyAppOptions = {}): Promise<void> => {
    const resetStorage = urlSync.isResetRequested();
    const story = createJohnnyStoryController({ preferences });
    // A band marks a temporary visit for Go back and Stay here. Older links omit
    // the time, so use the story clock when the gag can play at that time.
    const withPlayableBand = (script: string, tagId: number, options?: { storyDay?: number; band?: string | null }) => {
        const wanted =
            options?.band ?? bandForPhase(tidePhaseFor(new Date(), preferences.get('jc-start-time-hhmm')))?.id;
        return { ...options, band: bandForGag(gagFacts({ script, tagId }), wanted) };
    };

    // A `?saver` link: no title screen, straight to Full view (docs/screensaver-mode.md).
    const saver = setupSaverMode({
        doc,
        ...(doc.defaultView ? { win: doc.defaultView } : {}),
        uiState,
        urlSync,
    });
    try {
        const mountTargets = resolveMountTargets({
            doc,
            uiState,
            urlSync,
            preferences,
            isSaverArmed: () => saver.armed,
        });

        await runBrowserPresentation({
            game: johnnyCastaway,
            mountTargets,
            resetStorage,
            onResetStorageComplete: () => {
                urlSync.consumeResetParam();
                void deleteCardFaceCache();
            },
            onMountTeardown: () => saver.destroy(),
            soundSettingKey: SOUND_SETTING_KEY,
            debugStoryDayKey: 'jc-debug-story-day',
            onDebugAdapterReady,
            setupDebugUI,
            setupEnhancedUI: (options) => {
                const ui = setupEnhancedUI({
                    ...options,
                    preferences,
                    uiState,
                });
                if (saver.armed) uiState.setFullView(true);
                return ui;
            },
            autoStart: () => saver.armed,
            setupSettingsUI: (options) =>
                setupSettingsUI({
                    ...options,
                    preferences,
                    uiState,
                }),
            // The Timeline, plus the address bar following what is playing (same story tools).
            setupSceneFlowUI: (options) => {
                const panel = createTimelineDialog({
                    resolveEntry: options.resolveEntry,
                    sequenceTools: options.sequenceTools,
                    preferences,
                    uiState,
                });
                const share = setupShareLink({
                    sequenceTools: options.sequenceTools,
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
            sequence: {
                preview: (script, tagId, options) =>
                    story.preview(script, tagId, withPlayableBand(script, tagId, options)),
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
    } finally {
        saver.destroy();
    }
};
