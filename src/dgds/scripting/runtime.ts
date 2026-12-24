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
import { DGDS_TICK_MS } from './timing.ts';
import { presentSurfaceFrameOperation } from './surface-frame-presenter.ts';
import type { SavedBackgroundSlot } from './surface-frame-presenter.ts';
import {
    addSceneNode,
    clearAdsSceneBatch,
    findSceneNode,
    stopSceneNode,
    resetAdsDisplayList,
} from './ads-scene-changes.ts';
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

/**
 * Generic presentation state a host selection hands to the DGDS runtime.
 *
 * Titles extend this with their own fields; DGDS only reads what the
 * compositor and background renderer need. Title-specific fields reach the
 * background renderer through `DgdsGameBackgroundProfile.resolveState`.
 */
export interface DgdsTitleState {
    sceneOffset?: { x: number; y: number };
    night?: boolean;
    presentationKey?: object;
    x?: number;
    y?: number;
    band?: string | null;
    forceNight?: boolean;
    oceanIndex?: number;
}

/** A sprite drawn from the profile's drifting-sprite sheet at a fixed spot. */
export interface DgdsDriftingSpriteDescriptor {
    readonly frame: number;
    readonly x: number;
    readonly y: number;
    readonly flipX?: boolean;
}

/**
 * Background renderer input, resolved from a title state by the game profile.
 *
 * - `layoutId`: profile layout to draw (falls back to the runtime backgroundId).
 * - `showLayout`: false suppresses every layout layer.
 * - `animatedLayers`: false freezes animated layers on their baked frames.
 * - `variant`: key into the profile's layout variants (static + animated layers).
 * - `propFrame`: 1-based frame of the profile prop; 0 or undefined hides it.
 * - `driftingSprites`: fixed drifting sprites; undefined uses the runtime sprite.
 */
export interface BackgroundRenderState {
    readonly layoutId?: number;
    readonly showLayout?: boolean;
    readonly animatedLayers?: boolean;
    readonly variant?: string;
    readonly propFrame?: number;
    readonly driftingSprites?: readonly DgdsDriftingSpriteDescriptor[];
    readonly night?: boolean;
    readonly forceNight?: boolean;
    readonly band?: string | null;
    readonly oceanIndex?: number;
    readonly x?: number;
    readonly y?: number;
    readonly presentationKey?: object;
}

export interface DgdsGameBackgroundLayer {
    readonly source: string;
    readonly frame: number;
    readonly x: number;
    readonly y: number;
}

export interface DgdsGameAnimatedLayer {
    readonly source: string;
    readonly frames: readonly number[];
    readonly x: number;
    readonly y: number;
}

/** Extra layers drawn for one layout variant (`BackgroundRenderState.variant`). */
export interface DgdsGameLayoutVariant {
    readonly staticLayers?: readonly DgdsGameBackgroundLayer[];
    readonly animatedLayers?: readonly DgdsGameAnimatedLayer[];
}

/**
 * Frame schedule for animated layers. The renderer keeps one counter list per
 * presentation, resets it when the variant or layer count changes, holds it on
 * `reset` while animation is off, and calls `step` every `stepTicks` game ticks.
 * Each layer draws `frames[layerCounter(counters, index) % frames.length]`.
 */
export interface DgdsAnimatedLayerCadence {
    readonly stepTicks: number;
    readonly reset: (layers: readonly DgdsGameAnimatedLayer[]) => readonly number[];
    readonly step: (counters: readonly number[], layers: readonly DgdsGameAnimatedLayer[]) => readonly number[];
    readonly layerCounter: (counters: readonly number[], layerIndex: number) => number;
}

