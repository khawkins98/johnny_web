import { isTtmFinished } from '../ttm-run-state.ts';
import type { TtmRunStateLike } from '../ttm-run-state.ts';

export interface CompletionSceneLike extends TtmRunStateLike {
    sceneIdx: number;
    tagId: number;
}

export interface CompletionStateLike {
    scenes?: readonly CompletionSceneLike[];
    adsTagEnded?: boolean;
}

export interface CompletionView {
    oracleComplete: boolean;
    tagEnded: boolean;
    liveThreads: string[];
}

export const isLiveThread = (scene: TtmRunStateLike | null | undefined): boolean =>
    scene != null && !isTtmFinished(scene);

export const isGagComplete = (state: CompletionStateLike): boolean => {
    const liveThreads = (state.scenes || []).filter(isLiveThread);
    return state.adsTagEnded === true && liveThreads.length === 0;
};

export const completionView = (state: CompletionStateLike): CompletionView => {
    const liveThreads = (state.scenes || []).filter(isLiveThread).map((s) => `${s.sceneIdx}:${s.tagId}`);
    const tagEnded = state.adsTagEnded === true;
    return { oracleComplete: tagEnded && liveThreads.length === 0, tagEnded, liveThreads };
};
