/**
 * scene-factory.ts — Builds TTM scene state objects spawned by ADS branches.
 */
import { pendingExecution } from './execution-outcome.ts';
import type { ExecutionOutcome } from './execution-outcome.ts';
import { debugLog } from './log.ts';
import { TtmRunMode, TtmRunState } from './ttm-run-state.ts';
import type { TtmRunModeValue, TtmRunStateValue } from './ttm-run-state.ts';
import { sequenceKey } from './ttm-sequence-order.ts';
import { getTtmThreadScript } from './ttm-thread-script.ts';
import type { PaletteColor } from '../palette.ts';
import type { ResourceProvider } from '../resource-provider.ts';
import type { LoadedBmpResource } from '../resources/bmp.ts';
import type { LoadedScrResource } from '../resources/scr.ts';
import type { LoadedTtmResource, TtmCommand } from '../resources/ttm.ts';
import type { AdsTag } from '../resources/ads.ts';
import type { AudioOperation } from './audio-operation.ts';
import type { FrameOperation } from './frame-operation.ts';
import type { FrameBoundary } from './frame-timing.ts';
import type { DgdsSurface, Rect, RegionSnapshot, SurfaceFactory } from './surface.ts';
import type { SavedBackgroundSlot } from './surface-frame-presenter.ts';
import type { TraceSink } from './trace-event.ts';
import type { DgdsRuntimeState, DgdsTitleState, DgdsGameConfig } from './runtime.ts';

export interface TtmEnvironmentAssets {
    res: (LoadedBmpResource | undefined)[];
    bkgScreen: LoadedScrResource | LoadedBmpResource | null;
    bkgRes: LoadedBmpResource | null;
    bkgRaft: LoadedBmpResource | null;
    bkgOcean: LoadedScrResource[];
    saveBkg: SavedBackgroundSlot[];
    getSlots: (RegionSnapshot | null | undefined)[];
    backgroundId: number | undefined;
    foregroundColor: PaletteColor | undefined;
    backgroundColor: PaletteColor | undefined;
    cloudIdx: number;
    cloudX: number;
    cloudY: number;
    cloudElapsed: number;
    waveElapsed: number;
    waveFrame: number;
}

export interface TtmRuntimeState extends TtmEnvironmentAssets {
    reentry: number;
    reentryNow?: number;
    jumpTo?: number;
    lastCommand: boolean;
    runs: number;
    played: boolean;
    continue: boolean;
    skip: boolean;
    delay: number;
    frameDeadline: number | null;
    holdDelay: number;
    holdRedraw: boolean;
    frameReady: boolean;
    frameBoundary: FrameBoundary | null;
    gotoRestart: boolean;
    endOfSequence?: boolean;
    clip: Rect;
    type: 'TTM';
    sceneIdx: number;
    tagId: number;
    gagId: AdsTag | number | undefined;
    surface: DgdsSurface;
    root: DgdsRuntimeState;
    allScenes: DgdsSceneNode[];
    resourceProvider: ResourceProvider;
    audioOperations: AudioOperation[];
    frameOperations: FrameOperation[];
    presentFrameOperation: DgdsRuntimeState['presentFrameOperation'];
    scenesRes: (LoadedTtmResource | undefined)[];
    random: () => number;
    storyRandom: DgdsRuntimeState['storyRandom'];
    game: DgdsGameConfig | null;
    titleState: DgdsTitleState | null;
    trace: TraceSink | null;
    getTraceTick: () => number;
    layerRevision: number;
    slot: number;
    saveIndex: number;
    isNightMode: boolean;
    dayOceanIndex?: number;
    frameOps?: FrameOperation[];
    script?: TtmCommand[];
}

export interface TtmEnvironment {
    assets: TtmRuntimeState | TtmEnvironmentAssets;
    owner: DgdsSceneNode;
    ready: boolean;
    surfaceFactory: SurfaceFactory;
}

export interface DgdsSceneNode {
    sceneIdx: number;
    tagId: number;
    script: TtmCommand[];
    state: TtmRuntimeState;
    runState: TtmRunStateValue;
    runMode: TtmRunModeValue;
    retries: number;
    timeLimitTicks: number | null;
    proportion: number;
    sequenceKey: string;
    environment: TtmEnvironment;
    execution: ExecutionOutcome;
    playedPulse?: boolean;
    needsFirstFrame?: boolean;
    agedOut?: boolean;
    prologueLength?: number;
    targetStart?: number;
}

const initialState = {
    reentry: 0,
    lastCommand: false,
    runs: 0,
    played: false,
    continue: true,
    skip: false,
    backgroundId: 1,
    delay: 0,
    frameDeadline: null as number | null,
    holdDelay: 0,
    holdRedraw: false,
    frameReady: false,
    frameBoundary: null as FrameBoundary | null,
    gotoRestart: false,
    clip: { x: 0, y: 0, width: 640, height: 480 },
};

export const runCountToRunMode = (
    runCount: number,
    timingCompatibility: { mapTimeLimit?: (ticks: number) => number } | null = null,
): { retries: number; timeLimitTicks: number | null; runMode: TtmRunModeValue } => ({
    retries: runCount > 0 ? runCount - 1 : 0,
    timeLimitTicks: runCount < 0 ? (timingCompatibility?.mapTimeLimit?.(-runCount) ?? -runCount) : null,
    runMode: runCount < 0 ? TtmRunMode.TIME_LIMITED : runCount > 1 ? TtmRunMode.COUNTED : TtmRunMode.ONCE,
});

