export interface TraceSink {
    readonly active?: boolean;
    readonly pixelHashes?: boolean;
    record: (type: string, data?: Record<string, unknown>) => void;
}

export interface TraceStateLike {
    trace?: TraceSink | null;
    getTraceTick?: () => number;
    tick?: number | null;
    sceneIdx?: number | null;
    tagId?: number | null;
}

const sceneIdentity = (state: TraceStateLike) => ({
    sceneIdx: state.sceneIdx ?? null,
    tagId: state.tagId ?? null,
});

export const traceEvent = (state: TraceStateLike, type: string, data: Record<string, unknown> = {}): void => {
    state.trace?.record(type, {
        tick: state.getTraceTick?.() ?? state.tick ?? null,
        ...sceneIdentity(state),
        ...data,
    });
};
