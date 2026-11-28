import { FrameOperationType } from './frame-operation.ts';
import type { FrameOperation } from './frame-operation.ts';
import type { DgdsSurface, Rect, RegionSnapshot } from './surface.ts';
import type { LoadedBmpResource } from '../resources/bmp.ts';

export interface SavedBackgroundSlot {
    surface: DgdsSurface;
    x: number;
    y: number;
    width: number;
    height: number;
    canDraw: boolean;
    revision: number;
}

export interface SurfacePresenterStateLike {
    surface: DgdsSurface;
    saveBkg: SavedBackgroundSlot[];
    res: (LoadedBmpResource | undefined)[];
    frameOps?: FrameOperation[];
    getSlots?: (RegionSnapshot | null | undefined)[];
    titleState?: { sceneOffset?: { x: number; y: number } } | null;
}

const setSavedRect = (saved: SavedBackgroundSlot, rect: Rect) => {
    saved.canDraw = true;
    saved.x = rect.x;
    saved.y = rect.y;
    saved.width = rect.width;
    saved.height = rect.height;
    saved.revision = (saved.revision || 0) + 1;
};

const RECORDED_DRAWS = new Set<string>([
    FrameOperationType.DRAW_SPRITE,
    FrameOperationType.FILL_RECT,
    FrameOperationType.FILL_CIRCLE,
    FrameOperationType.DRAW_LINE,
]);

export const presentSurfaceFrameOperation = (
    state: SurfacePresenterStateLike,
    operation: FrameOperation,
    replay = false,
): void => {
    const offset = state.titleState?.sceneOffset || { x: 0, y: 0 };
    const x = (value: number) => value + offset.x;
    const y = (value: number) => value + offset.y;
    const rect = (value: Rect): Rect => ({ ...value, x: x(value.x), y: y(value.y) });

    if (!replay && operation.type === FrameOperationType.BEGIN_SCENE_FRAME) {
        state.frameOps = [];
    } else if (!replay && RECORDED_DRAWS.has(operation.type)) {
        (state.frameOps ||= []).push(operation);
    } else if (!replay && operation.type === FrameOperationType.PUT_REGION) {
        const slot = operation.slot ?? 0;
        const region = state.getSlots?.[slot];
        if (!region) return;
        operation = Object.freeze({ ...operation, region });
        (state.frameOps ||= []).push(operation);
    }

    switch (operation.type) {
        case FrameOperationType.CLEAR_SURFACE:
            state.surface.clear();
            break;

        case FrameOperationType.BEGIN_SCENE_FRAME:
            break;

        case FrameOperationType.STORE_AREA: {
            const saved = state.saveBkg[operation.slot ?? 0];
            if (!saved || !operation.rect) break;
            const shifted = rect(operation.rect);
            setSavedRect(saved, shifted);
            saved.surface.replaceRegionFrom(state.surface, shifted);
            break;
        }

        case FrameOperationType.GET_REGION:
            if (!replay && operation.rect) {
                (state.getSlots ||= [])[operation.slot ?? 0] = state.surface.getRegion?.(rect(operation.rect));
            }
            break;

        case FrameOperationType.PUT_REGION:
            if (operation.region) state.surface.putRegion?.(operation.region);
            break;

        case FrameOperationType.SAVE_IMAGE_REGION:
            break;

        case FrameOperationType.DRAW_LINE:
            state.surface.drawLine(
                x(operation.x1 ?? 0),
                y(operation.y1 ?? 0),
                x(operation.x2 ?? 0),
                y(operation.y2 ?? 0),
                operation.color,
            );
            break;

        case FrameOperationType.FILL_RECT:
            state.surface.fillRect(
                x(operation.x ?? 0),
                y(operation.y ?? 0),
                operation.width ?? 0,
                operation.height ?? 0,
                operation.color,
            );
            break;

        case FrameOperationType.FILL_CIRCLE:
            state.surface.fillCircle(x(operation.x ?? 0), y(operation.y ?? 0), operation.radius ?? 0, operation.color);
            break;

        case FrameOperationType.DRAW_SPRITE: {
            const image = state.res[operation.slot ?? 0]?.images?.[operation.frame ?? 0];
            if (!image) break;
            state.surface.drawSprite(image, x(operation.x ?? 0), y(operation.y ?? 0), {
                clip: operation.clip ? rect(operation.clip) : operation.clip,
                flipX: operation.flipX,
            });
            break;
        }

        default:
            break;
    }
};
