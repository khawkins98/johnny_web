/**
 * ttm-opcodes.ts — TTM opcode callbacks.
 *
 * All opcode callbacks are plain functions of the form (state, ...params).
 * They are kept as plain functions (not class methods) so tests can call them directly.
 *
 * Split out of script-runner.ts; see script-dispatch.ts for the TTMDispatch
 * table that wires these into opcode numbers.
 */
import { PALETTE } from '../palette.ts';
import type { PaletteColor } from '../palette.ts';
import { sceneLabel, verboseLog } from './scripting-log.ts';
import { beginSceneFrame } from './scene-frame.ts';
import { createFrameBoundary } from './frame-timing.ts';
import type { FrameBoundary } from './frame-timing.ts';
import { emitPlaySample } from './audio-operation.ts';
import type { AudioOperation } from './audio-operation.ts';
import { emitFrameOperation, FrameOperationType } from './frame-operation.ts';
import type { FrameOperation, FrameOperationStateLike } from './frame-operation.ts';
import { loadScreen } from './background-resources.ts';
import type { BackgroundProfile } from './background-resources.ts';
import { pruneEnvironmentBackground } from './composition.ts';
import type { CompositionEnvironmentLike } from './composition.ts';
import { traceEvent } from './trace-event.ts';
import type { TraceSink } from './trace-event.ts';
import { getTtmThreadScript } from './ttm-thread-script.ts';
import type { LoadedBmpResource } from '../resources/bmp.ts';
import type { LoadedScrResource } from '../resources/scr.ts';
import type { LoadedTtmResource, TtmCommand } from '../resources/ttm.ts';
import type { ResourceProvider } from '../resource-provider.ts';
import type { Rect } from './surface.ts';

export interface TtmOpcodeState extends FrameOperationStateLike {
    type?: string | null;
    slot?: number;
    saveIndex?: number;
    res?: (LoadedBmpResource | undefined)[];
    reentry?: number;
    reentryNow?: number;
    delay?: number;
    continue?: boolean;
    lastCommand?: boolean;
    runs?: number;
    played?: boolean;
    endOfSequence?: boolean;
    frameReady?: boolean;
    frameBoundary?: FrameBoundary | null;
    gotoRestart?: boolean;
    jumpTo?: number;
    tagId?: number;
    sceneIdx?: number;
    script?: TtmCommand[];
    scenesRes?: (LoadedTtmResource | undefined)[];
    foregroundColor?: PaletteColor;
    backgroundColor?: PaletteColor;
    clip?: Rect;
    layerRevision?: number;
    random?: () => number;
    storyRandom?: { modulo: (divisor: number, site?: string) => number } | null;
    resourceProvider?: ResourceProvider;
    game?: {
        resources?: { aliases?: Readonly<Record<string, string>> };
        background?: BackgroundProfile;
    } | null;
    bkgScreen?: LoadedScrResource | LoadedBmpResource | null;
    bkgOcean?: LoadedScrResource[];
    backgroundId?: number;
    isNightMode?: boolean;
    dayOceanIndex?: number;
    root?: TtmOpcodeState;
    ttmEnvironments?: Map<number, CompositionEnvironmentLike>;
    audioOperations?: AudioOperation[];
    frameOperations?: FrameOperation[];
    frameOps?: FrameOperation[];
    previousDrawCount?: number;
    trace?: TraceSink | null;
    getTraceTick?: () => number;
    tick?: number;
}

// ---------------------------------------------------------------------------
// TTM opcode callbacks
// ---------------------------------------------------------------------------

export const FREE_SHAPE = (state: TtmOpcodeState): void => {
    if (state.res && state.slot !== undefined) {
        state.res[state.slot] = undefined;
    }
};

// PURGE (0x0110) marks the end of the sequence. The original binary does not
// stop at the next op: it finishes the current frame, and once that frame's hold
// has elapsed the thread ends. It does not run any ops that come after the PURGE
// frame. In FUN_1048_1acb, an end-flagged run-once thread goes to runstate 4 when
// FUN_1048_196e reports the delay elapsed. With a zero delay that happens in the
// same tick. runScript acts on the flag on the next resume (see there), and the
// runtime acts on it at once for a zero-delay frame.
export const PURGE = (state: TtmOpcodeState): void => {
    state.endOfSequence = true;
};

export const UPDATE = (state: TtmOpcodeState): void => {
    if (state.frameReady) {
        state.frameReady = false;
        state.continue = true;
        return;
    }

    // UPDATE is a faithful DGDS frame boundary. The host scheduler decides how
    // the authored delay maps to browser time and later resumes this opcode.
    state.frameBoundary = createFrameBoundary(state.delay ?? 0);
    state.continue = false;
};

export const SET_DELAY = (state: TtmOpcodeState, delay: number): void => {
    state.delay = Math.max(0, delay);
};

export const SLOT_IMAGE = (state: TtmOpcodeState, slot: number): void => {
    state.slot = slot;
};

