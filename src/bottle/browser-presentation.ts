import { browserPlayback } from '../dgds/hosts/browser-playback.ts';
import { drawScreen, buildSpriteCanvas } from '../dgds/hosts/canvas-graphics.ts';
import { loadResources } from '../dgds/resource.ts';
import type { LoadedScrResource } from '../dgds/resources/scr.ts';
import type { SpriteImage } from '../dgds/resources/bmp.ts';
import { getDB, loadFile } from './idb.ts';
import { extractArchiveToIndexedDB } from './extractor.ts';
import { createAudioManager, type BrowserAudioManager } from '../dgds/hosts/browser-audio-manager.ts';
import { startProcess, stopProcess } from '../dgds/hosts/browser-process.ts';
import { createSoftwareSurface } from '../dgds/scripting/surface.ts';
import { createEntryResourceProvider } from '../dgds/resource-provider.ts';
import type { ResourceProvider } from '../dgds/resource-provider.ts';
import { createBrowserPresentationPolicy } from '../dgds/hosts/browser-presentation-policy.ts';
import {
    createDebugRunCoordinator,
    type DebugRunAttempt,
    type DebugSequenceSelection,
    type DebugSequenceTools,
} from './debug-run-coordinator.ts';
import { withHostBackground } from './host-background.ts';
import { diagnostics } from '../dgds/hosts/browser-diagnostics.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import { faithfulRandomFromArchive, type FaithfulRng } from '../dgds/scripting/faithful-rng.ts';
import type { BackgroundDecorator } from '../dgds/hosts/browser-frame-presenter.ts';
import type { DgdsGameConfig, DgdsTitleState } from '../dgds/scripting/runtime.ts';
import {
    createBottleSessionController,
    type BottleMountTargets,
    type BottleOverlayKind,
    type BottleStorageAdapter,
    type GamePackageDefinition,
} from './game-package.ts';
import type { DebugThemeConfig, DebugUIHandle, SetupDebugUIOptions } from './debug-ui.ts';
import type { ChildScenePreviewRoute } from '../dgds/hosts/preview-route-stepper.ts';

export interface BrowserSelection {
    readonly script?: string;
    readonly tagId?: number | null;
    readonly titleState?: DgdsTitleState | Record<string, unknown> | null;
    readonly walk?: object | null;
    readonly pose?: object | null;
    readonly sequenceEnd?: boolean;
    readonly transition?: number | null;
    readonly previewRoute?: ChildScenePreviewRoute;
}

export interface BrowserPresentationSettingsHandle {
    open: () => void;
    refreshLayout?: () => void;
    destroy?: () => void;
}

export interface BrowserSceneFlowHandle {
    open: () => void;
    destroy?: () => void;
}

export interface BrowserSequenceTransitionOptions {
    type?: number;
    context: CanvasRenderingContext2D;
    mainContext: CanvasRenderingContext2D;
    signal?: AbortSignal | null;
}