export interface DgdsGameBackgroundProfile extends BackgroundProfile {
    /** Sprite sheet for drifting sprites (fixed descriptors or the runtime sprite). */
    readonly driftingSprite?: { readonly source: string; readonly frames: readonly number[] };
    /** Preference keys: drifting-sprite motion, animated layers, local-time ocean. */
    readonly settings?: {
        readonly driftingSprites?: string;
        readonly animatedLayers?: string;
        readonly time?: string;
    };
    readonly layouts?: Readonly<Record<number, { readonly x: number }>>;
    readonly layers?: readonly DgdsGameBackgroundLayer[];
    /** Animated layers drawn when the resolved variant supplies none. */
    readonly animatedLayers?: readonly DgdsGameAnimatedLayer[];
    /** One prop sprite, positioned per layout variant. */
    readonly prop?: {
        readonly source: string;
        readonly positions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
    };
    /** Layout variants keyed by `BackgroundRenderState.variant`. */
    readonly variants?: Readonly<Record<string, DgdsGameLayoutVariant | undefined>>;
    /** Animated-layer frame schedule; defaults to stepping every layer one frame at a time. */
    readonly animatedLayerCadence?: DgdsAnimatedLayerCadence;
    /** Map a title state onto generic background renderer input. */
    readonly resolveState?: (titleState: DgdsTitleState) => BackgroundRenderState;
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
    /** The scene has played through at least once and started over; it never finishes by itself. */
    hasSceneLooped: (slot: number, tag: number) => boolean;
    stopScene: (slot: number, tag: number) => void;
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

/**
 * A gag joined at a chosen child can miss the branch that ends its tag or stops its ambient
 * loops (often the one that would have added that child). It counts as over once nothing
 * new has happened for this long:
 */
const JOINED_GAG_LIMITS = Object.freeze({
    /** nothing is playing; */
    idle: Math.ceil(1000 / DGDS_TICK_MS),
    /** only endless loops are playing; */
    loops: Math.ceil(8000 / DGDS_TICK_MS),
    /** the script only replays children that already finished. Some gags do that on purpose, so wait longer. */
    repeats: Math.ceil(60000 / DGDS_TICK_MS),
});

export class DgdsRuntime {
    // Null until a preview route hands over to the ADS walker.
    #joinedGag: { idle: number; loops: number; repeats: number; finished: Set<string> } | null = null;
    // The ADS tag table (ads-walker.ts): one record per tag with the binary's
    // flag word and WHILE resume point. `#adsProgramScene` is the currentScene
    // index the table was last (re)armed for; a change (a jump, or a free-run
    // advance to the next tag) re-arms it with that tag fresh.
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
        const cloudFrames = initialState.game?.background?.driftingSprite?.frames || [0];
        const initialCloudIdx = cloudFrames[Math.floor(random() * cloudFrames.length)] ?? cloudFrames[0] ?? 0;

        this.state = {
            currentScene: 0,
            scenesRes: [],
            scenes: [],
            // The binary's per-node "ever ADDed" counter (+0x2d), as the set of
            // (slot:tag) keys ADDed since the gag started; IF_NOT_PLAYED reads it.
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
            // Present count and the original 16 ms game clock as read at the
            // latest present (see timingCompatibility.gameClockAtPresent).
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
            // Diagnostic record of every (slot:tag) a gag ran (filled when the
            // display list is cleared or a node is stopped). No ADS condition
            // reads it: the binary has no latched "played" state.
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
        // Two-clock timing (faithful to the original): the fine tick above counts
        // down delays/time-limits every call, but animation frames only ADVANCE on
        // the effective ~55 ms WM_TIMER present (the #runTtmController gate). The
        // HOST clock recovery of that cadence lives in the injected timing hook; the
        // canonical runtime only consumes the result. state.wmTimerMs overrides the
        // period (logical unit tests run per fine tick).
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

    #joinedGagRanDry(live: readonly DgdsSceneNode[]): boolean {
        const gag = this.#joinedGag;
        if (!gag) return false;
        const keyOf = (s: DgdsSceneNode): string => `${s.sceneIdx}:${s.tagId}`;
        for (const s of this.state.scenes) if (isTtmFinished(s)) gag.finished.add(keyOf(s));
        const loops = (s: DgdsSceneNode): boolean =>
            s.state.runs > 0 && (s.runMode === TtmRunMode.ONCE || s.runMode === TtmRunMode.KEEP_GOING);
        gag.idle = live.length === 0 ? gag.idle + 1 : 0;
        gag.loops = live.length > 0 && live.every(loops) ? gag.loops + 1 : 0;
        gag.repeats = live.every((s) => loops(s) || gag.finished.has(keyOf(s))) ? gag.repeats + 1 : 0;
        return (
            gag.idle >= JOINED_GAG_LIMITS.idle ||
            gag.loops >= JOINED_GAG_LIMITS.loops ||
            gag.repeats >= JOINED_GAG_LIMITS.repeats
        );
    }

