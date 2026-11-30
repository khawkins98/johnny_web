import { traceEvent } from './trace-event.ts';
import type { TraceStateLike } from './trace-event.ts';
import { emitFrameOperation, FrameOperationType } from './frame-operation.ts';
import type { FrameOperationStateLike } from './frame-operation.ts';

export interface BeginSceneFrameStateLike extends FrameOperationStateLike, TraceStateLike {
    layerRevision?: number;
}

/**
 * Begin a new logical TTM frame and optionally seed it from a GET/PUT slot.
 */
export const beginSceneFrame = (state: BeginSceneFrameStateLike, restoreSlot: number): void => {
    state.layerRevision = (state.layerRevision || 0) + 1;
    emitFrameOperation(state, {
        type: FrameOperationType.BEGIN_SCENE_FRAME,
        restoreSlot,
    });
    traceEvent(state, 'scene-frame-begin', { restoreSlot, revision: state.layerRevision });
};
