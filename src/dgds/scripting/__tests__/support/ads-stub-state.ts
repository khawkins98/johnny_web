import { createAdsProgram } from '../../ads-walker.ts';
import type { AdsProgram } from '../../ads-walker.ts';
import { TtmRunState } from '../../ttm-run-state.ts';
import type { DgdsRuntimeState, DgdsSceneNode } from '../../runtime.ts';

export const op = (opcode: number, ...params: number[]) => ({ opcode, params });

export const makeAdsState = (
    sceneIdxTags: Record<string, number[]>,
    {
        random = () => 0,
        faithfulPick = null,
        hostManagedTransitions = true,
    }: {
        random?: () => number;
        faithfulPick?: ((total: number) => number) | null;
        hostManagedTransitions?: boolean;
    } = {},
): DgdsRuntimeState => {
    const scenesRes: Record<string, { scenes: Array<{ tagId: number; script: never[] }> }> = {};
    for (const [sceneIdx, tags] of Object.entries(sceneIdxTags)) {
        scenesRes[sceneIdx] = {
            scenes: tags.map((tagId) => ({ tagId, script: [] })),
        };
    }
    return {
        type: 'ADS',
        currentScene: 0,
        scenes: [],
        adsAdded: new Set(),
        playedHistory: new Set(),
        ttmSequenceOrder: [],
        random,
        ...(faithfulPick ? { faithfulPick } : {}),
        scenesRes,
        surface: {},
        surfaceFactory: () => ({}),
        hostManagedTransitions,
        fadingOut: false,
        fadeOpacity: 0,
    } as unknown as DgdsRuntimeState;
};

export const makeProgram = (...scripts: Array<Array<{ opcode: number; params: number[] }>>): AdsProgram =>
    createAdsProgram({
        scenes: scripts.map((script, index) => ({
            tagId: { id: index + 1, description: '' },
            script: script as never[],
        })),
    });

export const find = (
    state: Pick<DgdsRuntimeState, 'scenes'>,
    sceneIdx: number,
    tagId: number,
): DgdsSceneNode | undefined => state.scenes.find((s) => s.sceneIdx === sceneIdx && s.tagId === tagId);

export const count = (state: Pick<DgdsRuntimeState, 'scenes'>, sceneIdx: number, tagId: number): number =>
    state.scenes.filter((s) => s.sceneIdx === sceneIdx && s.tagId === tagId).length;

export const finishNode = (state: Pick<DgdsRuntimeState, 'scenes'>, sceneIdx: number, tagId: number): void => {
    const scene = find(state, sceneIdx, tagId);
    if (!scene) return;
    scene.runState = TtmRunState.FINISHED;
    scene.playedPulse = true;
};

export const clearPulses = (state: Pick<DgdsRuntimeState, 'scenes'>): void => {
    for (const scene of state.scenes) scene.playedPulse = false;
};
