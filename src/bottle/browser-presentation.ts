import { browserPlayback } from '../dgds/hosts/browser-playback.ts';
import { drawScreen, buildSpriteCanvas, type SpriteImageLike } from '../dgds/hosts/canvas-graphics.ts';
import type { BrowserAudioManager } from '../dgds/hosts/browser-audio-manager.ts';
import { startProcess, stopProcess } from '../dgds/hosts/browser-process.ts';
import { createSoftwareSurface, type DgdsSurface } from '../dgds/scripting/surface.ts';
import type { ResourceProvider } from '../dgds/resource-provider.ts';
import type { LoadedAdsResource } from '../dgds/resources/ads.ts';
import { createBrowserPresentationPolicy } from '../dgds/hosts/browser-presentation-policy.ts';
import { createDebugRunCoordinator, type DebugRunAttempt } from './debug-run-coordinator.ts';
import { withHostBackground } from './host-background.ts';
import { diagnostics } from '../dgds/hosts/browser-diagnostics.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import { faithfulRandomFromArchive, type FaithfulRng } from '../dgds/scripting/faithful-rng.ts';
import type { BackgroundDecorator, BackgroundDecoratorState } from '../dgds/hosts/browser-frame-presenter.ts';
import type { DgdsTitleState } from '../dgds/scripting/runtime.ts';
import {
    abortReason,
    createBottleSessionController,
    readTitleStoryDay,
    type BottleMountTargets,
    type BottleOverlayKind,
    type BottleStorageAdapter,
    type GamePackageDefinition,
    type StorySequenceApi,
    type StorySequenceSelection,
} from './game-package.ts';
import type { DebugThemeConfig, DebugUIHandle, SetupDebugUIOptions } from './debug-ui.ts';
import type { ChildScenePreviewRoute } from '../dgds/hosts/preview-route-stepper.ts';
import {
    resolvePresentationCallbacks,
    waitForStart,
    type BrowserPresentationSettingsHandle,
} from './browser-presentation-start.ts';
import {
    acquireMountSession,
    loadBrowserPresentationResources,
    MountSupersededError,
    requireBrowserPresentationPackage,
    type titleArtworkBounds,
} from './presentation-resources.ts';

export { waitForStart } from './browser-presentation-start.ts';

interface BrowserSelection {
    readonly script?: string;
    readonly tagId?: number | null;
    readonly titleState?: DgdsTitleState | Record<string, unknown> | null;
    readonly walk?: object | null;
    readonly pose?: object | null;
    readonly sequenceEnd?: boolean;
    readonly transition?: number | null;
    readonly previewRoute?: ChildScenePreviewRoute;
}

interface BrowserSceneFlowHandle {
    open: () => void;
    destroy?: () => void;
}

interface BrowserSequenceTransitionOptions {
    type?: number;
    context: CanvasRenderingContext2D;
    mainContext: CanvasRenderingContext2D;
    signal?: AbortSignal | null;
}

interface BrowserInterludeOptions<TSelection extends BrowserSelection = BrowserSelection> {
    script?: TSelection['script'];
    tagId?: TSelection['tagId'];
    titleState?: TSelection['titleState'];
    walk?: TSelection['walk'];
    pose?: TSelection['pose'];
    sequenceEnd?: TSelection['sequenceEnd'];
    transition?: TSelection['transition'];
    previewRoute?: TSelection['previewRoute'];
    archiveBuffer: ArrayBuffer;
    resourceProvider: ResourceProvider;
    context: CanvasRenderingContext2D;
    mainContext: CanvasRenderingContext2D;
    presentBackground: () => boolean;
    signal: AbortSignal | null;
    record: (type: string, data?: Record<string, unknown>) => void;
    storyRandom?: FaithfulRng | null;
}

