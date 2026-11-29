/**
 * Instance-owned DGDS process runtime.
 */
import { PALETTE } from '../palette.ts';
import type { PaletteColor } from '../palette.ts';
import { canRunTtmScene } from './scene-factory.ts';
import type { DgdsSceneNode, TtmEnvironment } from './scene-factory.ts';
import { traceEvent } from './trace-event.ts';
import type { TraceSink } from './trace-event.ts';
import { ExecutionStatus, pendingExecution } from './execution-outcome.ts';
import { runScript } from './script-runner.ts';
import { debugLog, sceneLabel, sceneLog } from './scripting-log.ts';
import { createAdsProgram, isAdsTagEnded, resetAdsProgram, stepAdsProgram } from './ads-walker.ts';
import type { AdsProgram } from './ads-walker.ts';
import { presentSurfaceFrameOperation } from './surface-frame-presenter.ts';
import type { SavedBackgroundSlot } from './surface-frame-presenter.ts';
import { addSceneNode, clearAdsSceneBatch, findSceneNode, resetAdsDisplayList } from './ads-scene-changes.ts';
import { selectOceanIndex } from './background-resources.ts';
import type { BackgroundProfile } from './background-resources.ts';
import { restoreWorldRaster } from './composition.ts';
import { isTtmFinished, TtmRunMode, TtmRunState } from './ttm-run-state.ts';
import { sequenceKey, sequencePaintIndex } from './ttm-sequence-order.ts';
import type { AudioOperation } from './audio-operation.ts';
import type { FrameOperation } from './frame-operation.ts';
import type { FrameBoundary } from './frame-timing.ts';
import type { DgdsSurface, Rect, SurfaceFactory } from './surface.ts';
import type { ResourceProvider } from '../resource-provider.ts';
import type { LoadedAdsResource } from '../resources/ads.ts';
import type { LoadedBmpResource } from '../resources/bmp.ts';
import type { LoadedScrResource } from '../resources/scr.ts';
import type { LoadedTtmResource, TtmCommand } from '../resources/ttm.ts';

interface TimingCompatibilityProfile {
    readonly profile: string;
    readonly patchNames: readonly string[];
    mapTimeLimit: (authoredTicks: number) => number;
    advancePresentCadence: (
        accumulatorMs: number | undefined,
        frameDelta: number,
        periodMs?: number,
    ) => { isPresent: boolean; accumulatorMs: number };
    gameClockAtPresent: (presentIndex: number, periodMs?: number) => number;
    mapFrameBoundary: (
        boundary: FrameBoundary,
        context?: Record<string, unknown>,
    ) => {
        readonly authoredDelayTicks: number;
        readonly holdTicks: number;
        readonly profile: string;
        readonly patches: readonly string[];
    };
}

export type { DgdsSceneNode, TtmEnvironment, TtmRuntimeState } from './scene-factory.ts';

interface DgdsCloudDescriptor {
    frame: number;
    x: number;
    y: number;
    flipX?: boolean;
}

export interface DgdsTitleState {
    storyDay?: number;
    tidePhase?: number;
    band?: string | null;
    night?: boolean;
    lowTide?: boolean;
    forceNight?: boolean;
    forceHighTide?: boolean;
    island?: boolean;
    islandLayoutId?: number;
    oceanIndex?: number;
    raft?: number;
    waves?: boolean;
    clouds?: readonly DgdsCloudDescriptor[];
    x?: number;
    y?: number;
    sceneOffset?: { x: number; y: number };
    presentationKey?: object;
    startTime?: number;
}

interface DgdsGameBackgroundLayer {
    readonly source: string;
    readonly frame: number;
    readonly x: number;
    readonly y: number;
}

interface DgdsGameWaveLayer {
    readonly source: string;
    readonly frames: readonly number[];
    readonly x: number;
    readonly y: number;
}

