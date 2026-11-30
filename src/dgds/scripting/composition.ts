import { sequencePaintIndex } from './ttm-sequence-order.ts';
import { isTtmFinished } from './ttm-run-state.ts';
import { presentSurfaceFrameOperation } from './surface-frame-presenter.ts';
import type { SavedBackgroundSlot, SurfacePresenterStateLike } from './surface-frame-presenter.ts';
import type { DgdsSurface, Rect } from './surface.ts';
import type { TraceSink } from './trace-event.ts';

interface CompositionSceneLike {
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

/**
 * Restore the world raster from the plate before the scripts run (the binary's
 * per-tick restore of eb2 from eb0 under every drawn region). A STORE_AREA or GET
 * later this tick then reads the plate plus this tick's draws so far, not last
 * tick's composite. Only the rects drawn since the last restore are put back
 * (outside them the raster already equals the plate). Recording surfaces (unit tests)
 * do not track drawn areas and are left alone.
 */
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
        // The first plate is copied (erasing whatever was drawn); any others are
        // layered over it in environment order, as composeTtmFrame draws them.
        surface.restoreRegionFrom?.(plates[0] ?? null, rect);
        for (const plate of plates.slice(1)) surface.drawSurface(plate, rect);
    }
    // The raster now equals the plate everywhere; the plate redraw is not a draw.
    surface.takeDrawnRects?.();
};

/**
 * Faithful DGDS frame composition — immediate mode, reconstructed from the original
 * engine's per-tick loop (draw all active actors -> present -> restore background under
 * every drawn region). Each tick the shared world raster is cleared to transparent
 * (the island background is a separate canvas), then every ACTIVE scene's current
 * frame is redrawn in z-order. A finished scene is not redrawn and therefore vanishes
 * — the original's aged display-list restore, which never leaves a stopped actor
 * frozen and never leaves a moving actor's trail.
 */
export const composeTtmFrame = (state: CompositionStateLike): void => {
    const surface = state.surface;
    if (!surface) return;
    surface.clear();
    // Stored-area background plates (STORE_AREA / COPY_ZONE_TO_BG) are the original's
    // eb0 plate: a scene bakes a region (e.g. a built sandcastle) that must persist
    // under the actors even after the storing scene finishes, until the ADS-tag
    // boundary prunes it (canDraw). Draw them first, beneath the actors.
    drawPlates(state, surface);
    // Everything outside the replayed frames below now equals the plate, so only
    // those frames need restoring before the next script pass.
    surface.takeDrawnRects?.();
    const ordered = [...(state.scenes || [])].sort(
        (left, right) => sequencePaintIndex(state, left) - sequencePaintIndex(state, right),
    );
    for (const scene of ordered) {
        // A finished scene is still drawn for the ONE tick it finishes on
        // (`agedOut === false`, stamped by the runtime) so its final frame stays
        // visible until its successor first paints -- the original's age-out is one
        // tick after the last draw, not the same tick. It is dropped once aged out
        // (`agedOut === true`); a finished scene that never went through the tick loop
        // (`agedOut === undefined`, e.g. a bare unit-test fixture) vanishes at once, so
        // a never-stopped scene can never freeze on the raster.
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

/**
 * Prune an environment's stored background: clear its canDraw flag and wipe the
 * plate, so earlier bakes cannot reappear under the next STORE_AREA (bakes
 * accumulate on the plate until it is pruned).
 */
export const pruneEnvironmentBackground = (state: CompositionStateLike, sceneIdx: number): void => {
    const stored = state.ttmEnvironments?.get?.(sceneIdx)?.assets?.saveBkg?.[0];
    if (!stored) return;
    // The raster still shows the old plate: have the next restore put it back.
    if (stored.canDraw) state.surface?.markDrawn?.(stored.surface?.bounds);
    stored.canDraw = false;
    stored.surface?.clear?.();
};
