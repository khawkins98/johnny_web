export const AudioOperationType = Object.freeze({
    PLAY_SAMPLE: 'play-sample',
} as const);

export type AudioOperationTypeValue = (typeof AudioOperationType)[keyof typeof AudioOperationType];

export interface AudioOperation {
    readonly type: AudioOperationTypeValue;
    readonly sample: number;
    readonly tick: number | null;
    readonly sceneIdx: number | null;
    readonly tagId: number | null;
}

export interface AudioOperationStateLike {
    getTraceTick?: () => number;
    tick?: number | null;
    sceneIdx?: number | null;
    tagId?: number | null;
    audioOperations?: AudioOperation[];
}

export const emitPlaySample = (state: AudioOperationStateLike, sample: number): AudioOperation => {
    const operation: AudioOperation = Object.freeze({
        type: AudioOperationType.PLAY_SAMPLE,
        sample,
        tick: state.getTraceTick?.() ?? state.tick ?? null,
        sceneIdx: state.sceneIdx ?? null,
        tagId: state.tagId ?? null,
    });
    state.audioOperations?.push(operation);
    return operation;
};