export const SET_BACKGROUND = (state: TtmOpcodeState, index: number): void => {
    state.saveIndex = index;
};

export const GOTO = (state: TtmOpcodeState, tagId: number): void => {
    if (tagId !== state.tagId) {
        if (state.scenesRes && state.sceneIdx !== undefined) {
            const ttm = state.scenesRes[state.sceneIdx];
            const newScene = ttm?.scenes.find((s) => s.tagId === tagId);
            if (newScene && ttm) {
                state.script = getTtmThreadScript(ttm, tagId);
                state.tagId = tagId;
                state.reentry = 0;
            }
        }
    }
    state.gotoRestart = true;
    state.continue = false; // pause execution until next frame (like UPDATE)
};

export const SET_COLORS = (state: TtmOpcodeState, fc: number, bc: number): void => {
    if (fc < 16) {
        state.foregroundColor = PALETTE[fc];
    }
    if (bc < 16) {
        state.backgroundColor = PALETTE[bc];
    }
};

export const SET_FRAME1 = (_state: TtmOpcodeState): void => {};

export const SET_TIMER = (state: TtmOpcodeState, minimum: number, maximum: number): void => {
    const low = Math.min(minimum, maximum);
    const high = Math.max(minimum, maximum);
    const range = high - low;
    if (range <= 0) {
        state.delay = low;
        return;
    }
    if (state.storyRandom) {
        // Active handler 1058:0e08 draws once and stages min + raw%(max-min), with
        // the upper bound excluded. The binary's 46da measurement-pass gate skips
        // the handler entirely; this interpreter invokes callbacks only on its active
        // execution path, which is the equivalent modeled boundary.
        state.delay = low + state.storyRandom.modulo(range, 'ttm-random-delay');
        return;
    }
    if (typeof state.random !== 'function') {
        throw new TypeError('TTM runtime requires an injected random source');
    }
    state.delay = low + Math.floor(state.random() * range);
};

export const SET_CLIP_REGION = (state: TtmOpcodeState, x1: number, y1: number, x2: number, y2: number): void => {
    state.clip = {
        x: x1,
        y: y1,
        width: x2 - x1 + 1,
        height: y2 - y1 + 1,
    };
};

export const STORE_AREA = (state: TtmOpcodeState, x: number, y: number, width: number, height: number): void => {
    const rect = { x, y, width, height };
    emitFrameOperation(state, {
        type: FrameOperationType.STORE_AREA,
        slot: 0,
        rect,
    });
    traceEvent(state, 'store-area', { slot: 0, rect });
};

export const SAVE_IMAGE_REGION = (state: TtmOpcodeState, x: number, y: number, width: number, height: number): void => {
    const rect = { x, y, width, height };
    const slot = state.saveIndex ?? 0;
    emitFrameOperation(state, {
        type: FrameOperationType.SAVE_IMAGE_REGION,
        slot,
        rect,
    });
    traceEvent(state, 'getput-save', {
        slot,
        rect,
    });
};

// GET (0xa054): save a rect of the world raster into the environment's slot 0.
// Only GJGULIVR.TTM uses it (BUILDING:4/6), to save the ship-less sea before the
// anchored ship is baked onto the plate.
export const GET_REGION = (state: TtmOpcodeState, x: number, y: number, width: number, height: number): void => {
    const rect = { x, y, width, height };
    emitFrameOperation(state, { type: FrameOperationType.GET_REGION, slot: 0, rect });
    traceEvent(state, 'get-region', { slot: 0, rect });
};

// PUT (0xa064): write slot 0's saved pixels back into the world raster at the
// saved rect. GJGULIVR PUTs the sea back, then re-bakes it, so the ship sails off.
export const PUT_REGION = (state: TtmOpcodeState, x: number, y: number, width: number, height: number): void => {
    state.layerRevision = (state.layerRevision || 0) + 1;
    emitFrameOperation(state, { type: FrameOperationType.PUT_REGION, slot: 0, rect: { x, y, width, height } });
};

// Primitive draws bump the frame serial too, so a frame whose only change is a
// primitive (no sprite / BEGIN_SCENE_FRAME) still triggers a recomposite under the
// immediate-mode content signature. (No shipped scene has a primitive-only frame,
// but this keeps the invariant free of that assumption.)
export const DRAW_LINE = (state: TtmOpcodeState, x1: number, y1: number, x2: number, y2: number): void => {
    state.layerRevision = (state.layerRevision || 0) + 1;
    emitFrameOperation(state, {
        type: FrameOperationType.DRAW_LINE,
        x1,
        y1,
        x2,
        y2,
        color: 'white',
    });
};

export const DRAW_RECT = (state: TtmOpcodeState, x: number, y: number, width: number, height: number): void => {
    state.layerRevision = (state.layerRevision || 0) + 1;
    emitFrameOperation(state, {
        type: FrameOperationType.FILL_RECT,
        x,
        y,
        width,
        height,
        color: state.foregroundColor,
    });
};

