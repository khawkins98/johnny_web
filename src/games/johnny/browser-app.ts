import type { DebugSequenceTools } from '../../bottle/debug-run-coordinator.ts';
import { runBrowserPresentation, type BrowserPresentationOptions } from '../../bottle/browser-presentation.ts';
import { setupDebugUI } from '../../bottle/debug-ui.ts';
import { johnnyCastaway } from './manifest.ts';
import { setupEnhancedUI, type EnhancedSequenceTools } from './ui/enhanced.ts';
import { setupSettingsUI, SOUND_SETTING_KEY } from './ui/settings.ts';
import { setupSceneFlowPanel, type SceneFlowSequenceTools } from './ui/scene-flow-panel.ts';
import { setupShareLink, type ShareLinkSequenceTools } from './ui/share-link.ts';
import { createHolidayOverlay, HOLIDAY_SETTING_KEY, HOLIDAY_THEME_OPTIONS } from './ui/holidays.ts';
import { createJohnnyStoryController } from './story-controller.ts';
import { runJohnnySequenceTransition } from './ui/transitions.ts';
import { runJohnnyWalk, runJohnnyPose } from './walking.ts';
import { createJohnnySelectionPresenter } from './island-presenter.ts';
import { bandForGag, gagFacts } from './story-steps.ts';
import { setupSaverMode } from './ui/saver-mode.ts';
import { PLAYING_EVENT } from './ui/loading-screen.ts';

// A time of day asked for from outside (a shared link, a pasted hash) may be one this gag cannot
// play at, or not a time at all. Whatever the route, the story only ever gets one it can show.
const withPlayableBand = (
    script: string,
    tagId: number,
    options?: { storyDay?: number; band?: string },
): { storyDay?: number; band?: string } | undefined =>
    options?.band == null ? options : { ...options, band: bandForGag(gagFacts({ script, tagId }), options.band) };

export const runJohnnyCastaway = (): Promise<void> => {
    const story = createJohnnyStoryController();
    // A `?saver` link: no title screen, straight to Full view (docs/screensaver-mode.md).
    const saver = setupSaverMode();
    return runBrowserPresentation({
        game: johnnyCastaway,
        setupDebugUI,
        setupEnhancedUI: (options) => {
            const ui = setupEnhancedUI({
                ...options,
                sequenceTools: options.sequenceTools as unknown as EnhancedSequenceTools | null,
                sceneFlow: options.sceneFlow as { open: () => void } | null,
            });
            window.dispatchEvent(new Event(PLAYING_EVENT));
            if (saver.armed) window.dispatchEvent(new Event('johnny-full-view'));
            return ui;
        },
        autoStart: () => saver.armed,
        setupSettingsUI,
        // The Timeline, plus the address bar following what is playing (same story tools).
        setupSceneFlowUI: (options) => {
            const panel = setupSceneFlowPanel({
                resolveEntry: options.resolveEntry,
                sequenceTools: options.sequenceTools as unknown as SceneFlowSequenceTools | null,
            });
            const share = setupShareLink({
                sequenceTools: options.sequenceTools as unknown as ShareLinkSequenceTools | null,
            });
            return {
                ...panel,
                destroy: () => {
                    share.destroy();
                    panel.destroy();
                },
            };
        },
        soundSettingKey: SOUND_SETTING_KEY,
        createBackgroundDecorator: createHolidayOverlay as BrowserPresentationOptions['createBackgroundDecorator'],
        selectScene: () =>
            story.next() as unknown as ReturnType<NonNullable<BrowserPresentationOptions['selectScene']>>,
        runSequenceTransition: ((options) =>
            runJohnnySequenceTransition(
                options as unknown as Parameters<typeof runJohnnySequenceTransition>[0],
            )) as BrowserPresentationOptions['runSequenceTransition'],
        runInterlude: ((options) =>
            runJohnnyWalk(
                options as unknown as Parameters<typeof runJohnnyWalk>[0],
            )) as BrowserPresentationOptions['runInterlude'],
        runPose: ((options) =>
            runJohnnyPose(
                options as unknown as Parameters<typeof runJohnnyPose>[0],
            )) as BrowserPresentationOptions['runPose'],
        createSelectionPresenter:
            createJohnnySelectionPresenter as BrowserPresentationOptions['createSelectionPresenter'],
        configureStoryRandom: (source) => story.setRandomSource(source),
        debugThemes: {
            label: 'Holiday Theme',
            storageKey: HOLIDAY_SETTING_KEY,
            options: HOLIDAY_THEME_OPTIONS,
        },
        debugSequence: {
            preview: (script: string, tagId: number, options: { storyDay?: number; band?: string }) =>
                story.preview(script, tagId, withPlayableBand(script, tagId, options)),
            planFrom: (script: string, tagId: number, options: { storyDay?: number; band?: string }) =>
                story.planFrom(script, tagId, withPlayableBand(script, tagId, options)),
            returnToLive: () => story.returnToLive(),
            holdPlace: (kind: string) => story.holdPlace(kind as 'preview' | 'visit'),
            keepVisit: (options: { storyDay: number; band: string; preview: boolean }) => story.keepVisit(options),
            clearRun: () => story.clearRun(),
            status: () => story.status(),
            snapshot: () => story.snapshot(),
            subscribeStatus: (listener: () => void) =>
                story.subscribeStatus(listener as Parameters<typeof story.subscribeStatus>[0]),
            describe: (script: string, tagId: number) => story.describe(script, tagId),
            // Story-day API consumed by the Settings "Story" section + the dev panel.
            getStoryDay: () => story.getStoryDay(),
            getStartTime: () => story.getStartTime(),
            setStoryDay: (day: number) => story.setStoryDay(day),
            advanceStoryDay: () => story.advanceStoryDay(),
            resetStory: () => story.resetStory(),
        } as unknown as DebugSequenceTools,
    });
};