interface BrowserPresentationOptions<TSelection extends BrowserSelection = BrowserSelection> {
    game: GamePackageDefinition;
    mountTargets: BottleMountTargets;
    resetStorage?: boolean;
    onResetStorageComplete?: () => void;
    onStartReady?: (start: () => void) => void;
    onMountTeardown?: () => void;
    signal?: AbortSignal;
    storage?: BottleStorageAdapter | null;
    isSoundEnabled?: () => boolean;
    soundSettingKey?: string;
    onOverlayChange?: (overlay: BottleOverlayKind) => void;
    onPlaybackChange?: (playing: boolean) => void;
    onStageHashChange?: (hash: string) => void;
    initialStageHash?: string;
    debugStoryDayKey?: string;
    onDebugAdapterReady?: ((adapter: unknown) => void) | null;
    setupDebugUI?: (options: SetupDebugUIOptions) => DebugUIHandle | void;
    setupEnhancedUI?: (options: {
        settings: BrowserPresentationSettingsHandle;
        sequenceTools?: StorySequenceApi | null;
        sceneFlow?: BrowserSceneFlowHandle | null;
        resolveEntry: (name: string) => unknown;
        isCurrentMount?: () => boolean;
    }) => { destroy: () => void } | null;
    setupSettingsUI: (options: {
        getAudioManager: () => BrowserAudioManager | null;
        onRestart: () => void;
        storyController?: StorySequenceApi | null;
        onOpenDebugPanel?: () => void;
    }) => BrowserPresentationSettingsHandle;
    setupSceneFlowUI?: (options: {
        resolveEntry: (name: string) => unknown;
        sequenceTools?: StorySequenceApi | null;
    }) => BrowserSceneFlowHandle | null;
    createBackgroundDecorator?: (options: { resourceProvider: ResourceProvider }) => BackgroundDecorator | null;
    selectScene?: ((options: { resourceProvider: ResourceProvider }) => TSelection) | null;
    runSequenceTransition?: ((options: BrowserSequenceTransitionOptions) => Promise<unknown>) | null;
    runInterlude?: ((options: BrowserInterludeOptions<TSelection>) => Promise<unknown>) | null;
    runPose?: ((options: BrowserInterludeOptions<TSelection>) => Promise<unknown>) | null;
    createSelectionPresenter?:
        | ((options: {
              resourceProvider: ResourceProvider;
              game: GamePackageDefinition;
              presentationPolicy: ReturnType<typeof createBrowserPresentationPolicy>;
          }) => (selection: TSelection, context: CanvasRenderingContext2D) => BackgroundDecoratorState | null)
        | null;
    configureStoryRandom?: (rng: FaithfulRng) => void;
    debugThemes?: DebugThemeConfig | null;
    debugSequence?: StorySequenceApi | null;
    autoStart?: () => boolean;
}

// OPT IN: the engine's RANDOM (ADS weighted scene pick) can be driven by a
// bit-faithful reproduction of the original binary's baked lagged-Fibonacci
// stream (see tools/faithfulness-oracle/rng-port.md). This reproduces the
// generator and ADS mapping, not a live boot's timing-dependent choices. Only the
// Confirmed host decisions and ADS RANDOM consume this one stream. Cosmetic
// randomness (cloud spawn/drift, the SET_TIMER
// sleep, day-ocean tint) stays on Math.random because their draw mappings or
// wall-clock interleave are not yet reproducibly traced. `?faithfulRng=on` enables
// this experimental path.
const faithfulRngEnabled = () => {
    try {
        return new URLSearchParams(globalThis.location?.search ?? '').get('faithfulRng') === 'on';
    } catch {
        return false;
    }
};

const isLoadedAdsResource = (value: unknown): value is LoadedAdsResource =>
    typeof value === 'object' && value !== null && 'resources' in value && 'scenes' in value;

const isDgdsTitleState = (value: unknown): value is DgdsTitleState =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const asDiagnosticRecord = (value: object): Record<string, unknown> => ({ ...value });