export interface BrowserInterludeOptions<TSelection extends BrowserSelection = BrowserSelection> {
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

export interface BrowserPresentationOptions<TSelection extends BrowserSelection = BrowserSelection> {
    game: GamePackageDefinition;
    mountTargets: BottleMountTargets;
    resetStorage?: boolean;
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
        sequenceTools?: DebugSequenceTools | null;
        sceneFlow?: BrowserSceneFlowHandle | null;
        resolveEntry: (name: string) => unknown;
    }) => { destroy: () => void } | null;
    setupSettingsUI: (options: {
        getAudioManager: () => BrowserAudioManager | null;
        onRestart: () => void;
        storyController?: DebugSequenceTools | null;
        onOpenDebugPanel?: () => void;
    }) => BrowserPresentationSettingsHandle;
    setupSceneFlowUI?: (options: {
        resolveEntry: (name: string) => unknown;
        sequenceTools?: DebugSequenceTools | null;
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
          }) => (selection: TSelection, context: CanvasRenderingContext2D) => unknown)
        | null;
    configureStoryRandom?: (rng: FaithfulRng) => void;
    debugThemes?: DebugThemeConfig | null;
    debugSequence?: DebugSequenceTools | null;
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

    const resolvedStorage = storage !== undefined ? storage : (mountTargets.storage ?? null);
    const notifyOverlay = onOverlayChange ?? mountTargets.onOverlayChange ?? mountTargets.titleShell?.onOverlayChange;
    const notifyPlayback =
        onPlaybackChange ?? mountTargets.onPlaybackChange ?? mountTargets.titleShell?.onPlaybackChange;
    const resolvedOnStageHashChange = onStageHashChange ?? mountTargets.onStageHashChange ?? null;
    const resolvedInitialStageHash = initialStageHash ?? mountTargets.initialStageHash;
    const resolvedIsSoundEnabled =
        isSoundEnabled ??
        mountTargets.isSoundEnabled ??
        (resolvedStorage && soundSettingKey ? () => resolvedStorage.getItem(soundSettingKey) !== 'off' : () => true);

    const mainCanvas = mountTargets.mainCanvas;
    const mainContext = mainCanvas.getContext('2d')!;
    mainContext.clearRect(0, 0, 640, 480);

    const base = import.meta.env.BASE_URL;

    // 1. Try to load from IndexedDB first
    let mapBuf: ArrayBuffer | undefined;
    let arcBuf: ArrayBuffer | undefined;
    let sndBuf: ArrayBuffer | undefined;
    try {
        await getDB({ reset: resetStorage });
        mapBuf = await loadFile(game.resources.map);
        arcBuf = await loadFile(game.resources.archive);
        sndBuf = await loadFile(game.audio!.archive);
    } catch (e) {
        browserLogger.warn('IndexedDB read failed:', e);
    }

    // 2. Fallback to network fetch if not in IDB
    if (!mapBuf || !arcBuf || !sndBuf) {
        let resMapResp: Response, resFileResp: Response, resSndResp: Response;
        try {
            [resMapResp, resFileResp, resSndResp] = await Promise.all([
                fetch(`${base}data/${game.resources.map}`),
                fetch(`${base}data/${game.resources.archive}`),
                fetch(`${base}data/${game.audio!.archive}`),
            ]);
        } catch {
            showDataError({
                game,
                mountTargets,
                missing: [game.resources.map, game.resources.archive, game.audio!.archive],
                onOverlayChange: notifyOverlay,
            });
            return;
        }

        const isMissing = (r: Response) => !r.ok || r.headers.get('content-type')?.startsWith('text/html');
        const missing = [
            isMissing(resMapResp) && game.resources.map,
            isMissing(resFileResp) && game.resources.archive,
            isMissing(resSndResp) && game.audio!.archive,
        ].filter((name): name is string => Boolean(name));

        if (missing.length) {
            showDataError({ game, mountTargets, missing, onOverlayChange: notifyOverlay });
            return;
        }

        mapBuf = await resMapResp.arrayBuffer();
        arcBuf = await resFileResp.arrayBuffer();
        sndBuf = await resSndResp.arrayBuffer();
    }

    let res;
    try {
        res = loadResources(mapBuf, arcBuf);
    } catch (err) {
        showDataError({
            game,
            mountTargets,
            missing: [game.resources.map, game.resources.archive],
            detail: `Could not parse game data: ${(err as Error).message}`,
            onOverlayChange: notifyOverlay,
        });
        return;
    }

    const resource = res.getResource(game.resources.archive);
    if (!resource) {
        showDataError({
            game,
            mountTargets,
            missing: [game.resources.archive],
            detail: 'Could not parse game data: missing archive entry in RESOURCE.MAP.',
            onOverlayChange: notifyOverlay,
        });
        return;
    }
    const resourceProvider = createEntryResourceProvider(resource.entries);

    // One faithful stream shared across the whole session (matches the binary's
    // single generator). Opt-in: its pick() drives ADS RANDOM choices. We
    // Expose pick() to DGDS as faithfulPick, and the typed raw source to Johnny's
    // controller/walker. It is deliberately not state.random, so cosmetic and
    // unconfirmed timer draws cannot perturb the authored stream.
    let faithfulRandom: FaithfulRng | null = null;
    let faithfulPick: FaithfulRng['pick'] | null = null;
    if (faithfulRngEnabled()) {
        try {
            faithfulRandom = faithfulRandomFromArchive(new Uint8Array(arcBuf));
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
    let introRes: LoadedScrResource | null = null;
    try {
        introRes = resource.loadEntry(game.resources.intro!) as LoadedScrResource | null;
    } catch (err) {
        showDataError({
            game,
            mountTargets,
            missing: [game.resources.intro!],
            detail: `Could not parse game data: ${(err as Error).message}`,
            onOverlayChange: notifyOverlay,
        });
        return;
    }
    const title = introRes?.images?.[0] ?? null;
    if (!introRes || !title) {
        showDataError({
            game,
            mountTargets,
            missing: [game.resources.intro!],
            detail: `Could not parse game data: missing ${game.resources.intro}`,
            onOverlayChange: notifyOverlay,
        });
        return;
    }
    // Title presentation only: remove unused black surround, preserving every
    // visible source pixel and keeping native 640×480 buffers for live playback.
    const titleBounds = titleArtworkBounds(title);
    let audioManager: BrowserAudioManager | null = null;
    let unsubscribePlayback: (() => void) | null = null;
    const gestureAbort = new AbortController();
    let enhancedUI: { destroy: () => void } | null = null;
    let debugUI: DebugUIHandle | null = null;
    let sceneFlow: BrowserSceneFlowHandle | null = null;
    let settings: BrowserPresentationSettingsHandle | null = null;
    const session = createBottleSessionController<DebugSequenceSelection>({ stopRuntime: stopProcess });
    const debugRuns = createDebugRunCoordinator({
        sequenceTools: debugSequence,
        stopRuntime: stopProcess,
        stopAudio: () => audioManager?.stopAll?.(),
    });
    const sequenceTools: DebugSequenceTools | null = debugRuns
        ? {
              ...debugSequence!,
              startRun: (request) => debugRuns.request(request),
              keepVisit: () => debugRuns.keep(),
              status: () => debugRuns.status(),
              subscribeStatus: (listener) => debugRuns.subscribeStatus(listener),
          }
        : debugSequence;
    const canvasEl = mountTargets.canvas;
    const context = canvasEl.getContext('2d')!;
    // Only the first arrival can skip the title screen; "Return to title" always shows it.
    let autoStartPending = true;
    try {
        unsubscribePlayback = browserPlayback.subscribe(({ paused }) => {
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
                if (debugRuns) debugRuns.reset();
                else {
                    audioManager?.stopAll?.();
                    stopProcess('restart');
                }
            },
            storyController: debugSequence,
            ...(debugUI ? { onOpenDebugPanel: () => debugUI?.open() } : {}),
        });

        while (true) {
            context.clearRect(0, 0, 640, 480);
            mainContext.clearRect(0, 0, 640, 480);
            drawScreen(introRes, mainContext);
            const titlePicture = mountTargets.titlePicture ?? null;
            if (titlePicture) {
                const titleCanvas = buildSpriteCanvas(title);
                const { x, y, width, height } = titleBounds || { x: 0, y: 0, width: title.width, height: title.height };
                titlePicture.width = width;
                titlePicture.height = height;
                if (titleCanvas) {
                    titlePicture.getContext('2d')!.drawImage(titleCanvas, x, y, width, height, 0, 0, width, height);
                }
            }

            // Gate first-time audio creation behind a user gesture. Returning to
            // the title reuses the existing AudioContext instead of leaking one.
            const start = await waitForStart({
                mountTargets,
                settings,
                existingAudioManager: audioManager,
                game,
                isSoundEnabled: resolvedIsSoundEnabled,
                storage: resolvedStorage,
                soundSettingKey,
                onOverlayChange: notifyOverlay,
                onPlaybackChange: notifyPlayback,
                archiveBuffer: sndBuf,
                baseUrl: base,
                autoStart: autoStartPending && Boolean(autoStart()),
                signal: gestureAbort.signal,
            });
            autoStartPending = false;
            audioManager = start.audioManager;
            enhancedUI = setupEnhancedUI({
                settings,
                sequenceTools,
                sceneFlow,
                resolveEntry: (name) => resourceProvider.resolve(name),
            });

            // One host-owned raster per sequence (story day), persisting across
            // the per-event DgdsRuntime instances created below (faithful to the
            // original's once-allocated buffer). Recreated below whenever a
            // sequence boundary is crossed, so each story day gets its own
            // raster instead of sharing one across an entire title-to-title
            // session.
            let sharedRaster = createSoftwareSurface();

            let outcome: { reason: string } | undefined;
            do {
                const attempt: DebugRunAttempt | null = debugRuns?.beginAttempt() ?? null;
                const override =
                    debugRuns?.takeOverride() || (session.takeNextSelectionOverride() as TSelection | null);
                const selection = (override || selectScene?.({ resourceProvider }) || {}) as TSelection;
                debugRuns?.activate(selection);
                const script = selection.script || game.resources.activity!;
                const tagId = selection.tagId ?? null;
                const storyDay =
                    selection.titleState &&
                    typeof selection.titleState === 'object' &&
                    'storyDay' in selection.titleState &&
                    typeof selection.titleState.storyDay === 'number'
                        ? selection.titleState.storyDay
                        : null;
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
                    if (presentationState) backgroundDecorator?.(presentationState as never, mainContext);
                    return Boolean(presentationState);
                };
                const hasPersistentBackground = presentSelectionBackground();

                if (selection.walk && runInterlude) {
                    diagnostics.record('host-interlude', {
                        phase: 'start',
                        interlude: 'walk',
                        ...(selection.walk as Record<string, unknown>),
                    });
                    await runInterlude({
                        ...selection,
                        archiveBuffer: sndBuf,
                        resourceProvider,
                        context,
                        mainContext,
                        presentBackground: presentSelectionBackground,
                        signal: attempt?.signal ?? null,
                        record: (type: string, data?: Record<string, unknown>) => diagnostics.record(type, data),
                        storyRandom: faithfulRandom,
                    });
                    diagnostics.record('host-interlude', {
                        phase: attempt?.signal?.aborted ? 'aborted' : 'complete',
                        interlude: 'walk',
                    });
                }

                if (attempt && debugRuns?.interrupted(attempt)) {
                    outcome = { reason: String(debugRuns.interruptionReason(attempt) ?? 'aborted') };
                    debugRuns.endAttempt(attempt);
                    continue;
                }

                if (hasPersistentBackground) presentSelectionBackground();
                else mainContext.clearRect(0, 0, 640, 480);

                // A pure-pose scene (binary adsId 0xFF) has no ADS runtime: stand Johnny
                // at the spot/heading from the walk sheet for an idle, then continue.
                if (selection.pose && runPose) {
                    diagnostics.record('host-event', {
                        phase: 'pose',
                        ...(selection.pose as Record<string, unknown>),
                    });
                    const done = await runPose({
                        ...selection,
                        archiveBuffer: sndBuf,
                        resourceProvider,
                        context,
                        mainContext,
                        presentBackground: presentSelectionBackground,
                        signal: attempt?.signal ?? null,
                        record: (type: string, data?: Record<string, unknown>) => diagnostics.record(type, data),
                    });
                    outcome = { reason: done ? 'completed' : 'aborted' };
                    diagnostics.record('host-event', {
                        phase: 'pose-stop',
                        ...(selection.pose as Record<string, unknown>),
                        reason: outcome.reason,
                    });
                } else {
                    const data = resourceProvider.resolve(script);

                    outcome = await new Promise<{ reason: string }>((resolve) => {
                        startProcess({
                            type: 'ADS',
                            context,
                            mainContext,
                            data: data as never,
                            ...(faithfulPick ? { faithfulPick } : {}),
                            ...(faithfulRandom ? { storyRandom: faithfulRandom } : {}),
                            resourceProvider,
                            backgroundDecorator: (hasPersistentBackground
                                ? withHostBackground({
                                      presentHost: (target) => selectionPresenter?.(selection, target) ?? null,
                                      backgroundDecorator: backgroundDecorator as never,
                                  })
                                : backgroundDecorator) as BackgroundDecorator | null,
                            game: game as unknown as DgdsGameConfig,
                            audioManager,
                            adsSceneTag: tagId,
                            singleAdsScene: tagId !== null,
                            ...(selection.previewRoute ? { previewRoute: selection.previewRoute } : {}),
                            titleState: (selection.titleState ?? null) as never,
                            hostManagedTransitions: Boolean(selectScene),
                            presentationPolicy,
                            surface: sharedRaster,
                            onComplete: resolve,
                        });
                    });
                    diagnostics.record('host-event', { phase: 'runtime-stop', script, tagId, reason: outcome?.reason });
                }
                if (
                    outcome?.reason === 'completed' &&
                    selection.sequenceEnd &&
                    runSequenceTransition &&
                    !(attempt && debugRuns?.interrupted(attempt))
                ) {
                    diagnostics.record('host-interlude', { phase: 'start', interlude: 'transition' });
                    await runSequenceTransition({
                        type: typeof selection.transition === 'number' ? selection.transition : undefined,
                        context,
                        mainContext,
                        signal: attempt?.signal ?? null,
                    });
                    diagnostics.record('host-interlude', {
                        phase: attempt?.signal?.aborted ? 'aborted' : 'complete',
                        interlude: 'transition',
                    });
                }
                if (outcome?.reason === 'completed' && selection.sequenceEnd) {
                    // The sequence just ended: the next do-while iteration (if
                    // any) starts a new, unrelated story day via
                    // story-controller's buildSequence(). Give it a fresh raster
                    // so no pixels from this sequence can leak into the next,
                    // whether or not a wipe transition actually ran above.
                    sharedRaster = createSoftwareSurface();
                }
                if (attempt && debugRuns?.interrupted(attempt)) {
                    outcome = { reason: String(debugRuns.interruptionReason(attempt) ?? 'aborted') };
                }
                if (attempt) debugRuns?.endAttempt(attempt);
            } while (outcome?.reason === 'completed' || outcome?.reason === 'script_override');

            enhancedUI?.destroy();
            enhancedUI = null;
            notifyPlayback?.(false);
        }
    } finally {
        unsubscribePlayback?.();
        unsubscribePlayback = null;
        gestureAbort.abort();
        enhancedUI?.destroy();
        enhancedUI = null;
        settings?.destroy?.();
        settings = null;
        debugUI?.destroy();
        debugUI = null;
        sceneFlow?.destroy?.();
        sceneFlow = null;
    }
};

