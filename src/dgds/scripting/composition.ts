import { sequencePaintIndex } from './ttm-sequence-order.ts';
import { isTtmFinished } from './ttm-run-state.ts';
import { presentSurfaceFrameOperation } from './surface-frame-presenter.ts';
import type { SavedBackgroundSlot, SurfacePresenterStateLike } from './surface-frame-presenter.ts';
import type { DgdsSurface, Rect } from './surface.ts';
import type { TraceSink } from './trace-event.ts';

export interface CompositionSceneLike {
    sceneIdx: number;
    tagId: number;
    sequenceKey: string;
    runState?: string | null;
    agedOut?: boolean;
    state?: SurfacePresenterStateLike;
}

export interface CompositionEnvironmentLike {
    assets?: {
        saveBkg?: SavedBackgroundSlot[];
    };
}

export interface CompositionStateLike {
    surface?: DgdsSurface | null;
    scenes?: CompositionSceneLike[];
    ttmSequenceOrder?: readonly string[];
    ttmEnvironments?: Map<number, CompositionEnvironmentLike>;
    trace?: TraceSink | null;
    tick?: number;
}

const drawPlates = (state: CompositionStateLike, surface: DgdsSurface, rect?: Rect) => {
    for (const environment of state.ttmEnvironments?.values?.() || []) {
        const stored = environment?.assets?.saveBkg?.[0];
        if (stored?.canDraw) surface.drawSurface(stored.surface, rect);
    }
};

export const restoreWorldRaster = (state: CompositionStateLike): void => {
    const surface = state.surface;
    const dirty = surface?.takeDrawnRects?.();
    if (!surface || !dirty?.length) return;
    const plates: DgdsSurface[] = [];
    for (const environment of state.ttmEnvironments?.values?.() || []) {
        const stored = environment?.assets?.saveBkg?.[0];
        if (stored?.canDraw) plates.push(stored.surface);
    }
    for (const rect of dirty) {
        surface.restoreRegionFrom?.(plates[0] ?? null, rect);
        for (const plate of plates.slice(1)) surface.drawSurface(plate, rect);
    }
    surface.takeDrawnRects?.();
};

export const composeTtmFrame = (state: CompositionStateLike): void => {
    const surface = state.surface;
    if (!surface) return;
    surface.clear();
    drawPlates(state, surface);
    surface.takeDrawnRects?.();
    const ordered = [...(state.scenes || [])].sort(
        (left, right) => sequencePaintIndex(state, left) - sequencePaintIndex(state, right),
    );
    for (const scene of ordered) {
        if (isTtmFinished(scene) && scene.agedOut !== false) continue;
        const ops = scene.state?.frameOps;
        if (!ops || ops.length === 0 || !scene.state) continue;
        for (const op of ops) presentSurfaceFrameOperation(scene.state, op, true);
    }
    if (state.trace?.active) {
        state.trace.record('composition', {
            tick: state.tick,
            ...(state.trace.pixelHashes ? { pixels: surface.fingerprint?.() ?? null } : {}),
        });
    }
};

export const pruneEnvironmentBackground = (state: CompositionStateLike, sceneIdx: number): void => {
    const stored = state.ttmEnvironments?.get?.(sceneIdx)?.assets?.saveBkg?.[0];
    if (!stored) return;
    if (stored.canDraw) state.surface?.markDrawn?.(stored.surface?.bounds);
    stored.canDraw = false;
    stored.surface?.clear?.();
};