const linkSignals = (
    primary: AbortSignal,
    secondary?: AbortSignal | null,
): { readonly signal: AbortSignal; readonly cleanup: () => void } => {
    if (!secondary) {
        return { signal: primary, cleanup: () => {} };
    }
    const linked = new AbortController();
    const abortFrom = (source: AbortSignal) => {
        if (!linked.signal.aborted) {
            linked.abort(abortReason(source));
        }
    };
    if (primary.aborted) {
        abortFrom(primary);
        return { signal: linked.signal, cleanup: () => {} };
    }
    if (secondary.aborted) {
        abortFrom(secondary);
        return { signal: linked.signal, cleanup: () => {} };
    }
    const onPrimary = () => abortFrom(primary);
    const onSecondary = () => abortFrom(secondary);
    primary.addEventListener('abort', onPrimary, { once: true });
    secondary.addEventListener('abort', onSecondary, { once: true });
    return {
        signal: linked.signal,
        cleanup: () => {
            primary.removeEventListener('abort', onPrimary);
            secondary.removeEventListener('abort', onSecondary);
        },
    };
};

const runCleanup = (label: string, fn: () => void): void => {
    try {
        fn();
    } catch (err) {
        browserLogger.warn(`[DGDS] Failed during ${label}:`, err);
    }
};

const renderTitlePicture = (
    mountTargets: BottleMountTargets,
    title: SpriteImageLike,
    titleBounds: ReturnType<typeof titleArtworkBounds>,
): void => {
    const titlePicture = mountTargets.titlePicture ?? null;
    if (!titlePicture) return;
    const titleCanvas = buildSpriteCanvas(title);
    const { x, y, width, height } = titleBounds || { x: 0, y: 0, width: title.width, height: title.height };
    titlePicture.width = width;
    titlePicture.height = height;
    if (titleCanvas) {
        titlePicture.getContext('2d')!.drawImage(titleCanvas, x, y, width, height, 0, 0, width, height);
    }
};

interface SelectionCycleContext<TSelection extends BrowserSelection> {
    readonly game: GamePackageDefinition;
    readonly activityScript: string;
    readonly resourceProvider: ResourceProvider;
    readonly sndBuf: ArrayBuffer;
    readonly context: CanvasRenderingContext2D;
    readonly mainContext: CanvasRenderingContext2D;
    readonly audioManager: BrowserAudioManager | null;
    readonly presentationPolicy: ReturnType<typeof createBrowserPresentationPolicy>;
    readonly backgroundDecorator: BackgroundDecorator | null;
    readonly selectionPresenter:
        ((selection: TSelection, context: CanvasRenderingContext2D) => BackgroundDecoratorState | null) | null;
    readonly selectScene: BrowserPresentationOptions<TSelection>['selectScene'];
    readonly runInterlude: BrowserPresentationOptions<TSelection>['runInterlude'];
    readonly runPose: BrowserPresentationOptions<TSelection>['runPose'];
    readonly runSequenceTransition: BrowserPresentationOptions<TSelection>['runSequenceTransition'];
    readonly faithfulRandom: FaithfulRng | null;
    readonly faithfulPick: FaithfulRng['pick'] | null;
    readonly session: ReturnType<typeof createBottleSessionController<StorySequenceSelection>>;
    readonly debugRuns: ReturnType<typeof createDebugRunCoordinator>;
    readonly runtimeOwner: object;
    readonly setOwnsRuntime: (owned: boolean) => void;
    readonly mountSignal: AbortSignal;
    readonly isActive: () => boolean;
}