    #runAdsController(): boolean {
        const state = this.state;
        // Explorer preview: replay the chosen route's earlier TTM children to
        // populate their shared image/palette environment, then play the chosen
        // child. Later children often draw from resources loaded by the first
        // child (for example, MJJOG's left-foot press uses the load-jog image).
        // This remains separate from the faithful normal-playback path.
        if (state.previewRouteStepper) {
            return state.previewRouteStepper({
                state,
                addSceneNode: (slot, tag, runCount, proportion) =>
                    Boolean(addSceneNode(state, slot, tag, runCount, proportion)),
                runTtmController: () => this.#runTtmController(),
                isSceneFinished: (slot, tag) => isTtmFinished(findSceneNode(state, slot, tag)),
                hasSceneLooped: (slot, tag) => (findSceneNode(state, slot, tag)?.state.runs ?? 0) > 0,
                stopScene: (slot, tag) => stopSceneNode(state, slot, tag),
                // The selected child has just emitted its one-tick completion
                // pulse. Let the normal ADS walker consume that pulse on the
                // next tick, so its authored successor branch runs from here.
                clearStepper: () => {
                    state.previewRouteStepper = null;
                    this.#joinedGag = { idle: 0, loops: 0, repeats: 0, finished: new Set() };
                },
            });
        }
        const data = state.data as LoadedAdsResource | null | undefined;
        const scene = data?.scenes?.[state.currentScene];

        if (!data || scene === undefined) {
            // currentScene walked off the end (a free-run advance past the last
            // tag, or an empty program). Complete once its final children drain.
            if (state.scenes.length === 0) {
                debugLog('ADS cycle complete');
                return true;
            }
            state.continue = false;
            return false;
        }