const requireBrowserPresentationPackage = (game: GamePackageDefinition): void => {
    const requireString = (value: unknown, path: string): void => {
        if (typeof value !== 'string' || value.length === 0) {
            throw new TypeError(`Bottle browser presentation requires ${path}`);
        }
    };
    requireString(game.resources?.intro, 'resources.intro');
    requireString(game.resources?.activity, 'resources.activity');
    requireString(game.audio?.archive, 'audio.archive');
    if (!Array.isArray(game.audio?.sampleOffsets)) {
        throw new TypeError('Bottle browser presentation requires audio.sampleOffsets');
    }
    if (!game.background || typeof game.background !== 'object') {
        throw new TypeError('Bottle browser presentation requires background metadata');
    }
};

export interface WaitForStartOptions {
    mountTargets?: BottleMountTargets | null;
    settings: BrowserPresentationSettingsHandle;
    existingAudioManager?: BrowserAudioManager | null;
    game: GamePackageDefinition;
    isSoundEnabled?: () => boolean;
    storage?: BottleStorageAdapter | null;
    soundSettingKey?: string;
    onOverlayChange?: (overlay: BottleOverlayKind) => void;
    onPlaybackChange?: (playing: boolean) => void;
    archiveBuffer?: ArrayBuffer | null;
    baseUrl?: string;
    autoStart?: boolean;
    signal?: AbortSignal;
}