export const createTtmRuntimeState = (
    parent: DgdsRuntimeState,
    assets: TtmEnvironmentAssets | TtmRuntimeState,
    sceneIdx: number,
    tagId: number,
): TtmRuntimeState => ({
    ...initialState,
    clip: { ...initialState.clip },
    type: 'TTM',
    sceneIdx,
    tagId,
    gagId: parent.data?.scenes?.[parent.currentScene]?.tagId,
    surface: parent.surface,
    root: parent,
    allScenes: parent.scenes,

    resourceProvider: parent.resourceProvider,
    audioOperations: parent.audioOperations,
    frameOperations: parent.frameOperations,
    presentFrameOperation: parent.presentFrameOperation,
    scenesRes: parent.scenesRes,
    random: parent.random,
    storyRandom: parent.storyRandom,
    game: parent.game,
    titleState: parent.titleState,
    trace: parent.trace,
    getTraceTick: () => parent.tick,
    layerRevision: 0,

    res: assets.res || [],
    bkgScreen: assets.bkgScreen || null,
    bkgRes: assets.bkgRes || null,
    bkgRaft: assets.bkgRaft || null,
    bkgOcean: assets.bkgOcean || [],
    saveBkg: assets.saveBkg,
    getSlots: assets.getSlots,

    slot: 0,
    saveIndex: 0,
    backgroundId: assets.backgroundId ?? parent.backgroundId ?? 1,
    isNightMode: parent.isNightMode === true,
    foregroundColor: assets.foregroundColor,
    backgroundColor: assets.backgroundColor,
    cloudIdx: assets.cloudIdx,
    cloudX: assets.cloudX,
    cloudY: assets.cloudY,
    cloudElapsed: assets.cloudElapsed || 0,
    waveElapsed: assets.waveElapsed || 0,
    waveFrame: assets.waveFrame || 0,
});

const createSaveSlot = (surfaceFactory: SurfaceFactory): SavedBackgroundSlot => ({
    surface: surfaceFactory(),
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    canDraw: false,
    revision: 0,
});

const createTtmEnvironmentAssets = (parent: DgdsRuntimeState): TtmEnvironmentAssets => {
    if (typeof parent.surfaceFactory !== 'function') {
        throw new TypeError('TTM runtime requires an injected surfaceFactory');
    }

    return {
        res: [],
        bkgScreen: null,
        bkgRes: null,
        bkgRaft: null,
        bkgOcean: [],
        saveBkg: [createSaveSlot(parent.surfaceFactory)],
        getSlots: [null],
        backgroundId: parent.backgroundId,
        foregroundColor: parent.foregroundColor,
        backgroundColor: parent.backgroundColor,
        cloudIdx: parent.cloudIdx,
        cloudX: parent.cloudX,
        cloudY: parent.cloudY,
        cloudElapsed: parent.cloudElapsed,
        waveElapsed: parent.waveElapsed ?? 0,
        waveFrame: parent.waveFrame ?? 0,
    };
};

export const canRunTtmScene = (scene: Pick<DgdsSceneNode, 'environment'>): boolean =>
    !scene.environment || scene.environment.ready || scene.environment.owner === scene;

export const getSceneState = (
    state: DgdsRuntimeState,
    sceneIdx: number,
    tagId: number,
    runCount: number,
    proportion: number,
): DgdsSceneNode | undefined => {
    const ttm = state.scenesRes[sceneIdx];
    if (ttm === undefined || ttm.scenes === undefined) {
        debugLog('add failed ttm', sceneIdx, tagId);
        return undefined;
    }
    const sequenceOrder = ttm.scenes.findIndex((s) => s.tagId === tagId);
    const scene = ttm.scenes[sequenceOrder];
    if (!scene || scene.script === undefined) {
        debugLog('add failed script', sceneIdx, tagId, scene, ttm);
        return undefined;
    }

    const threadScript = getTtmThreadScript(ttm, tagId);
    if (!threadScript) {
        debugLog('add failed script', sceneIdx, tagId, scene, ttm);
        return undefined;
    }

    state.ttmEnvironments ||= new Map();
    let environment = state.ttmEnvironments.get(sceneIdx);
    const mode = runCountToRunMode(runCount, state.timingCompatibility);
    let nodeState: TtmRuntimeState;
    let prologueLength: number | undefined;
    let targetStart: number | undefined;
    let finalScript = threadScript;

    if (!environment) {
        const assets = createTtmEnvironmentAssets(state);
        const firstPrologue = ttm.scenes[0]?.script ?? [];
        prologueLength = firstPrologue.length;
        finalScript = [...firstPrologue, ...threadScript];
        targetStart = prologueLength;
        nodeState = createTtmRuntimeState(state, assets, sceneIdx, tagId);
        environment = {
            assets: nodeState,
            owner: undefined as unknown as DgdsSceneNode,
            ready: prologueLength === 0,
            surfaceFactory: state.surfaceFactory,
        };
        state.ttmEnvironments.set(sceneIdx, environment);
    } else {
        nodeState = createTtmRuntimeState(state, environment.assets, sceneIdx, tagId);
    }

    const node: DgdsSceneNode = {
        ...scene,
        sceneIdx,
        ...mode,
        proportion,
        runState: TtmRunState.STARTING,
        sequenceKey: sequenceKey(sceneIdx, tagId),
        script: finalScript,
        state: nodeState,
        environment,
        execution: pendingExecution(nodeState),
        ...(prologueLength !== undefined ? { prologueLength } : {}),
        ...(targetStart !== undefined ? { targetStart } : {}),
    };
    if (!environment.owner) {
        environment.owner = node;
    }
    return node;
};