export interface DgdsGameBackgroundProfile extends BackgroundProfile {
    readonly cloud?: { readonly source: string; readonly frames: readonly number[] };
    readonly settings?: { readonly clouds?: string; readonly waves?: string; readonly time?: string };
    readonly layouts?: Readonly<Record<number, { readonly x: number }>>;
    readonly layers?: readonly DgdsGameBackgroundLayer[];
    readonly animatedLayers?: readonly DgdsGameWaveLayer[];
    readonly raft?: {
        readonly source: string;
        readonly low: { readonly x: number; readonly y: number };
        readonly high: { readonly x: number; readonly y: number };
    };
    readonly tides?: {
        readonly low?: {
            readonly staticLayers?: readonly DgdsGameBackgroundLayer[];
            readonly waves?: readonly DgdsGameWaveLayer[];
        };
        readonly high?: {
            readonly staticLayers?: readonly DgdsGameBackgroundLayer[];
            readonly waves?: readonly DgdsGameWaveLayer[];
        };
    };
}

export interface DgdsGameConfig {
    readonly id?: string;
    readonly version?: string;
    readonly resources?: {
        readonly aliases?: Readonly<Record<string, string>>;
    };
    readonly background?: DgdsGameBackgroundProfile;
}

export interface PreviewRouteStep {
    slot: number;
    tag: number;
}

export interface PreviewRouteStepContext {
    state: DgdsRuntimeState;
    addSceneNode: (slot: number, tag: number, runCount: number, proportion: number) => boolean;
    runTtmController: () => void;
    isSceneFinished: (slot: number, tag: number) => boolean;
    clearStepper: () => void;
}

export type PreviewRouteStepper = (context: PreviewRouteStepContext) => boolean;

export interface DgdsPresentationDirective {
    readonly clearForeground: boolean;
    readonly backgroundOnly: boolean;
    readonly compose: boolean;
}

export interface DgdsTickResult {
    readonly completed: boolean;
    readonly presentation: DgdsPresentationDirective;
    readonly audioOperations: readonly AudioOperation[];
    readonly frameOperations: readonly FrameOperation[];
}

export interface DgdsRuntimeState {
    currentScene: number;
    scenesRes: (LoadedTtmResource | undefined)[];
    scenes: DgdsSceneNode[];
    adsAdded: Set<string>;
    adsTagEnded: boolean;
    bkgScreen: LoadedScrResource | LoadedBmpResource | null;
    bkgRes: LoadedBmpResource | null;
    bkgOcean: LoadedScrResource[];
    bkgRaft: LoadedBmpResource | null;
    cloudIdx: number;
    cloudX: number;
    cloudY: number;
    cloudElapsed: number;
    data: (LoadedAdsResource & { scripts: TtmCommand[] }) | LoadedAdsResource | null;
    surface: DgdsSurface;
    saveBkg: SavedBackgroundSlot[];
    audioOperations: AudioOperation[];
    frameOperations: FrameOperation[];
    presentFrameOperation: typeof presentSurfaceFrameOperation;
    slot: number;
    res: (LoadedBmpResource | undefined)[];
    reentry: number;
    delay: number;
    frameDeadline: number | null;
    holdDelay: number;
    holdRedraw: boolean;
    frameReady: boolean;
    presentIndex: number;
    gameClockTicks: number;
    frameBoundary: FrameBoundary | null;
    continue: boolean;
    backgroundId: number | undefined;
    foregroundColor: PaletteColor | undefined;
    backgroundColor: PaletteColor | undefined;
    clip: Rect;
    type: 'ADS' | 'TTM' | string | null;
    skip: boolean;
    played: boolean;
    runs: number;
    lastCommand: boolean;
    playedHistory: Set<string>;
    frameDelta: number;
    trace: TraceSink | null;
    tick: number;
    playbackRate: number;
    speedRemainder: number;
    ttmEnvironments: Map<number, TtmEnvironment>;
    ttmSequenceOrder: string[];
    reentryNow: number;
    jumpTo: number | undefined;
    fadingOut: boolean;
    fadingIn: boolean;
    fadeOpacity: number;
    surfaceFactory: SurfaceFactory;
    timingCompatibility: TimingCompatibilityProfile;
    random: () => number;
    resourceProvider: ResourceProvider;
    game: DgdsGameConfig | null;
    titleState: DgdsTitleState | null;
    hostManagedTransitions?: boolean;
    adsSceneTag?: number | null;
    singleAdsScene?: boolean;
    adsSceneEnd?: number | null;
    faithfulPick?: ((total: number) => number) | null;
    storyRandom?: { modulo: (divisor: number, site?: string) => number } | null;
    wmTimerMs?: number;
    presentAccumulatorMs?: number;
    isPresentTick?: boolean;
    isNightMode?: boolean;
    dayOceanIndex?: number;
    stoppedAdsNodes?: Map<string, DgdsSceneNode>;
    waveElapsed?: number;
    waveFrame?: number;
    getTraceTick?: () => number;
    previewRouteStepper?: PreviewRouteStepper | null;
}