/**
 * Show the start overlay and resolve with a fresh AudioManager once the user
 * clicks. AudioContext must be constructed synchronously inside the click
 * handler — creating it after an await loses the user-activation context.
 *
 * With `autoStart` there is no overlay and no click, so the browser keeps the
 * new AudioContext suspended: playback begins silent and sound joins at the
 * first click or key press.
 */
export function waitForStart({
    mountTargets = null,
    settings,
    existingAudioManager = null,
    game,
    isSoundEnabled,
    storage = null,
    soundSettingKey,
    onOverlayChange,
    onPlaybackChange,
    archiveBuffer,
    baseUrl,
    autoStart = false,
    signal,
}: WaitForStartOptions): Promise<{ audioManager: BrowserAudioManager | null }> {
    const resolvedStorage = storage ?? mountTargets?.storage ?? null;
    const soundEnabled =
        isSoundEnabled ??
        mountTargets?.isSoundEnabled ??
        (resolvedStorage && soundSettingKey ? () => resolvedStorage.getItem(soundSettingKey) !== 'off' : () => true);
    const notifyOverlay = onOverlayChange ?? mountTargets?.onOverlayChange ?? mountTargets?.titleShell?.onOverlayChange;
    const notifyPlayback =
        onPlaybackChange ?? mountTargets?.onPlaybackChange ?? mountTargets?.titleShell?.onPlaybackChange;

    return new Promise((resolve) => {
        const audioManagerForStart = (): BrowserAudioManager | null => {
            let enabled = true;
            try {
                enabled = Boolean(soundEnabled());
            } catch (err) {
                browserLogger.warn('[DGDS] Sound preference unavailable, defaulting to enabled:', err);
            }
            if (existingAudioManager) {
                existingAudioManager.setEnabled(enabled);
                return existingAudioManager;
            }
            try {
                const nextAudioManager = createAudioManager({
                    soundFxVolume: 0.5,
                    enabled,
                    sampleCatalog: game.audio!,
                    archiveBuffer,
                    baseUrl,
                });
                nextAudioManager.setEnabled(enabled);
                return nextAudioManager;
            } catch (err) {
                browserLogger.warn('[DGDS] Audio unavailable, continuing muted:', err);
                return null;
            }
        };
        if (autoStart) {
            const audioManager = audioManagerForStart();
            resumeAudioOnFirstGesture(audioManager, signal);
            notifyOverlay?.('none');
            notifyPlayback?.(true);
            resolve({ audioManager });
            return;
        }
        const overlay = mountTargets?.startOverlay ?? null;
        const playBtn = mountTargets?.startPlayButton ?? null;
        const pictureBtn = mountTargets?.startPictureButton ?? null;
        const helpBtn = mountTargets?.startHelpButton ?? null;
        const help = mountTargets?.startHelp ?? null;
        const settingsBtn = mountTargets?.startSettingsButton ?? null;

        overlay?.classList.add('visible');
        notifyOverlay?.('title');
        settings.refreshLayout?.();
        help?.classList.remove('visible');
        helpBtn?.setAttribute('aria-expanded', 'false');
        const openSettings = () => settings.open();
        const toggleHelp = () => {
            if (!help) return;
            const visible = help.classList.toggle('visible');
            helpBtn?.setAttribute('aria-expanded', String(visible));
        };
        settingsBtn?.addEventListener('click', openSettings);
        helpBtn?.addEventListener('click', toggleHelp);
        const start = () => {
            playBtn?.removeEventListener('click', start);
            pictureBtn?.removeEventListener('click', start);
            settingsBtn?.removeEventListener('click', openSettings);
            helpBtn?.removeEventListener('click', toggleHelp);
            overlay?.classList.remove('visible');
            notifyOverlay?.('none');
            notifyPlayback?.(true);
            settings.refreshLayout?.();
            resolve({
                audioManager: audioManagerForStart(),
            });
        };
        playBtn?.addEventListener('click', start);
        pictureBtn?.addEventListener('click', start);
    });
}

