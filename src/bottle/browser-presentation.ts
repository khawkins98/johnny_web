import { browserPlayback } from '../dgds/hosts/browser-playback.ts';
import { drawScreen, buildSpriteCanvas } from '../dgds/hosts/canvas-graphics.ts';
import { loadResources } from '../dgds/resource.ts';
import type { LoadedScrResource } from '../dgds/resources/scr.ts';
import type { SpriteImage } from '../dgds/resources/bmp.ts';
import { loadFile } from './idb.ts';
import { extractArchiveToIndexedDB } from './extractor.ts';
import { createAudioManager, type BrowserAudioManager } from '../dgds/hosts/browser-audio-manager.ts';
import { startProcess, stopProcess } from '../dgds/hosts/browser-process.ts';
import { createSoftwareSurface } from '../dgds/scripting/surface.ts';
import { createEntryResourceProvider } from '../dgds/resource-provider.ts';
import type { ResourceProvider } from '../dgds/resource-provider.ts';
import { createBrowserPresentationPolicy } from '../dgds/hosts/browser-presentation-policy.ts';
import { createDebugRunCoordinator, type DebugRunAttempt, type DebugSequenceTools } from './debug-run-coordinator.ts';
import { withHostBackground } from './host-background.ts';
import { diagnostics } from '../dgds/hosts/browser-diagnostics.ts';
import { faithfulRandomFromArchive, type FaithfulRng } from '../dgds/scripting/faithful-rng.ts';
import type { BackgroundDecorator } from '../dgds/hosts/browser-frame-presenter.ts';
import type { DgdsGameConfig } from '../dgds/scripting/runtime.ts';
import type { GamePackageDefinition } from './game-package.ts';
import type { DebugThemeConfig } from './debug-ui.ts';
import type { ChildScenePreviewRoute } from '../dgds/hosts/preview-route-stepper.ts';

export interface BrowserSelection {
    script?: string;
    tagId?: number | null;
    titleState?: (Record<string, unknown> & { storyDay?: number }) | null;
    walk?: Record<string, unknown>;
    pose?: Record<string, unknown>;
    sequenceEnd?: boolean;
    transition?: unknown;
    previewRoute?: ChildScenePreviewRoute;
    [key: string]: unknown;
}

export interface BrowserPresentationSettingsHandle {
    open: () => void;
    refreshLayout?: () => void;
}