        // Arm the tag table the first tick we enter a tag: every tag idle, the
        // selected one fresh (FUN_1048_0805 with state 3). Its flag becomes 1 as
        // the walk loop reaches it.
        if (this.#adsProgramScene !== state.currentScene && this.#adsProgram) {
            this.#adsProgramScene = state.currentScene;
            resetAdsProgram(this.#adsProgram, state.currentScene);
        }

        // FUN_1048_1acb: walk every active tag from its top (or its armed WHILE)
        // every tick, BEFORE the node pass below. ADD/STOP take effect at once, so
        // a thread added here runs its first frame in this same tick.
        if (this.#adsProgram) {
            stepAdsProgram(state, this.#adsProgram);
        }

        // The binary checks completion after the node pass. A zero-delay ADD in
        // the exit body can therefore finish before this tick's decision.
        this.#runTtmController();

        // Non-Johnny hosts: the cosmetic alpha fade an F010 starts advances while
        // the live threads drain (the browser presenter draws it).
        if (!state.hostManagedTransitions && state.fadingOut && state.fadeOpacity < 1) {
            state.fadeOpacity = Math.min(1, state.fadeOpacity + state.frameDelta / 400);
        }

        // Completion (FUN_1048_0766, called by the story driver after each tick):
        // the gag's tag must have ENDED (its F010 ran: flag neither 1 nor 4) AND
        // no live TTM thread may remain. A live thread (incl. a self-rearming
        // ambient) blocks completion inherently by staying in the list -- no
        // KEEP_GOING/unbounded-loop exclusion. An active tag with idle nodes is
        // NOT complete: it keeps being walked until its F010.
        const tagEnded = isAdsTagEnded(this.#adsProgram?.tags[state.currentScene]);
        state.adsTagEnded = tagEnded;
        const blockers = state.scenes.filter((s) => !isTtmFinished(s));
        const ranDry = this.#joinedGagRanDry(blockers);
        const willComplete =
            (ranDry || (tagEnded && blockers.length === 0)) &&
            Boolean(state.singleAdsScene || state.hostManagedTransitions || state.fadeOpacity >= 1);

        // INERT observability hook (no behavior change): emit the completion
        // decision -- the live-thread set + the verdict -- for the differential
        // faithfulness oracle. No-op unless a trace sink is attached.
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
                // Host-selected single gag: report completion; the host picks the
                // next gag. Advance currentScene to adsSceneEnd (one past the
                // selected tag) so describe()/getPresentation report the same
                // position the old linear driver left on completion.
                clearAdsSceneBatch(state);
                if (state.adsSceneEnd != null) state.currentScene = state.adsSceneEnd;
                state.continue = true;
                debugLog(`ADS selected scene complete in "${data?.name ?? '?'}"`);
                return true;
            }
            // Free-run: this gag drained -> advance to the next tag with fresh
            // slots (the debug/preview cycle the browser scene-stepper drives).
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

        // Children still live: hold interpretation this tick so the TTM
        // controller advances/composes them (compose = !state.continue).
        state.continue = false;
        return false;
    }

    #runTtmController() {
        const rootState = this.state;
        // Draw order == z-order. Tick scenes in the MUTABLE TTM paint order so
        // MOVE_SEQUENCE_TO_BACK re-layers correctly: later-painted scenes draw
        // over earlier ones on the shared raster.
        const ordered = [...rootState.scenes].sort(
            (a, b) => sequencePaintIndex(rootState, a) - sequencePaintIndex(rootState, b),
        );
        // The node pass (FUN_1048_1acb dc:14988): a node left in state 4 by the
        // previous pass goes back to 0 here, AFTER this tick's ADS walk has read it.
        // So IF_PLAYED sees each completion for exactly one tick.
        for (const scene of ordered) scene.playedPulse = false;
        ordered.forEach((scene) => {
            if (!isTtmFinished(scene) && scene.timeLimitTicks !== null && Number.isFinite(scene.timeLimitTicks)) {
                scene.timeLimitTicks--;
                if (scene.timeLimitTicks <= 0) {
                    scene.state.played = true;
                    scene.state.frameDeadline = null;
                    scene.runState = TtmRunState.FINISHED;
                    scene.playedPulse = true; // timer expiry -> state 4 (dc:15062)
                    sceneLog(scene.state, 'TIME_LIMIT', sceneLabel(rootState.scenesRes, scene.sceneIdx, scene.tagId));
                    return;
                }
            }
            const isEnvironmentOwner = scene.environment?.owner === scene;
            if (!canRunTtmScene(scene)) return;
            // A held frame (FUN_1048_196e): its deadline is on the original 16 ms game
            // clock, which is only read at a present, so the hold elapses at the first
            // present whose clock has reached the deadline. A frame that changed the
            // thread's delay is drawn once more at that present (holdRedraw) because
            // the binary anchors its deadline at the frame's own present and only
            // advances the thread AFTER drawing the frame whose hold elapsed.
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

            // Frame advancement is gated to the effective ~55 ms WM_TIMER present: we
            // only ADVANCE (run the script to emit the next frame) on a present tick;
            // otherwise hold the current frame untouched -- its recorded execution
            // state, runState, and frameOps carry over, so ADS sequencing reads a
            // stable scene and composeTtmFrame keeps drawing the held frame.
            //
            // EXCEPTION: a just-added scene draws its FIRST frame on the tick it is
            // armed, matching the original's arm->draw order within one tick. Without
            // this, a scene added on a non-present fine tick would stay blank until the
            // next present tick, so a hand-off shows a background-only frame while the
            // successor waits to draw (the 2-tick blip). The first frame is a one-time
            // bootstrap; every later advance is present-gated as normal.
            if (!rootState.isPresentTick && scene.needsFirstFrame !== true) return;

            if (!isTtmFinished(scene)) {
                scene.needsFirstFrame = false;
                scene.runState = TtmRunState.RUNNING;
                scene.execution = runScript(scene.state, scene.state.script || scene.script);
                // A PURGE frame with zero delay has no hold, so the sequence ends in the
                // same tick (FUN_1048_196e passes at once with delay 0, and FUN_1048_1acb
                // sets runstate 4 before the next tick). This is why the original
                // never shows zero-delay loaders such as JOHNNY:6's 3:9 or ACTIVITY:11's
                // 5:20/5:42 as live threads.
                if (scene.execution.frameBoundary?.delayTicks === 0 && scene.state.endOfSequence) {
                    scene.execution = runScript(scene.state, scene.state.script || scene.script);
                }
                if (scene.execution.frameBoundary) {
                    const mapped = rootState.timingCompatibility.mapFrameBoundary(scene.execution.frameBoundary, {
                        sceneIdx: scene.sceneIdx,
                        tagId: scene.tagId,
                    });
                    // The deadline is `now + delay` on the game clock as read at this
                    // present (a first frame drawn between presents uses the latest
                    // present's reading). A SET_DELAY that changed the thread's delay
                    // (FUN_1048_1acb compares it with the stored +0x29) anchors the
                    // deadline here, so the frame is also drawn at the present its hold
                    // elapses; an unchanged delay was anchored at the previous frame's
                    // passing present, which is this one. Delay 0 passes at once.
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
                        // The thread keeps its stored delay (+0x29) across a retry, so
                        // the restarted body's SET_DELAY is not a change.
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
                        scene.playedPulse = true; // TTM end -> state 4 (dc:15009)
                    }
                }
            }
        });

