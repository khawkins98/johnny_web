import type { PaletteColor } from '../palette.ts';
import type { Rect, RegionSnapshot } from './surface.ts';

export const FrameOperationType = Object.freeze({
    CLEAR_SURFACE: 'clear-surface',
    BEGIN_SCENE_FRAME: 'begin-scene-frame',
    STORE_AREA: 'store-area',
    SAVE_IMAGE_REGION: 'save-image-region',
    GET_REGION: 'get-region',
    PUT_REGION: 'put-region',
    DRAW_LINE: 'draw-line',
    FILL_RECT: 'fill-rect',
    FILL_CIRCLE: 'fill-circle',
    DRAW_SPRITE: 'draw-sprite',
} as const);

export type FrameOperationTypeValue = (typeof FrameOperationType)[keyof typeof FrameOperationType];

export type FrameColor = string | PaletteColor;

export interface FrameOperationInput {
    type: FrameOperationTypeValue;
    slot?: number;
    restoreSlot?: number;
    rect?: Rect;
    clip?: Rect;
    color?: FrameColor;
    x1?: number;
    y1?: number;
    x2?: number;
    y2?: number;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    radius?: number;
    frame?: number;
    flipX?: boolean;
    region?: RegionSnapshot;
}

export interface FrameOperation extends FrameOperationInput {
    readonly tick: number | null;
    readonly sceneIdx: number | null;
    readonly tagId: number | null;
}

export interface FrameOperationStateLike {
    getTraceTick?: () => number;
    tick?: number | null;
    sceneIdx?: number | null;
    tagId?: number | null;
    frameOperations?: FrameOperation[];
    presentFrameOperation?: (state: never, operation: FrameOperation, replay?: boolean) => void;
}

/**
 * Emit one host-neutral drawing operation and synchronously present it through
 * the injected adapter. Synchronous presentation preserves DGDS GET/PUT
 * ordering while keeping surface retention details out of opcode callbacks.
 */
export const emitFrameOperation = <TState extends FrameOperationStateLike>(
    state: TState,
    operation: FrameOperationInput,
): FrameOperation => {
    const rect = operation.rect ? Object.freeze({ ...operation.rect }) : undefined;
    const clip = operation.clip ? Object.freeze({ ...operation.clip }) : undefined;
    const color =
        operation.color && typeof operation.color === 'object'
            ? Object.freeze({ ...operation.color })
            : operation.color;
    const emitted: FrameOperation = Object.freeze({
        ...operation,
        ...(rect ? { rect } : {}),
        ...(clip ? { clip } : {}),
        ...(color !== undefined ? { color } : {}),
        tick: state.getTraceTick?.() ?? state.tick ?? null,
        sceneIdx: state.sceneIdx ?? null,
        tagId: state.tagId ?? null,
    });
    state.frameOperations?.push(emitted);
    (state.presentFrameOperation as ((s: TState, op: FrameOperation, replay?: boolean) => void) | undefined)?.(
        state,
        emitted,
    );
    return emitted;
};