const runSelectionCycle = async <TSelection extends BrowserSelection>(
    ctx: SelectionCycleContext<TSelection>,
    sharedRaster: DgdsSurface,
): Promise<{ outcome: { reason: string }; sharedRaster: DgdsSurface }> => {
    const {
        game,
        activityScript,
        resourceProvider,
        sndBuf,
        context,
        mainContext,
        audioManager,
        presentationPolicy,
        backgroundDecorator,
        selectionPresenter,
        selectScene,
        runInterlude,
        runPose,
        runSequenceTransition,
        faithfulRandom,
        faithfulPick,
        session,
        debugRuns,
        runtimeOwner,
        setOwnsRuntime,
        mountSignal,
        isActive,
    } = ctx;
    const attempt: DebugRunAttempt | null = debugRuns?.beginAttempt() ?? null;
    const { signal: cycleSignal, cleanup: cleanupCycleSignal } = linkSignals(mountSignal, attempt?.signal);
    try {
        if (!isActive()) {
            return { outcome: { reason: 'aborted' }, sharedRaster };
        }
        const override = debugRuns?.takeOverride() || (session.takeNextSelectionOverride() as TSelection | null);
        const selection = (override || selectScene?.({ resourceProvider }) || {}) as TSelection;
        debugRuns?.activate(selection);
        const script = selection.script || activityScript;
        const tagId = selection.tagId ?? null;
        const storyDay = readTitleStoryDay(selection.titleState) ?? null;
        diagnostics.record('host-event', {
            phase: 'selected',
            script,
            tagId,
            storyDay,
            hasWalk: Boolean(selection.walk),
            sequenceEnd: Boolean(selection.sequenceEnd),
        });

        const presentSelectionBackground = () => {
            mainContext.clearRect(0, 0, 640, 480);
            const presentationState = selectionPresenter?.(selection, mainContext);
            if (presentationState) backgroundDecorator?.(presentationState, mainContext);
            return Boolean(presentationState);
        };
        const hasPersistentBackground = presentSelectionBackground();

        if (selection.walk && runInterlude) {
            diagnostics.record('host-interlude', {
                phase: 'start',
                interlude: 'walk',
                ...asDiagnosticRecord(selection.walk),
            });
            await runInterlude({
                ...selection,
                archiveBuffer: sndBuf,
                resourceProvider,
                context,
                mainContext,
                presentBackground: presentSelectionBackground,
                signal: cycleSignal,
                record: (type: string, data?: Record<string, unknown>) => diagnostics.record(type, data),
                storyRandom: faithfulRandom,
            });
            diagnostics.record('host-interlude', {
                phase: cycleSignal.aborted ? 'aborted' : 'complete',
                interlude: 'walk',
            });
        }

        if (!isActive() || (attempt && debugRuns?.interrupted(attempt))) {
            const outcome = {
                reason: !isActive() ? 'aborted' : String(debugRuns?.interruptionReason(attempt!) ?? 'aborted'),
            };
            return { outcome, sharedRaster };
        }

        if (hasPersistentBackground) presentSelectionBackground();
        else mainContext.clearRect(0, 0, 640, 480);

        let outcome: { reason: string };
        // A pure-pose scene (binary adsId 0xFF) has no ADS runtime: stand Johnny
        // at the spot/heading from the walk sheet for an idle, then continue.
        if (selection.pose && runPose) {
            diagnostics.record('host-event', {
                phase: 'pose',
                ...asDiagnosticRecord(selection.pose),
            });
            const done = await runPose({
                ...selection,
                archiveBuffer: sndBuf,
                resourceProvider,
                context,
                mainContext,
                presentBackground: presentSelectionBackground,
                signal: cycleSignal,
                record: (type: string, data?: Record<string, unknown>) => diagnostics.record(type, data),
            });
            outcome = { reason: !isActive() || !done ? 'aborted' : 'completed' };
            diagnostics.record('host-event', {
                phase: 'pose-stop',
                ...asDiagnosticRecord(selection.pose),
                reason: outcome.reason,
            });
        } else {
            const resolvedData = resourceProvider.resolve(script);
            const data = isLoadedAdsResource(resolvedData) ? resolvedData : null;

            outcome = await new Promise<{ reason: string }>((resolve, reject) => {
                if (!isActive()) {
                    resolve({ reason: 'aborted' });
                    return;
                }
                setOwnsRuntime(true);
                try {
                    startProcess({
                        type: 'ADS',
                        owner: runtimeOwner,
                        context,
                        mainContext,
                        data,
                        ...(faithfulPick ? { faithfulPick } : {}),
                        ...(faithfulRandom ? { storyRandom: faithfulRandom } : {}),
                        resourceProvider,
                        backgroundDecorator: hasPersistentBackground
                            ? withHostBackground({
                                  presentHost: (target) => selectionPresenter?.(selection, target) ?? null,
                                  backgroundDecorator,
                              })
                            : backgroundDecorator,
                        game,
                        audioManager,
                        adsSceneTag: tagId,
                        singleAdsScene: tagId !== null,
                        ...(selection.previewRoute ? { previewRoute: selection.previewRoute } : {}),
                        titleState: isDgdsTitleState(selection.titleState) ? selection.titleState : null,
                        hostManagedTransitions: Boolean(selectScene),
                        presentationPolicy,
                        surface: sharedRaster,
                        onComplete: (result) => {
                            // Keep ownership while a completed runtime's final frame remains retained on screen.
                            setOwnsRuntime(result?.reason === 'completed');
                            resolve(result);
                        },
                    });
                } catch (err) {
                    stopProcess('error', runtimeOwner);
                    setOwnsRuntime(false);
                    reject(err);
                }
            });
            diagnostics.record('host-event', { phase: 'runtime-stop', script, tagId, reason: outcome?.reason });
        }

        if (
            outcome?.reason === 'completed' &&
            selection.sequenceEnd &&
            runSequenceTransition &&
            isActive() &&
            !(attempt && debugRuns?.interrupted(attempt))
        ) {
            diagnostics.record('host-interlude', { phase: 'start', interlude: 'transition' });
            await runSequenceTransition({
                type: typeof selection.transition === 'number' ? selection.transition : undefined,
                context,
                mainContext,
                signal: cycleSignal,
            });
            diagnostics.record('host-interlude', {
                phase: cycleSignal.aborted ? 'aborted' : 'complete',
                interlude: 'transition',
            });
        }

        let nextRaster = sharedRaster;
        if (outcome?.reason === 'completed' && selection.sequenceEnd && isActive()) {
            // The sequence just ended: the next do-while iteration (if any) starts a
            // new, unrelated story day via story-controller's buildSequence(). Give
            // it a fresh raster so no pixels from this sequence can leak into the
            // next, whether or not a wipe transition actually ran above.
            nextRaster = createSoftwareSurface();
        }
        if (!isActive()) {
            outcome = { reason: 'aborted' };
        } else if (attempt && debugRuns?.interrupted(attempt)) {
            outcome = { reason: String(debugRuns.interruptionReason(attempt) ?? 'aborted') };
        }
        return { outcome, sharedRaster: nextRaster };
    } finally {
        cleanupCycleSignal();
        if (attempt) debugRuns?.endAttempt(attempt);
    }
};

