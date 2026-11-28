/**
 * ads-scene-changes.ts — the ADS node table, as operations on the runtime's
 * child-scene display list (`state.scenes`).
 */
import { getSceneState, runCountToRunMode } from './scene-factory.ts';
import type { DgdsSceneNode } from './scene-factory.ts';
import { sceneLabel, sceneLog, verboseLog } from './scripting-log.ts';
import { emitFrameOperation, FrameOperationType } from './frame-operation.ts';
import { pruneEnvironmentBackground } from './composition.ts';
import { isTtmFinished, TtmRunState } from './ttm-run-state.ts';
import { runSetupOps } from './script-runner.ts';
import type { DgdsRuntimeState } from './runtime.ts';

const keyOf = (sceneIdx: number, tagId: number): string => `${sceneIdx}:${tagId}`;

export const resetAdsDisplayList = (state: DgdsRuntimeState): void => {
    state.scenes = [];
    state.adsAdded = new Set();
    state.stoppedAdsNodes = new Map();
    for (const sceneIdx of state.ttmEnvironments?.keys?.() || []) {
        pruneEnvironmentBackground(state, sceneIdx);
    }
    if (state.saveBkg?.[0]) {
        state.saveBkg[0].canDraw = false;
        state.saveBkg[0].surface?.clear?.();
    }
};

export const clearAdsSceneBatch = (state: DgdsRuntimeState): void => {
    state.scenes.forEach((s) => state.playedHistory?.add(keyOf(s.sceneIdx, s.tagId)));
    resetAdsDisplayList(state);
    emitFrameOperation(state, { type: FrameOperationType.CLEAR_SURFACE });
};

export const findSceneNode = (
    state: Pick<DgdsRuntimeState, 'scenes'>,
    sceneIdx: number,
    tagId: number,
): DgdsSceneNode | undefined => state.scenes.find((s) => s.sceneIdx === sceneIdx && s.tagId === tagId);

const removeSceneNode = (state: DgdsRuntimeState, sceneIdx: number, tagId: number): boolean => {
    let index: number;
    let removed = false;
    while ((index = state.scenes.findIndex((sc) => sc.sceneIdx === sceneIdx && sc.tagId === tagId)) !== -1) {
        state.playedHistory?.add(keyOf(sceneIdx, tagId));
        state.scenes.splice(index, 1);
        removed = true;
    }
    return removed;
};

export const addSceneNode = (
    state: DgdsRuntimeState,
    sceneIdx: number,
    tagId: number,
    runCount: number,
    proportion: number,
    { restart = false } = {},
): DgdsSceneNode | undefined => {
    const key = keyOf(sceneIdx, tagId);
    state.adsAdded ||= new Set();
    state.adsAdded.add(key);
    const present = findSceneNode(state, sceneIdx, tagId);
    if (present !== undefined && !isTtmFinished(present) && !restart) {
        Object.assign(present, runCountToRunMode(runCount, state.timingCompatibility));
        return present;
    }
    if (present !== undefined) {
        removeSceneNode(state, sceneIdx, tagId);
    }
    const stoppedNodes = state.stoppedAdsNodes;
    const stopped = stoppedNodes?.get(key);
    if (stopped && stoppedNodes) {
        stoppedNodes.delete(key);
        if (!restart) {
            Object.assign(stopped, runCountToRunMode(runCount, state.timingCompatibility));
            stopped.proportion = proportion;
            stopped.runState = TtmRunState.STARTING;
            stopped.needsFirstFrame = true;
            state.scenes.push(stopped);
            return stopped;
        }
    }
    const scene = getSceneState(state, sceneIdx, tagId, runCount, proportion);
    if (scene === undefined) return undefined;
    if (scene.environment?.owner === scene && !scene.environment.ready) {
        runSetupOps(scene.state, (scene.script || scene.state.script || []).slice(0, scene.prologueLength || 0));
        scene.state.reentry = scene.prologueLength || 0;
        scene.environment.ready = true;
    }
    scene.needsFirstFrame = true;
    sceneLog(state, 'ADD_SCENE', sceneLabel(state.scenesRes, sceneIdx, tagId));
    state.scenes.push(scene);
    return scene;
};

export const stopSceneNode = (state: DgdsRuntimeState, sceneIdx: number, tagId: number): void => {
    const scene = findSceneNode(state, sceneIdx, tagId);
    if (scene && removeSceneNode(state, sceneIdx, tagId)) {
        state.stoppedAdsNodes ||= new Map();
        state.stoppedAdsNodes.set(keyOf(sceneIdx, tagId), scene);
        sceneLog(state, 'STOP_SCENE', sceneLabel(state.scenesRes, sceneIdx, tagId));
        return;
    }
    verboseLog(`STOP_SCENE ${sceneIdx}:${tagId}: already inactive (no-op)`);
};

export const resetSceneNode = (state: DgdsRuntimeState, sceneIdx: number, tagId: number): void => {
    removeSceneNode(state, sceneIdx, tagId);
    state.stoppedAdsNodes?.delete(keyOf(sceneIdx, tagId));
    state.adsAdded?.delete(keyOf(sceneIdx, tagId));
};