export interface DgdsRuntimeInitialState {
    surfaceFactory: SurfaceFactory;
    timingCompatibility: TimingCompatibilityProfile;
    random: () => number;
    resourceProvider: ResourceProvider;
    type?: 'ADS' | 'TTM' | string | null;
    data?: DgdsRuntimeState['data'];
    surface?: DgdsSurface | null;
    game?: DgdsGameConfig | null;
    titleState?: DgdsTitleState | null;
    hostManagedTransitions?: boolean;
    adsSceneTag?: number | null;
    singleAdsScene?: boolean;
    faithfulPick?: ((total: number) => number) | null;
    storyRandom?: { modulo: (divisor: number, site?: string) => number } | null;
    wmTimerMs?: number;
    trace?: TraceSink | null;
    previewRouteStepper?: PreviewRouteStepper | null;
    backgroundId?: number;
    bkgOcean?: LoadedScrResource[];
    foregroundColor?: PaletteColor;
    presentFrameOperation?: typeof presentSurfaceFrameOperation;
}

const createStoredSurface = (surfaceFactory: SurfaceFactory): SavedBackgroundSlot => ({
    surface: surfaceFactory(),
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    canDraw: false,
    revision: 0,
});

export class DgdsRuntime {
    #adsProgram: AdsProgram | null = null;
    #adsProgramScene = -1;
    state: DgdsRuntimeState;

    constructor(initialState: DgdsRuntimeInitialState) {
        if (typeof initialState?.surfaceFactory !== 'function') {
            throw new TypeError('DgdsRuntime requires an injected surfaceFactory');
        }
        if (!initialState?.timingCompatibility) {
            throw new TypeError('DgdsRuntime requires an injected timingCompatibility profile');
        }
        if (typeof initialState?.random !== 'function') {
            throw new TypeError('DgdsRuntime requires an injected random function');
        }
        if (typeof initialState?.resourceProvider?.resolve !== 'function') {
            throw new TypeError('DgdsRuntime requires an injected resourceProvider');
        }

        const { random, surfaceFactory } = initialState;
        const cloudFrames = initialState.game?.background?.cloud?.frames || [0];
        const initialCloudIdx = cloudFrames[Math.floor(random() * cloudFrames.length)] ?? cloudFrames[0] ?? 0;

        this.state = {
            currentScene: 0,
            scenesRes: [],
            scenes: [],
            adsAdded: new Set(),
            adsTagEnded: false,
            bkgScreen: null,
            bkgRes: null,
            bkgOcean: initialState.bkgOcean ?? [],
            bkgRaft: null,
            cloudIdx: initialCloudIdx,
            cloudX: Math.floor(random() * 640),
            cloudY: Math.floor(random() * 80),
            cloudElapsed: 0,
            data: initialState.data ?? null,
            surface: initialState.surface || surfaceFactory(),
            saveBkg: [createStoredSurface(surfaceFactory)],
            audioOperations: [],
            frameOperations: [],
            presentFrameOperation: initialState.presentFrameOperation ?? presentSurfaceFrameOperation,
            slot: 0,
            res: [],
            reentry: 0,
            delay: 0,
            frameDeadline: null,
            holdDelay: 0,
            holdRedraw: false,
            frameReady: false,
            presentIndex: 0,
            gameClockTicks: 0,
            frameBoundary: null,
            continue: true,
            backgroundId: initialState.backgroundId ?? 1,
            foregroundColor: initialState.foregroundColor ?? PALETTE[0],
            backgroundColor: PALETTE[0],
            clip: { x: 0, y: 0, width: 640, height: 480 },
            type: initialState.type ?? null,
            skip: false,
            played: false,
            runs: 0,
            lastCommand: false,
            playedHistory: new Set(),
            frameDelta: 0,
            trace: initialState.trace ?? null,
            tick: 0,
            playbackRate: 1,
            speedRemainder: 0,
            ttmEnvironments: new Map(),
            ttmSequenceOrder: [],
            reentryNow: 0,
            jumpTo: undefined,
            fadingOut: false,
            fadingIn: false,
            fadeOpacity: 0,
            game: initialState.game ?? null,
            titleState: initialState.titleState ?? null,
            hostManagedTransitions: initialState.hostManagedTransitions,
            adsSceneTag: initialState.adsSceneTag,
            singleAdsScene: initialState.singleAdsScene,
            faithfulPick: initialState.faithfulPick,
            storyRandom: initialState.storyRandom,
            wmTimerMs: initialState.wmTimerMs,
            previewRouteStepper: initialState.previewRouteStepper,
            surfaceFactory,
            timingCompatibility: initialState.timingCompatibility,
            random,
            resourceProvider: initialState.resourceProvider,
        };

        if (!this.state.saveBkg.length) {
            this.state.saveBkg = [createStoredSurface(surfaceFactory)];
        }
        this.state.surface ||= surfaceFactory();

        if (this.state.type === 'ADS') {
            this.#adsProgram = createAdsProgram(this.state.data);
            this.#loadAdsResources();
            this.#selectInitialAdsScene();
        }
    }