export interface BrowserPresentationOptions {
    game: GamePackageDefinition;
    setupDebugUI?: (options: { themes: DebugThemeConfig | null; sequenceTools?: DebugSequenceTools | null }) => void;
    setupEnhancedUI?: (options: {
        settings: BrowserPresentationSettingsHandle;
        sequenceTools?: DebugSequenceTools | null;
        sceneFlow?: unknown;
        resolveEntry: (name: string) => unknown;
    }) => { destroy: () => void } | null;
    setupSettingsUI: (options: {
        getAudioManager: () => BrowserAudioManager | null;
        onRestart: () => void;
        storyController?: DebugSequenceTools | null;
    }) => BrowserPresentationSettingsHandle;
    setupSceneFlowUI?: (options: {
        resolveEntry: (name: string) => unknown;
        sequenceTools?: DebugSequenceTools | null;
    }) => unknown;
    soundSettingKey: string;
    createBackgroundDecorator?: (options: { resourceProvider: ResourceProvider }) => BackgroundDecorator | null;
    selectScene?: ((options: { resourceProvider: ResourceProvider }) => BrowserSelection) | null;
    runSequenceTransition?: ((options: Record<string, unknown>) => Promise<unknown>) | null;
    runInterlude?: ((options: Record<string, unknown>) => Promise<unknown>) | null;
    runPose?: ((options: Record<string, unknown>) => Promise<unknown>) | null;
    createSelectionPresenter?:
        | ((options: {
              resourceProvider: ResourceProvider;
              game: GamePackageDefinition;
              presentationPolicy: ReturnType<typeof createBrowserPresentationPolicy>;
          }) => (selection: BrowserSelection, context: CanvasRenderingContext2D) => unknown)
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
export const runBrowserPresentation = async ({
    game,
    setupDebugUI = () => {},
    setupEnhancedUI = () => null,
    setupSettingsUI,
    setupSceneFlowUI = () => null,
    soundSettingKey,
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
}: BrowserPresentationOptions): Promise<void> => {
    if (!game) throw new TypeError('Bottle browser host requires a game package');
    if (typeof setupSettingsUI !== 'function') {
        throw new TypeError('Bottle browser host requires a settings UI factory');
    }
    requireBrowserPresentationPackage(game, soundSettingKey);

    const mainCanvas = document.getElementById('mainCanvas') as HTMLCanvasElement;
    const mainContext = mainCanvas.getContext('2d')!;
    mainContext.clearRect(0, 0, 640, 480);

    const base = import.meta.env.BASE_URL;

    // 1. Try to load from IndexedDB first
    let mapBuf: ArrayBuffer | undefined;
    let arcBuf: ArrayBuffer | undefined;
    let sndBuf: ArrayBuffer | undefined;
    try {
        mapBuf = await loadFile(game.resources.map);
        arcBuf = await loadFile(game.resources.archive);
        sndBuf = await loadFile(game.audio!.archive);
    } catch (e) {
        console.warn('IndexedDB read failed:', e);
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
            showDataError(game, [game.resources.map, game.resources.archive, game.audio!.archive]);
            return;
        }

        const isMissing = (r: Response) => !r.ok || r.headers.get('content-type')?.startsWith('text/html');
        const missing = [
            isMissing(resMapResp) && game.resources.map,
            isMissing(resFileResp) && game.resources.archive,
            isMissing(resSndResp) && game.audio!.archive,
        ].filter((name): name is string => Boolean(name));

        if (missing.length) {
            showDataError(game, missing);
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
        showDataError(
            game,
            [game.resources.map, game.resources.archive],
            `Could not parse game data: ${(err as Error).message}`,
        );
        return;
    }

    const resource = res.getResource(game.resources.archive)!;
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
            console.log('[DGDS] Experimental faithful RNG enabled for confirmed authored choices');
        } catch (err) {
            faithfulRandom = null;
            faithfulPick = null;
            console.warn('[DGDS] Faithful RNG unavailable, using default random sources', err);
        }
    }
    const presentationPolicy = createBrowserPresentationPolicy();
    const backgroundDecorator = createBackgroundDecorator?.({ resourceProvider }) ?? null;
    const selectionPresenter = createSelectionPresenter?.({ resourceProvider, game, presentationPolicy }) || null;
    const introRes = resource.loadEntry(game.resources.intro!) as LoadedScrResource;
    const title = introRes.images[0]!;
    // Title presentation only: remove unused black surround, preserving every
    // visible source pixel and keeping native 640×480 buffers for live playback.
    const titleBounds = titleArtworkBounds(title);
    let audioManager: BrowserAudioManager | null = null;
    browserPlayback.subscribe(({ paused }) => {
        void Promise.resolve(audioManager?.setPaused?.(paused)).catch(() => {});
    });
    let enhancedUI: { destroy: () => void } | null = null;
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
    setupDebugUI({ themes: debugThemes, sequenceTools });
    // "How it works": a live view of the CURRENT gag's authored scene flow.
    // Uses the same resourceProvider the runtime itself resolves ADS/TTM
    // entries through, and the same sequenceTools (story controller) the
    // debug panel tracks the running gag with.
    const sceneFlow = setupSceneFlowUI({
        resolveEntry: (name) => resourceProvider.resolve(name),
        sequenceTools,
    });
    const settings = setupSettingsUI({
        getAudioManager: () => audioManager,
        onRestart: () => {
            if (debugRuns) debugRuns.reset();
            else {
                audioManager?.stopAll?.();
                stopProcess('restart');
            }
        },
        storyController: debugSequence,
    });

    const canvasEl = document.getElementById('canvas') as HTMLCanvasElement;
    const context = canvasEl.getContext('2d')!;
    // Only the first arrival can skip the title screen; "Return to title" always shows it.
    let autoStartPending = true;
    while (true) {
        context.clearRect(0, 0, 640, 480);
        mainContext.clearRect(0, 0, 640, 480);
        drawScreen(introRes, mainContext);
        const titlePicture = document.getElementById('start-title-picture') as HTMLCanvasElement | null;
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
            settings,
            existingAudioManager: audioManager,
            game,
            soundSettingKey,
            archiveBuffer: sndBuf,
            baseUrl: base,
            autoStart: autoStartPending && Boolean(autoStart()),
        });
        autoStartPending = false;
        audioManager = start.audioManager;
        (enhancedUI as { destroy: () => void } | null)?.destroy();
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
            const override = debugRuns?.takeOverride() || (window.__NEXT_SCRIPT_OVERRIDE__ as BrowserSelection | null);
            window.__NEXT_SCRIPT_OVERRIDE__ = null;
            const selection: BrowserSelection = override || selectScene?.({ resourceProvider }) || {};
            debugRuns?.activate(selection);
            const script = selection.script || game.resources.activity!;
            const tagId = selection.tagId ?? null;
            diagnostics.record('host-event', {
                phase: 'selected',
                script,
                tagId,
                storyDay: selection.titleState?.storyDay ?? null,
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
                diagnostics.record('host-interlude', { phase: 'start', interlude: 'walk', ...selection.walk });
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
                diagnostics.record('host-event', { phase: 'pose', ...selection.pose });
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
                diagnostics.record('host-event', { phase: 'pose-stop', ...selection.pose, reason: outcome.reason });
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
                    type: selection.transition,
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
    }
};