export const DRAW_BUBBLE = (state: TtmOpcodeState, x: number, y: number, width: number, height: number): void => {
    state.layerRevision = (state.layerRevision || 0) + 1;
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = width / 2;
    emitFrameOperation(state, {
        type: FrameOperationType.FILL_CIRCLE,
        x: x + centerX,
        y: y + centerY,
        radius,
        color: 'white',
    });
};

const drawSprite = (
    state: TtmOpcodeState,
    offsetX: number,
    offsetY: number,
    index: number,
    slot: number,
    flipX: boolean,
): void => {
    const resEntry = state.res?.[slot];
    if (resEntry === undefined) return;
    const image = resEntry.images?.[index];
    if (image === undefined) return;
    const opName = flipX ? 'DRAW_SPRITE_FLIP' : 'DRAW_SPRITE';
    verboseLog(
        `${opName} ${sceneLabel(state.scenesRes, state.sceneIdx ?? 0, state.tagId ?? 0)} frame=${index} slot=${slot} at (${offsetX},${offsetY})`,
    );
    emitFrameOperation(state, {
        type: FrameOperationType.DRAW_SPRITE,
        frame: index,
        slot,
        x: offsetX,
        y: offsetY,
        clip: state.clip ? { ...state.clip } : undefined,
        flipX,
    });
    state.layerRevision = (state.layerRevision || 0) + 1;
    traceEvent(state, 'draw-sprite', {
        frame: index,
        slot,
        x: offsetX,
        y: offsetY,
        width: image.width,
        height: image.height,
        flipX,
        revision: state.layerRevision,
    });
};

export const DRAW_SPRITE = (
    state: TtmOpcodeState,
    offsetX: number,
    offsetY: number,
    index: number,
    slot: number,
): void => drawSprite(state, offsetX, offsetY, index, slot, false);

export const DRAW_SPRITE_FLIP = (
    state: TtmOpcodeState,
    offsetX: number,
    offsetY: number,
    index: number,
    slot: number,
): void => drawSprite(state, offsetX, offsetY, index, slot, true);

export const DRAW_GETPUT = (state: TtmOpcodeState, index: number): void => {
    beginSceneFrame(state, index);
};

export const PLAY_SAMPLE = (state: TtmOpcodeState, index: number): void => {
    emitPlaySample(state, index);
    traceEvent(state, 'audio-sample', {
        action: 'requested',
        sample: index,
    });
};

export const LOAD_SCREEN = (state: TtmOpcodeState, name: string): void => {
    if (!state.resourceProvider || !state.random) return;
    loadScreen(state as Parameters<typeof loadScreen>[0], name);
    // A TTM scene runs on its own cloned state, but the frame presenter draws the
    // background from the runtime ROOT (falling back to it whenever no active scene
    // still carries a bkgScreen of its own). A full-screen LOAD_SCREEN performed in
    // ONE child scene -- e.g. SUZY's SUZBEACH.SCR, which is only loaded in the
    // "tanning oil" scene -- must therefore be mirrored onto the root, so the loaded
    // screen stays visible for the sibling scenes that follow it. Without this the
    // background reverts to black/stale the moment that one scene ends (the city
    // beach vanishes for the rest of the Suzy sequence).
    const root = state.root && state.root !== state ? state.root : state;
    if (root !== state) {
        root.bkgScreen = state.bkgScreen;
        root.backgroundId = state.backgroundId;
        if (state.backgroundId) {
            if (state.dayOceanIndex !== undefined) {
                root.dayOceanIndex = state.dayOceanIndex;
            }
            if (state.bkgOcean && state.bkgOcean.length > 0) {
                root.bkgOcean = [...state.bkgOcean];
            }
            const rootRecord = root as unknown as Record<string, unknown>;
            const stateRecord = state as unknown as Record<string, unknown>;
            for (const asset of state.game?.background?.assets ?? []) {
                if (stateRecord[asset.stateKey] !== undefined) {
                    rootRecord[asset.stateKey] = stateRecord[asset.stateKey];
                }
            }
        } else {
            root.bkgOcean = [];
        }
    }
    // On the original engine LOAD_SCREEN repaints the whole framebuffer, wiping any
    // save-under plate a PREVIOUS scene left standing. The retained-surface
    // compositor instead keeps those plates alive in ttmEnvironments and would
    // redraw them opaque over the freshly loaded screen (the lingering MEANWHILE
    // clock plate drawn over Suzy's beach). Prune them so the new full-screen
    // background comes up clean.
    for (const sceneIdx of root.ttmEnvironments?.keys?.() || []) {
        pruneEnvironmentBackground(root, sceneIdx);
    }
};

export const LOAD_IMAGE = (state: TtmOpcodeState, name: string): void => {
    const resolvedName = state.game?.resources?.aliases?.[name] ?? name;
    const resource = state.resourceProvider?.resolve(resolvedName);
    if (resource !== undefined && state.res && state.slot !== undefined) {
        state.res[state.slot] = resource as LoadedBmpResource;
    }
};