        // Age finished scenes for composeTtmFrame. `agedOut` is a three-state flag:
        // `undefined` while running; `false` on the FIRST tick a scene is finished
        // (composeTtmFrame draws its final frame once more, so it stays visible while
        // its successor first paints); `true` on every later tick (dropped). Runs
        // every compose tick, so a finished scene that is never explicitly stopped
        // still ages out after one tick and can never freeze on the raster. A revived
        // (retried) scene is reset to `undefined`.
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
            // Draw -> present -> restore: last tick's draws are erased back to the
            // plate before this tick's ADS walk and node pass draw anything.
            restoreWorldRaster(state);
            const completed = this.#runAdsController();
            const data = state.data as LoadedAdsResource | null | undefined;
            const scene = data?.scenes?.[state.currentScene];
            const compose = !state.continue || scene === undefined;
            if (compose && scene === undefined) {
                this.#runTtmController();
            }
            return {
                completed,
                presentation: Object.freeze({
                    // ADS controller-only ticks do not replace the retained
                    // framebuffer. Clearing here exposes the background until
                    // the next TTM frame and causes visible actor flashes.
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
        const data = state.data as LoadedAdsResource | null | undefined;
        if (!data?.scenes) return false;
        const sceneIndex = data.scenes.findIndex((scene) => scene.tagId?.id === tagId);
        if (sceneIndex === -1) return false;

        traceEvent(state, 'runtime-control', { action: 'jump-to-scene', tagId });
        state.currentScene = sceneIndex;
        // Re-arm the tag table for the jumped-to tag (flags + WHILE resume reset),
        // even when re-jumping to the same tag index.
        this.#adsProgramScene = -1;
        // Default to the browser's single-gag completion path (adsSceneEnd set, so
        // completion runs through the concluding-children hold + `blockers` check),
        // NOT the legacy free-run where the linear PC drives to script END. Tests and
        // probes MUST see the same completion model the browser uses -- the divergence
        // between the two was the source of a long mis-diagnosis. Interactive debug
        // scene-stepping opts out (`single: false`) to keep its free-run preview.
        state.singleAdsScene = single;
        state.adsSceneEnd = single ? sceneIndex + 1 : null;
        state.playedHistory.clear();
        // Prune stored backgrounds on the OLD environment map before discarding it,
        // so a persistent background does not survive the jump onto the raster.
        // (resetAdsDisplayList also drops the scene list and the ADDed-node
        // record -- shared with clearAdsSceneBatch.)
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
        const data = state.data as LoadedAdsResource | null | undefined;
        if (!data?.scenes) return;
        const scenes = data.scenes.filter((scene) => scene.tagId?.id);
        const currentTag = data.scenes[state.currentScene]?.tagId?.id;
        const currentIndex = Math.max(
            0,
            scenes.findIndex((scene) => scene.tagId.id === currentTag),
        );
        const nextIndex = Math.max(0, Math.min(scenes.length - 1, currentIndex + Math.sign(direction)));
        const nextTag = scenes[nextIndex]?.tagId.id;
        if (nextTag !== undefined) {
            // Debug preview keeps the legacy free-run flow (no single-gag hold), so
            // stepping repeatedly through scenes behaves as before.
            this.jumpToScene(nextTag, { single: false });
        }
    }

    setNightMode(isNight: boolean): void {
        const state = this.state;
        if (state.type !== 'ADS') return;
        state.isNightMode = isNight;
        // A host selection may own day/night in titleState. Keep that
        // presentation contract in sync with the legacy runtime control so
        // drawBackground does not immediately override the selected ocean.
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