const requireBrowserPresentationPackage = (game: GamePackageDefinition, soundSettingKey: string): void => {
    const requireString = (value: unknown, path: string): void => {
        if (typeof value !== 'string' || value.length === 0) {
            throw new TypeError(`Bottle browser presentation requires ${path}`);
        }
    };
    requireString(game.resources?.intro, 'resources.intro');
    requireString(game.resources?.activity, 'resources.activity');
    requireString(game.audio?.archive, 'audio.archive');
    requireString(soundSettingKey, 'soundSettingKey');
    if (!Array.isArray(game.audio?.sampleOffsets)) {
        throw new TypeError('Bottle browser presentation requires audio.sampleOffsets');
    }
    if (!game.background || typeof game.background !== 'object') {
        throw new TypeError('Bottle browser presentation requires background metadata');
    }
};

export interface WaitForStartOptions {
    settings: BrowserPresentationSettingsHandle;
    existingAudioManager?: BrowserAudioManager | null;
    game: GamePackageDefinition;
    soundSettingKey: string;
    archiveBuffer?: ArrayBuffer | null;
    baseUrl?: string;
    autoStart?: boolean;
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
    settings,
    existingAudioManager = null,
    game,
    soundSettingKey,
    archiveBuffer,
    baseUrl,
    autoStart = false,
}: WaitForStartOptions): Promise<{ audioManager: BrowserAudioManager }> {
    return new Promise((resolve) => {
        const audioManagerForStart = () => {
            const nextAudioManager =
                existingAudioManager ||
                createAudioManager({
                    soundFxVolume: 0.5,
                    enabled: localStorage.getItem(soundSettingKey) !== 'off',
                    sampleCatalog: game.audio!,
                    archiveBuffer,
                    baseUrl,
                });
            nextAudioManager.setEnabled(localStorage.getItem(soundSettingKey) !== 'off');
            return nextAudioManager;
        };
        if (autoStart) {
            const audioManager = audioManagerForStart();
            resumeAudioOnFirstGesture(audioManager);
            resolve({ audioManager });
            return;
        }
        const overlay = document.getElementById('start-overlay')!;
        const playBtn = document.getElementById('start-play-btn')!;
        const pictureBtn = document.getElementById('start-picture-btn')!;
        const helpBtn = document.getElementById('start-help-btn')!;
        const help = document.getElementById('start-help')!;
        const settingsBtn = document.getElementById('start-settings-btn')!;
        overlay.classList.add('visible');
        settings.refreshLayout?.();
        help.classList.remove('visible');
        helpBtn.setAttribute('aria-expanded', 'false');
        const openSettings = () => settings.open();
        const toggleHelp = () => {
            const visible = help.classList.toggle('visible');
            helpBtn.setAttribute('aria-expanded', String(visible));
        };
        settingsBtn.addEventListener('click', openSettings);
        helpBtn.addEventListener('click', toggleHelp);
        const start = () => {
            playBtn.removeEventListener('click', start);
            pictureBtn.removeEventListener('click', start);
            settingsBtn.removeEventListener('click', openSettings);
            helpBtn.removeEventListener('click', toggleHelp);
            overlay.classList.remove('visible');
            settings.refreshLayout?.();
            resolve({
                audioManager: audioManagerForStart(),
            });
        };
        playBtn.addEventListener('click', start);
        pictureBtn.addEventListener('click', start);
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
function resumeAudioOnFirstGesture(audioManager: BrowserAudioManager): void {
    if (audioManager?.context?.state !== 'suspended') return;
    const stopListening = () => {
        window.removeEventListener('pointerdown', resume, true);
        window.removeEventListener('keydown', resume, true);
    };
    const settle = () => {
        if (audioManager.context!.state !== 'suspended') stopListening();
    };
    const resume = () => {
        if (audioManager.context!.state !== 'suspended') return stopListening();
        audioManager.stopAll?.();
        Promise.resolve(audioManager.context!.resume?.()).then(settle, () => {});
    };
    window.addEventListener('pointerdown', resume, true);
    window.addEventListener('keydown', resume, true);
}

function showDataError(game: GamePackageDefinition, missing: string[], detail?: string): void {
    const overlay = document.getElementById('data-error');
    if (!overlay) return;

    if (detail) {
        const detailEl = overlay.querySelector('.detail');
        if (detailEl) detailEl.textContent = detail;
    }

    overlay.classList.add('visible');
    console.error(`[bottle-dgds:${game.id}]`, missing.join(', '), detail ?? '');

    // Setup drag and drop on the entire window to prevent accidental navigation
    const card = document.getElementById('data-error-card');
    if (!card) return;

    if (window.__bottleDropWired) return;
    window.__bottleDropWired = true;

    window.addEventListener('dragenter', (e) => e.preventDefault());
    window.addEventListener('dragover', (e) => {
        e.preventDefault();
        card.classList.add('dragover');
    });
    window.addEventListener('dragleave', (e) => {
        e.preventDefault();
        if (e.target === overlay || e.target === document.body) {
            card.classList.remove('dragover');
        }
    });
    const processFile = async (file: File | undefined | null, url: string | null) => {
        if (card.dataset.isExtracting) return;
        card.dataset.isExtracting = 'true';

        const inst = overlay.querySelector('.instruction') as HTMLElement;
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
            inst.innerHTML = 'Downloading from Internet Archive...<br/><small>Please wait</small>';
            try {
                const response = await fetch(url);
                if (!response.ok) throw new Error('Download failed');
                buffer = await response.arrayBuffer();
                filename = url;
            } catch (err) {
                inst.textContent = `Could not download: ${(err as Error).message}`;
                inst.style.color = '#e07070';
                card.dataset.isExtracting = '';
                return;
            }
        } else {
            card.dataset.isExtracting = '';
            return;
        }

        try {
            await extractArchiveToIndexedDB(buffer, filename, (msg) => {
                inst.innerHTML = `<strong>Extracting...</strong><br/>${msg}`;
            });
            inst.innerHTML = '<strong>All set!</strong><br/>Reloading...';
            setTimeout(() => window.location.reload(), 500);
        } catch (err) {
            inst.textContent = `Error: ${(err as Error).message}`;
            inst.style.color = '#e07070';
            card.dataset.isExtracting = '';
        }
    };

    window.addEventListener('drop', async (e) => {
        e.preventDefault();
        card.classList.remove('dragover');

        const url = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain') || null;
        const file = e.dataTransfer?.files[0];

        await processFile(file, url);
    });

    const filePicker = document.getElementById('file-picker') as HTMLInputElement | null;
    const instructionBox = document.getElementById('upload-instruction');

    if (instructionBox && filePicker) {
        instructionBox.addEventListener('click', (e) => {
            // Prevent clicking the anchor tag from opening the file picker
            if ((e.target as HTMLElement).tagName.toLowerCase() !== 'a') {
                filePicker.click();
            }
        });
        filePicker.addEventListener('change', async (e) => {
            const file = (e.target as HTMLInputElement).files?.[0];
            if (file) {
                await processFile(file, null);
            }
        });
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