/**
 * An AudioContext made without a click stays suspended until the page is interacted
 * with. Resume it at the first click or key press, dropping any sample queued while it
 * was silent so an old sound does not play late.
 *
 * Not every key press counts: browsers do not accept Esc (the key that leaves saver mode)
 * as an interaction, and the resume it asks for is left waiting. So keep listening until
 * the context has really started.
 */
function resumeAudioOnFirstGesture(audioManager: BrowserAudioManager | null, signal?: AbortSignal): void {
    if (signal?.aborted || audioManager?.context?.state !== 'suspended') return;
    const listenerAbort = new AbortController();
    const stopListening = () => {
        signal?.removeEventListener('abort', stopListening);
        listenerAbort.abort();
    };
    signal?.addEventListener('abort', stopListening, { once: true });
    const settle = () => {
        if (audioManager.context!.state !== 'suspended') stopListening();
    };
    const resume = () => {
        if (audioManager.context!.state !== 'suspended') return stopListening();
        audioManager.stopAll?.();
        Promise.resolve(audioManager.context!.resume?.()).then(settle, () => {});
    };
    window.addEventListener('pointerdown', resume, { capture: true, signal: listenerAbort.signal });
    window.addEventListener('keydown', resume, { capture: true, signal: listenerAbort.signal });
}