/**
 * Run one packaged, non-interactive DGDS presentation in a browser.
 *
 * The game package supplies title/version resource knowledge. UI factories are
 * injected because settings and enhancements belong to the title/application,
 * not to the faithful DGDS machine.
 */
export const runBrowserPresentation = async <TSelection extends BrowserSelection = BrowserSelection>({
    game,
    mountTargets,
    resetStorage = false,
    onResetStorageComplete,
    onStartReady,
    onMountTeardown,
    signal,
    storage,
    isSoundEnabled,
    soundSettingKey,
    onOverlayChange,
    onPlaybackChange,
    onStageHashChange,
    initialStageHash,
    debugStoryDayKey,
    onDebugAdapterReady = null,
    setupDebugUI = () => {},
    setupEnhancedUI = () => null,
    setupSettingsUI,
    setupSceneFlowUI = () => null,
    createBackgroundDecorator = () => null,
    selectScene = null,
    runSequenceTransition = null,
    runInterlude = null,
    runPose = null,
    createSelectionPresenter = null,
    configureStoryRandom = () => {},
    debugThemes = null,
    debugSequence = null,
    autoStart = () => false,
}: BrowserPresentationOptions<TSelection>): Promise<void> => {
    if (!game) throw new TypeError('Bottle browser host requires a game package');
    if (typeof setupSettingsUI !== 'function') {
        throw new TypeError('Bottle browser host requires a settings UI factory');
    }
    if (!mountTargets?.mainCanvas || !mountTargets?.canvas) {
        throw new TypeError('Bottle browser host requires mountTargets.mainCanvas and mountTargets.canvas');
    }
    requireBrowserPresentationPackage(game);

    const {
        resolvedStorage,
        notifyOverlay,
        notifyPlayback,
        resolvedOnStageHashChange,
        resolvedInitialStageHash,
        resolvedIsSoundEnabled,
    } = resolvePresentationCallbacks({
        mountTargets,
        storage,
        isSoundEnabled,
        soundSettingKey,
        onOverlayChange,
        onPlaybackChange,
        onStageHashChange,
        initialStageHash,
    });

    const mountSession = acquireMountSession(signal);
    const runtimeOwner = {};
    let ownsRuntime = false;
    const stopOwnedRuntime = (reason = 'stopped'): boolean => {
        if (!ownsRuntime) return false;
        ownsRuntime = false;
        return stopProcess(reason, runtimeOwner);
    };
    let audioManager: BrowserAudioManager | null = null;
    let stopGestureResume: (() => void) | null = null;
    let unsubscribePlayback: (() => void) | null = null;
    let enhancedUI: { destroy: () => void } | null = null;
    let debugUI: DebugUIHandle | null = null;
    let sceneFlow: BrowserSceneFlowHandle | null = null;
    let settings: BrowserPresentationSettingsHandle | null = null;
    let session: ReturnType<typeof createBottleSessionController<StorySequenceSelection>> | null = null;
    let debugRuns: ReturnType<typeof createDebugRunCoordinator> | null = null;
    let mountTeardownDone = false;
    let playbackActive = false;
    const setPlaybackActive = (playing: boolean): void => {
        if (playbackActive === playing) return;
        playbackActive = playing;
        notifyPlayback?.(playing);
    };
    const settlePlayback = ({
        resetController = false,
        stopActiveNotification = false,
    }: {
        resetController?: boolean;
        stopActiveNotification?: boolean;
    }): void => {
        const isCurrent = mountSession.isCurrent();
        if (resetController && isCurrent) {
            browserPlayback.reset();
        }
        if (stopActiveNotification && playbackActive) {
            if (isCurrent) setPlaybackActive(false);
            else playbackActive = false;
        }
    };

    const teardownSessionHud = (): void => {
        if (stopGestureResume) {
            const stop = stopGestureResume;
            stopGestureResume = null;
            runCleanup('gesture resume stop', stop);
        }
        if (enhancedUI) {
            const handle = enhancedUI;
            enhancedUI = null;
            runCleanup('enhanced UI destroy', () => {
                handle.destroy();
            });
        }
    };

    const teardownPresentationUi = (): void => {
        if (unsubscribePlayback) {
            const unsubscribe = unsubscribePlayback;
            unsubscribePlayback = null;
            runCleanup('playback unsubscription', unsubscribe);
        }
        teardownSessionHud();
        if (settings) {
            const handle = settings;
            settings = null;
            runCleanup('settings destroy', () => {
                handle.destroy?.();
            });
        }
        if (debugUI) {
            const handle = debugUI;
            debugUI = null;
            runCleanup('debug UI destroy', () => {
                handle.destroy();
            });
        }
        if (sceneFlow) {
            const handle = sceneFlow;
            sceneFlow = null;
            runCleanup('scene flow destroy', () => {
                handle.destroy?.();
            });
        }
        if (onMountTeardown && !mountTeardownDone) {
            mountTeardownDone = true;
            runCleanup('mount teardown', onMountTeardown);
        }
    };

    const onMountAbort = () => {
        session?.stopRuntime('aborted');
        teardownPresentationUi();
        try {
            setPlaybackActive(false);
        } catch (err) {
            browserLogger.warn('[DGDS] Failed to notify playback stop on abort:', err);
        }
        audioManager?.stopAll?.();
    };
    mountSession.signal.addEventListener('abort', onMountAbort, { once: true });

    try {
        if (mountSession.signal.aborted) {
            if (mountSession.signal.reason instanceof MountSupersededError) return;
            throw abortReason(mountSession.signal);
        }

        // Establish fresh playback state at mount handoff because superseded mounts
        // intentionally skip resetting browserPlayback during late teardown.
        browserPlayback.reset();

        const mainCanvas = mountTargets.mainCanvas;
        const mainContext = mainCanvas.getContext('2d')!;
        mainContext.clearRect(0, 0, 640, 480);

        const base = import.meta.env.BASE_URL;
        const loaded = await loadBrowserPresentationResources({
            game,
            mountTargets,
            resetStorage,
            baseUrl: base,
            onOverlayChange: notifyOverlay,
            onResetStorageComplete,
            mountSession,
            overlaySignal: signal ?? null,
        });
        if (!loaded || !mountSession.isOwner()) return;

        const { sndBuf, resourceProvider, introRes, title, titleBounds } = loaded;

        // One faithful stream shared across the whole session (matches the binary's
        // single generator). Opt-in: its pick() drives ADS RANDOM choices. We
        // Expose pick() to DGDS as faithfulPick, and the typed raw source to Johnny's
        // controller/walker. It is deliberately not state.random, so cosmetic and
        // unconfirmed timer draws cannot perturb the authored stream.
        let faithfulRandom: FaithfulRng | null = null;
        let faithfulPick: FaithfulRng['pick'] | null = null;
        if (faithfulRngEnabled()) {
            try {
                faithfulRandom = faithfulRandomFromArchive(new Uint8Array(sndBuf));
                faithfulPick = faithfulRandom.pick;
                configureStoryRandom(faithfulRandom);
                browserLogger.log('[DGDS] Experimental faithful RNG enabled for confirmed authored choices');
            } catch (err) {
                faithfulRandom = null;
                faithfulPick = null;
                browserLogger.warn('[DGDS] Faithful RNG unavailable, using default random sources', err);
            }
        }

        const presentationPolicy = createBrowserPresentationPolicy({ storage: resolvedStorage });
        const backgroundDecorator = createBackgroundDecorator?.({ resourceProvider }) ?? null;
        const selectionPresenter = createSelectionPresenter?.({ resourceProvider, game, presentationPolicy }) || null;

        session = createBottleSessionController<StorySequenceSelection>({ stopRuntime: stopOwnedRuntime });
        debugRuns = createDebugRunCoordinator({
            sequenceTools: debugSequence,
            stopRuntime: stopOwnedRuntime,
            stopAudio: () => audioManager?.stopAll?.(),
        });
        const sequenceTools: StorySequenceApi | null =
            debugSequence && debugRuns
                ? {
                      ...debugSequence,
                      startRun: (request) => debugRuns!.request(request),
                      keepVisit: () => debugRuns!.keep(),
                      status: () => debugRuns!.status(),
                      subscribeStatus: (listener) => debugRuns!.subscribeStatus(listener),
                  }
                : debugSequence;
        const canvasEl = mountTargets.canvas;
        const context = canvasEl.getContext('2d')!;
        // Only the first arrival can skip the title screen; "Return to title" always shows it.
        let autoStartPending = true;

        unsubscribePlayback = browserPlayback.subscribe(({ paused }) => {
            if (!mountSession.isOwner()) return;
            void Promise.resolve(audioManager?.setPaused?.(paused)).catch(() => {});
        });
        debugUI =
            setupDebugUI({
                themes: debugThemes,
                sequenceTools,
                resourceProvider,
                storage: resolvedStorage,
                onStageHashChange: resolvedOnStageHashChange,
                initialStageHash: resolvedInitialStageHash,
                dayCount: game.debug?.dayCount,
                scriptExtensions: game.debug?.scriptExtensions,
                debugStoryDayKey,
                session,
                onDebugAdapterReady,
            }) ?? null;
        // "How it works": a live view of the CURRENT gag's authored scene flow.
        // Uses the same resourceProvider the runtime itself resolves ADS/TTM
        // entries through, and the same sequenceTools (story controller) the
        // debug panel tracks the running gag with.
        sceneFlow = setupSceneFlowUI({
            resolveEntry: (name) => resourceProvider.resolve(name),
            sequenceTools,
        });
        settings = setupSettingsUI({
            getAudioManager: () => audioManager,
            onRestart: () => {
                if (!mountSession.isOwner()) return;
                if (debugRuns) debugRuns.reset();
                else {
                    audioManager?.stopAll?.();
                    stopOwnedRuntime('restart');
                }
            },
            storyController: debugSequence,
            ...(debugUI ? { onOpenDebugPanel: () => debugUI?.open() } : {}),
        });
        if (!mountSession.isOwner()) return;

        while (mountSession.isOwner()) {
            context.clearRect(0, 0, 640, 480);
            mainContext.clearRect(0, 0, 640, 480);
            drawScreen(introRes, mainContext);
            renderTitlePicture(mountTargets, title, titleBounds);

            // Gate first-time audio creation behind a user gesture. Returning to
            // the title reuses the existing AudioContext instead of leaking one.
            const start = await waitForStart({
                mountTargets,
                settings,
                existingAudioManager: audioManager,
                game,
                isSoundEnabled: resolvedIsSoundEnabled,
                isPaused: () => browserPlayback.paused,
                storage: resolvedStorage,
                soundSettingKey,
                onOverlayChange: notifyOverlay,
                onPlaybackChange: setPlaybackActive,
                onStartReady,
                archiveBuffer: sndBuf,
                baseUrl: base,
                autoStart: autoStartPending && Boolean(autoStart()),
                signal: mountSession.signal,
            });
            autoStartPending = false;
            audioManager = start.audioManager;
            stopGestureResume = start.stopGestureResume ?? null;
            if (!mountSession.isOwner()) break;

            enhancedUI = setupEnhancedUI({
                settings,
                sequenceTools,
                sceneFlow,
                resolveEntry: (name) => resourceProvider.resolve(name),
                isCurrentMount: mountSession.isCurrent,
            });
            if (!mountSession.isOwner()) break;

            // One host-owned raster per sequence (story day), persisting across
            // the per-event DgdsRuntime instances created below (faithful to the
            // original's once-allocated buffer). Recreated below whenever a
            // sequence boundary is crossed, so each story day gets its own
            // raster instead of sharing one across an entire title-to-title
            // session.
            let sharedRaster = createSoftwareSurface();
            const cycleContext: SelectionCycleContext<TSelection> = {
                game,
                activityScript: game.resources.activity,
                resourceProvider,
                sndBuf,
                context,
                mainContext,
                audioManager,
                presentationPolicy,
                backgroundDecorator,
                selectionPresenter,
                selectScene,
                runInterlude,
                runPose,
                runSequenceTransition,
                faithfulRandom,
                faithfulPick,
                session,
                debugRuns,
                runtimeOwner,
                setOwnsRuntime: (owned) => {
                    ownsRuntime = owned;
                },
                mountSignal: mountSession.signal,
                isActive: mountSession.isOwner,
            };

            let outcome: { reason: string };
            do {
                const cycle = await runSelectionCycle(cycleContext, sharedRaster);
                outcome = cycle.outcome;
                sharedRaster = cycle.sharedRaster;
            } while (
                mountSession.isOwner() &&
                (outcome?.reason === 'completed' || outcome?.reason === 'script_override')
            );

            teardownSessionHud();
            runCleanup('audio stop', () => {
                audioManager?.stopAll?.();
            });
            runCleanup('playback stop notification', () => {
                settlePlayback({ resetController: true, stopActiveNotification: true });
            });
        }
        if (mountSession.signal.aborted) {
            if (mountSession.signal.reason instanceof MountSupersededError) return;
            throw abortReason(mountSession.signal);
        }
    } catch (err) {
        if (err instanceof MountSupersededError || mountSession.signal.reason instanceof MountSupersededError) {
            return;
        }
        throw err;
    } finally {
        mountSession.signal.removeEventListener('abort', onMountAbort);
        runCleanup('playback reset', () => {
            settlePlayback({ resetController: true });
        });
        if (!mountSession.signal.aborted) {
            mountSession.controller.abort();
        }
        runCleanup('runtime stop', () => {
            session?.stopRuntime('teardown');
        });
        runCleanup('session destroy', () => {
            session?.destroy();
        });
        teardownPresentationUi();
        if (playbackActive) {
            runCleanup('playback stop notification', () => {
                settlePlayback({ stopActiveNotification: true });
            });
        }
        runCleanup('audio stop', () => {
            audioManager?.stopAll?.();
        });
        runCleanup('audio dispose', () => {
            const disposed = audioManager?.dispose?.();
            audioManager = null;
            void Promise.resolve(disposed).catch(() => {});
        });
        runCleanup('debug runs destroy', () => {
            debugRuns?.destroy();
        });
        runCleanup('mount session release', () => {
            mountSession.release();
        });
    }
};