    #loadAdsResources() {
        const state = this.state;
        const data = state.data as LoadedAdsResource | null | undefined;
        if (!data) {
            debugLog('ADS cycle starting with no loaded ADS resource');
            return;
        }
        debugLog(`ADS cycle starting: ${data.scenes.length} scenes in "${data.name ?? '?'}"`);
        data.resources.forEach((resource) => {
            const decoded = state.resourceProvider.resolve(resource.name) as LoadedTtmResource | undefined;
            if (decoded !== undefined) {
                state.scenesRes[resource.id] = decoded;
                for (const sequence of decoded.scenes || []) {
                    state.ttmSequenceOrder.push(sequenceKey(resource.id, sequence.tagId));
                }
            }
        });
        debugLog(
            'scenesRes:',
            state.scenesRes
                .map((resource, index) => (resource ? `[${index}]=${resource.name}` : null))
                .filter(Boolean)
                .join(', '),
        );
    }

    #selectInitialAdsScene() {
        const state = this.state;
        if (state.adsSceneTag == null) return;
        const data = state.data as LoadedAdsResource | null | undefined;
        if (!data) {
            throw new RangeError(`ADS scene ${state.adsSceneTag} requested without a loaded ADS resource`);
        }

        const sceneIndex = data.scenes.findIndex((scene) => scene.tagId?.id === state.adsSceneTag);
        if (sceneIndex === -1) {
            throw new RangeError(`ADS scene ${state.adsSceneTag} does not exist in "${data.name}"`);
        }
        state.currentScene = sceneIndex;
        state.adsTagEnded = false;
        state.adsSceneEnd = state.singleAdsScene ? sceneIndex + 1 : null;
    }

    describe() {
        const state = this.state;
        return {
            type: state.type,
            game: state.game
                ? {
                      id: state.game.id,
                      version: state.game.version,
                  }
                : null,
            currentAdsScene: state.currentScene,
            activeScenes: state.scenes.map((scene) => ({
                sceneIdx: scene.sceneIdx,
                tagId: scene.tagId,
                runState: scene.runState,
                execution: scene.execution?.status || null,
            })),
            timingCompatibility: state.timingCompatibility
                ? {
                      profile: state.timingCompatibility.profile,
                      patches: state.timingCompatibility.patchNames,
                  }
                : null,
        };
    }

    tick(frameDelta: number): DgdsTickResult {
        this.state.audioOperations.length = 0;
        this.state.frameOperations.length = 0;
        this.state.tick++;
        this.state.frameDelta = frameDelta;
        const cadence = this.state.timingCompatibility.advancePresentCadence(
            this.state.presentAccumulatorMs,
            frameDelta,
            this.state.wmTimerMs,
        );
        this.state.presentAccumulatorMs = cadence.accumulatorMs;
        this.state.isPresentTick = cadence.isPresent;
        if (cadence.isPresent) {
            this.state.presentIndex++;
            this.state.gameClockTicks = this.state.timingCompatibility.gameClockAtPresent(
                this.state.presentIndex,
                this.state.wmTimerMs,
            );
        }
        const execution = this.#runScripts();
        return Object.freeze({
            completed: execution.completed,
            presentation: execution.presentation,
            audioOperations: Object.freeze([...this.state.audioOperations]),
            frameOperations: Object.freeze([...this.state.frameOperations]),
        });
    }

    #runAdsController(): boolean {
        const state = this.state;
        if (state.previewRouteStepper) {
            return state.previewRouteStepper({
                state,
                addSceneNode: (slot, tag, runCount, proportion) =>
                    Boolean(addSceneNode(state, slot, tag, runCount, proportion)),
                runTtmController: () => this.#runTtmController(),
                isSceneFinished: (slot, tag) => isTtmFinished(findSceneNode(state, slot, tag)),
                clearStepper: () => {
                    state.previewRouteStepper = null;
                },
            });
        }
        const data = state.data as LoadedAdsResource;
        const scene = data.scenes[state.currentScene];

        if (scene === undefined) {
            if (state.scenes.length === 0) {
                debugLog('ADS cycle complete');
                return true;
            }
            state.continue = false;
            return false;
        }

        if (this.#adsProgramScene !== state.currentScene && this.#adsProgram) {
            this.#adsProgramScene = state.currentScene;
            resetAdsProgram(this.#adsProgram, state.currentScene);
        }

        if (this.#adsProgram) {
            stepAdsProgram(state, this.#adsProgram);
        }

        this.#runTtmController();

        if (!state.hostManagedTransitions && state.fadingOut && state.fadeOpacity < 1) {
            state.fadeOpacity = Math.min(1, state.fadeOpacity + state.frameDelta / 400);
        }

        const tagEnded = isAdsTagEnded(this.#adsProgram?.tags[state.currentScene]);
        state.adsTagEnded = tagEnded;
        const blockers = state.scenes.filter((s) => !isTtmFinished(s));
        const willComplete =
            tagEnded &&
            blockers.length === 0 &&
            Boolean(state.singleAdsScene || state.hostManagedTransitions || state.fadeOpacity >= 1);

        traceEvent(state, 'ads-completion-decision', {
            currentScene: state.currentScene,
            adsSceneEnd: state.adsSceneEnd,
            willComplete,
            tagEnded,
            pendingAdds: 0,
            blockers: blockers.map((s) => `${s.sceneIdx}:${s.tagId}`),
            liveThreads: state.scenes
                .filter((s) => !isTtmFinished(s))
                .map((s) => ({
                    key: `${s.sceneIdx}:${s.tagId}`,
                    runState: s.runState ?? null,
                    runMode: s.runMode ?? null,
                    excludedAsUnboundedLoop:
                        s.runMode === TtmRunMode.KEEP_GOING ||
                        (s.execution?.status === ExecutionStatus.LOOPED &&
                            s.retries === 0 &&
                            !Number.isFinite(s.timeLimitTicks)),
                })),
        });

        if (willComplete) {
            if (state.singleAdsScene) {
                clearAdsSceneBatch(state);
                if (state.adsSceneEnd != null) state.currentScene = state.adsSceneEnd;
                state.continue = true;
                debugLog(`ADS selected scene complete in "${data?.name ?? '?'}"`);
                return true;
            }
            clearAdsSceneBatch(state);
            state.currentScene++;
            state.adsTagEnded = false;
            const tagInfo = data.scenes[state.currentScene]?.tagId;
            debugLog(
                `Scene ${state.currentScene}/${data.scenes.length} started (${
                    !tagInfo ? 'done' : typeof tagInfo === 'object' ? `${tagInfo.id}:${tagInfo.description}` : tagInfo
                })`,
            );
            if (state.fadeOpacity >= 1) {
                state.fadingOut = false;
                state.fadingIn = true;
                state.fadeOpacity = 1;
            } else {
                state.fadingOut = false;
                state.fadeOpacity = 0;
            }
            if (data.scenes[state.currentScene] === undefined) {
                debugLog('ADS cycle complete');
                state.continue = true;
                return true;
            }
            state.continue = false;
            return false;
        }

        state.continue = false;
        return false;
    }

    #runTtmController() {
        const rootState = this.state;
        const ordered = [...rootState.scenes].sort(
            (a, b) => sequencePaintIndex(rootState, a) - sequencePaintIndex(rootState, b),
        );
        for (const scene of ordered) scene.playedPulse = false;
        ordered.forEach((scene) => {
            if (!isTtmFinished(scene) && scene.timeLimitTicks !== null && Number.isFinite(scene.timeLimitTicks)) {
                scene.timeLimitTicks--;
                if (scene.timeLimitTicks <= 0) {
                    scene.state.played = true;
                    scene.state.frameDeadline = null;
                    scene.runState = TtmRunState.FINISHED;
                    scene.playedPulse = true;
                    sceneLog(scene.state, 'TIME_LIMIT', sceneLabel(rootState.scenesRes, scene.sceneIdx, scene.tagId));
                    return;
                }
            }
            const isEnvironmentOwner = scene.environment?.owner === scene;
            if (!canRunTtmScene(scene)) return;
            if (scene.state.frameDeadline !== null) {
                const elapsed =
                    Boolean(rootState.isPresentTick) && rootState.gameClockTicks >= scene.state.frameDeadline;
                if (!elapsed || scene.state.holdRedraw) {
                    if (elapsed) scene.state.holdRedraw = false;
                    scene.runState = TtmRunState.WAITING;
                    scene.execution = pendingExecution(scene.state, 'compatibility-delay');
                    return;
                }
                scene.state.frameDeadline = null;
                scene.state.frameReady = true;
            }

            if (!rootState.isPresentTick && scene.needsFirstFrame !== true) return;

            if (!isTtmFinished(scene)) {
                scene.needsFirstFrame = false;
                scene.runState = TtmRunState.RUNNING;
                scene.execution = runScript(scene.state, scene.state.script || scene.script);
                if (scene.execution.frameBoundary?.delayTicks === 0 && scene.state.endOfSequence) {
                    scene.execution = runScript(scene.state, scene.state.script || scene.script);
                }
                if (scene.execution.frameBoundary) {
                    const mapped = rootState.timingCompatibility.mapFrameBoundary(scene.execution.frameBoundary, {
                        sceneIdx: scene.sceneIdx,
                        tagId: scene.tagId,
                    });
                    const delayChanged = mapped.holdTicks !== scene.state.holdDelay;
                    scene.state.holdDelay = mapped.holdTicks;
                    scene.state.frameDeadline = rootState.gameClockTicks + mapped.holdTicks;
                    scene.state.holdRedraw = delayChanged && mapped.holdTicks > 0;
                    traceEvent(scene.state, 'frame-timing-map', {
                        ...mapped,
                        gameClockTicks: rootState.gameClockTicks,
                        frameDeadline: scene.state.frameDeadline,
                        holdRedraw: scene.state.holdRedraw,
                    });
                }
                if (
                    isEnvironmentOwner &&
                    !scene.environment.ready &&
                    scene.state.reentry >= (scene.prologueLength || 0)
                ) {
                    scene.environment.ready = true;
                }
                if (scene.execution.status === ExecutionStatus.COMPLETED) {
                    const repeatsUntilTimeLimit = scene.runMode === TtmRunMode.TIME_LIMITED;
                    const repeatsUntilStopped = scene.runMode === TtmRunMode.KEEP_GOING;
                    if (scene.retries > 0 || repeatsUntilTimeLimit || repeatsUntilStopped) {
                        if (scene.retries > 0) scene.retries--;
                        scene.state.played = false;
                        scene.state.reentry = scene.targetStart || 0;
                        scene.state.delay = 0;
                        scene.state.frameDeadline = null;
                        scene.state.frameReady = false;
                        scene.state.frameBoundary = null;
                        scene.execution = pendingExecution(
                            scene.state,
                            repeatsUntilTimeLimit
                                ? 'time-limited-retry'
                                : repeatsUntilStopped
                                  ? 'restart-until-stopped'
                                  : 'retry',
                        );
                        scene.runState = TtmRunState.RUNNING;
                    } else {
                        scene.runState = TtmRunState.FINISHED;
                        scene.playedPulse = true;
                    }
                }
            }
        });

        for (const scene of rootState.scenes) {
            if (!isTtmFinished(scene)) {
                scene.agedOut = undefined;
            } else if (scene.agedOut === undefined) {
                scene.agedOut = false;
            } else {
                scene.agedOut = true;
            }
        }
    }

    #runScripts() {
        const state = this.state;
        if (state.type === 'ADS') {
            restoreWorldRaster(state);
            const completed = this.#runAdsController();
            const data = state.data as LoadedAdsResource;
            const scene = data.scenes[state.currentScene];
            const compose = !state.continue || scene === undefined;
            if (compose && scene === undefined) {
                this.#runTtmController();
            }
            return {
                completed,
                presentation: Object.freeze({
                    clearForeground: false,
                    backgroundOnly: false,
                    compose,
                }),
            };
        }

        const scriptData = state.data as { scripts?: TtmCommand[] } | null;
        return {
            completed: runScript(state, scriptData?.scripts).status === ExecutionStatus.COMPLETED,
            presentation: Object.freeze({
                clearForeground: false,
                backgroundOnly: Boolean(state.backgroundId),
                compose: false,
            }),
        };
    }

    jumpToScene(tagId: number, { single = true } = {}): boolean {
        const state = this.state;
        if (state.type !== 'ADS') return false;
        const data = state.data as LoadedAdsResource;
        const sceneIndex = data.scenes.findIndex((scene) => scene.tagId?.id === tagId);
        if (sceneIndex === -1) return false;

        traceEvent(state, 'runtime-control', { action: 'jump-to-scene', tagId });
        state.currentScene = sceneIndex;
        this.#adsProgramScene = -1;
        state.singleAdsScene = single;
        state.adsSceneEnd = single ? sceneIndex + 1 : null;
        state.playedHistory.clear();
        resetAdsDisplayList(state);
        state.ttmEnvironments = new Map();
        state.continue = true;
        state.reentry = 0;
        state.jumpTo = undefined;
        state.lastCommand = false;
        state.fadingOut = false;
        state.fadingIn = false;
        state.fadeOpacity = 0;
        state.surface?.clear();
        debugLog(`DEBUG: jumped to scene ${tagId} (index ${sceneIndex})`);
        return true;
    }

    stepScene(direction: number): void {
        const state = this.state;
        if (state.type !== 'ADS') return;
        const data = state.data as LoadedAdsResource;
        const scenes = data.scenes.filter((scene) => scene.tagId?.id);
        const currentTag = data.scenes[state.currentScene]?.tagId?.id;
        const currentIndex = Math.max(
            0,
            scenes.findIndex((scene) => scene.tagId.id === currentTag),
        );
        const nextIndex = Math.max(0, Math.min(scenes.length - 1, currentIndex + Math.sign(direction)));
        const nextTag = scenes[nextIndex]?.tagId.id;
        if (nextTag !== undefined) {
            this.jumpToScene(nextTag, { single: false });
        }
    }

    setNightMode(isNight: boolean): void {
        const state = this.state;
        if (state.type !== 'ADS') return;
        state.isNightMode = isNight;
        if (state.titleState) state.titleState = Object.freeze({ ...state.titleState, night: isNight });
        const oceanIdx = selectOceanIndex(state, isNight);
        if (oceanIdx < 0) return;
        if (state.bkgOcean.length > 0) {
            state.bkgScreen = state.bkgOcean[oceanIdx] ?? null;
        }
        state.scenes.forEach((scene) => {
            if (scene.state?.titleState) {
                scene.state.titleState = Object.freeze({ ...scene.state.titleState, night: isNight });
            }
            if (scene.state?.bkgOcean?.length > 0) {
                scene.state.bkgScreen = scene.state.bkgOcean[oceanIdx] ?? null;
            }
        });
    }

    setPlaybackRate(rate: number): void {
        const state = this.state;
        if (!Number.isFinite(rate)) return;
        state.playbackRate = Math.max(0.25, Math.min(4, rate));
        state.speedRemainder = 0;
        traceEvent(state, 'runtime-control', {
            action: 'playback-rate',
            rate: state.playbackRate,
        });
    }

    getPresentation(): { scene: number | null; name: string; playbackRate: number } {
        const state = this.state;
        const data = state.data as LoadedAdsResource | null;
        const tag = data?.scenes?.[state.currentScene]?.tagId;
        return {
            scene: tag?.id ?? null,
            name: tag?.description ?? '',
            playbackRate: state.playbackRate,
        };
    }
}