const wiredDropCards = new WeakMap<HTMLElement, AbortController>();

function showDataError({
    game,
    mountTargets,
    missing,
    detail,
    onOverlayChange,
}: {
    game: GamePackageDefinition;
    mountTargets: BottleMountTargets;
    missing: string[];
    detail?: string;
    onOverlayChange?: (overlay: BottleOverlayKind) => void;
}): void {
    onOverlayChange?.('data-error');
    const overlay = mountTargets.dataErrorOverlay ?? null;
    if (!overlay) return;

    if (detail) {
        const detailEl = mountTargets.dataErrorDetail ?? null;
        if (detailEl) detailEl.textContent = detail;
    }

    overlay.classList.add('visible');
    browserLogger.error(`[bottle-dgds:${game.id}]`, missing.join(', '), detail ?? '');

    // Setup drag and drop on the entire window to prevent accidental navigation
    const card = mountTargets.dataErrorCard ?? null;
    if (!card) return;

    wiredDropCards.get(card)?.abort();
    const dropController = new AbortController();
    wiredDropCards.set(card, dropController);
    const { signal } = dropController;

    window.addEventListener('dragenter', (e) => e.preventDefault(), { signal });
    window.addEventListener(
        'dragover',
        (e) => {
            e.preventDefault();
            card.classList.add('dragover');
        },
        { signal },
    );
    window.addEventListener(
        'dragleave',
        (e) => {
            e.preventDefault();
            if (e.target === overlay || e.target === document.body) {
                card.classList.remove('dragover');
            }
        },
        { signal },
    );
    const filePicker = mountTargets.filePicker ?? null;
    const instructionBox = mountTargets.uploadInstruction ?? null;

    const setInstructionHtml = (html: string) => {
        const inst = mountTargets.dataErrorInstruction ?? null;
        if (!inst) return;
        const hadPicker = Boolean(filePicker && inst.contains(filePicker));
        inst.innerHTML = html;
        if (hadPicker && filePicker) inst.appendChild(filePicker);
    };

    const setInstructionText = (text: string, color?: string) => {
        const inst = mountTargets.dataErrorInstruction ?? null;
        if (!inst) return;
        const hadPicker = Boolean(filePicker && inst.contains(filePicker));
        inst.textContent = text;
        if (color) inst.style.color = color;
        if (hadPicker && filePicker) inst.appendChild(filePicker);
    };

    const processFile = async (file: File | undefined | null, url: string | null) => {
        if (card.dataset.isExtracting) return;
        card.dataset.isExtracting = 'true';

        let buffer: ArrayBuffer;
        let filename = '';

        const isSupportedExt = (name: string) => {
            const low = name.toLowerCase();
            return low.endsWith('.zip') || low.endsWith('.ima') || low.endsWith('.img');
        };

        if (file && isSupportedExt(file.name)) {
            buffer = await file.arrayBuffer();
            filename = file.name;
        } else if (url && isSupportedExt(url)) {
            setInstructionHtml('Downloading from Internet Archive...<br/><small>Please wait</small>');
            try {
                const response = await fetch(url);
                if (!response.ok) throw new Error('Download failed');
                buffer = await response.arrayBuffer();
                filename = url;
            } catch (err) {
                setInstructionText(`Could not download: ${(err as Error).message}`, '#e07070');
                card.dataset.isExtracting = '';
                return;
            }
        } else {
            card.dataset.isExtracting = '';
            return;
        }

        try {
            await extractArchiveToIndexedDB({
                buffer,
                filename,
                game,
                onProgress: (msg) => {
                    setInstructionHtml(`<strong>Extracting...</strong><br/>${msg}`);
                },
            });
            setInstructionHtml('<strong>All set!</strong><br/>Reloading...');
            setTimeout(() => window.location.reload(), 500);
        } catch (err) {
            setInstructionText(`Error: ${(err as Error).message}`, '#e07070');
            card.dataset.isExtracting = '';
        }
    };

    window.addEventListener(
        'drop',
        async (e) => {
            e.preventDefault();
            card.classList.remove('dragover');

            const url = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain') || null;
            const file = e.dataTransfer?.files[0];

            await processFile(file, url);
        },
        { signal },
    );

    if (instructionBox && filePicker) {
        instructionBox.addEventListener(
            'click',
            (e) => {
                // Prevent clicking the anchor tag from opening the file picker
                if ((e.target as HTMLElement).tagName.toLowerCase() !== 'a') {
                    filePicker.click();
                }
            },
            { signal },
        );
        filePicker.addEventListener(
            'change',
            async (e) => {
                const file = (e.target as HTMLInputElement).files?.[0];
                if (file) {
                    await processFile(file, null);
                }
            },
            { signal },
        );
    }
}

/** Black padding is not title artwork; include a two-pixel safety margin. */
function titleArtworkBounds(image: SpriteImage) {
    let left = image.width,
        top = image.height,
        right = -1,
        bottom = -1;
    for (let y = 0; y < image.height; y++)
        for (let x = 0; x < image.width; x++) {
            const p = image.pixels[y * image.width + x];
            if (p?.a && (p.r || p.g || p.b)) {
                left = Math.min(left, x);
                top = Math.min(top, y);
                right = Math.max(right, x);
                bottom = Math.max(bottom, y);
            }
        }
    if (right < left) return null;
    left = Math.max(0, left - 2);
    top = Math.max(0, top - 2);
    right = Math.min(image.width - 1, right + 2);
    bottom = Math.min(image.height - 1, bottom + 2);
    return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
