/**
 * script-runner.ts — runScript(), the TTM frame interpreter.
 *
 * Related modules split by responsibility:
 *   - ./scripting-log.ts      — sceneLog/sceneLabel/debugLog/verboseLog
 *   - ./ttm-opcodes.ts        — TTM opcode callbacks (all plain (state, ...params) functions)
 *   - ./script-dispatch.ts    — TTMDispatch table
 *   - ./ads-walker.ts         — the ADS interpreter (not callback-dispatched)
 *   - ./ads-scene-changes.ts  — the ADS node table over the child-scene list
 */
import { ExecutionStatus, executionOutcome } from './execution-outcome.ts';
import type { ExecutionOutcome } from './execution-outcome.ts';
import { sceneLog, sceneLabel } from './scripting-log.ts';
import { TTMDispatch } from './script-dispatch.ts';
import type { TtmOpcodeState } from './ttm-opcodes.ts';
import type { TtmCommand } from '../resources/ttm.ts';

interface ScriptCommandLike {
    opcode: number;
    params?: Array<number | string>;
    line?: string | null;
}

const TTM_OPCODE_HANDLERS = new Map(TTMDispatch.map((entry) => [entry.opcode, entry.callback]));

// ---------------------------------------------------------------------------
// Script runner
// ---------------------------------------------------------------------------

/**
 * Initialize host assets from a separate TTM frame-zero prologue. Original
 * thread nodes start at SET_SCENE and never interpret that frame, but these
 * screen/palette ops establish the background used by our presenter. UPDATE
 * must not produce a frame boundary (see addSceneNode).
 */
export const runSetupOps = (state: TtmOpcodeState, ops: readonly (TtmCommand | ScriptCommandLike)[]): void => {
    for (const c of ops) {
        if (c.opcode === 0x0ff0) continue;
        TTM_OPCODE_HANDLERS.get(c.opcode)?.(state, ...(c.params ?? []));
    }
};

const completeScript = (state: TtmOpcodeState, reason: string): ExecutionOutcome => {
    state.lastCommand = true;
    state.reentry = 0;
    state.runs = (state.runs ?? 0) + 1;
    state.played = true;
    if (state.type === 'TTM') {
        if (state.sceneIdx !== undefined && state.tagId !== undefined) {
            sceneLog(state, 'TTM_DONE', sceneLabel(state.scenesRes, state.sceneIdx, state.tagId));
        }
    }
    return executionOutcome(ExecutionStatus.COMPLETED, state, { reason });
};

export const runScript = (
    state: TtmOpcodeState,
    script: readonly (TtmCommand | ScriptCommandLike)[] | undefined,
): ExecutionOutcome => {
    // NOTE: state.reentry acts as a "program counter" — index into script[] where execution
    // resumes next frame. Each TTM child scene has its own state object with its own reentry.
    if (script === undefined || state.reentry === -1) {
        return executionOutcome(ExecutionStatus.COMPLETED, state, { reason: 'no-script' });
    }
    // A PURGE frame (see ttm-opcodes PURGE) whose hold has elapsed ends the
    // sequence here. Any ops after that frame (e.g. MJBATH 24 "preen timer"'s
    // frames after its first PURGE) are dead code in the original.
    if (state.endOfSequence) {
        state.endOfSequence = false;
        // The held frame's UPDATE is never resumed, so clear its pause here, as
        // resuming it would have, so a retried or re-added pass runs again.
        state.frameReady = false;
        state.continue = true;
        return completeScript(state, 'purge');
    }
    // GOTO sets gotoRestart=true to request a restart from index 0 on the NEXT call.
    // This cannot be done inside the GOTO callback itself because the for-loop below
    // overwrites state.reentry with the current index immediately after the callback returns.
    // Also restore continue=true so the fresh run isn't blocked by the paused state GOTO left.
    if (state.gotoRestart) {
        state.gotoRestart = false;
        state.reentry = 0;
        state.continue = true;
    }
    // DRAW_GETPUT can follow draws in the same interpreter pass (MJFISH 34).
    // Only draws carried over from the previous pass may be discarded there.
    state.previousDrawCount = state.frameOps?.length ?? 0;
    const startIdx = state.reentry ?? 0;
    for (let i = startIdx; i < script.length; i++) {
        const c = script[i];
        if (!c) continue;
        const handler = TTM_OPCODE_HANDLERS.get(c.opcode);
        if (!handler) {
            continue;
        }
        if (i === script.length - 1) {
            state.lastCommand = true;
        }
        state.reentryNow = i; // expose current index to callbacks
        handler(state, ...(c.params ?? []));
        if (state.jumpTo !== undefined) {
            // Callback requested a forward jump.
            i = state.jumpTo - 1; // -1 because the loop will i++ before next iteration
            state.reentry = i;
            state.jumpTo = undefined;
        } else {
            state.reentry = i;
        }
        if (!state.continue) {
            break;
        }
    }
    if (state.reentry === script.length - 1 && !state.gotoRestart && state.continue) {
        state.endOfSequence = false;
        return completeScript(state, 'end-of-script');
    }
    if (state.gotoRestart) {
        state.endOfSequence = false;
        state.runs = (state.runs ?? 0) + 1;
        return executionOutcome(ExecutionStatus.LOOPED, state, { reason: 'goto' });
    }
    const frameBoundary = state.frameBoundary;
    state.frameBoundary = null;
    // The end-of-sequence mark only matters at a frame boundary: that frame is held for
    // its delay and then ends the sequence.
    if (!frameBoundary) state.endOfSequence = false;
    return executionOutcome(
        ExecutionStatus.YIELDED,
        state,
        frameBoundary
            ? { reason: 'frame-boundary', frameBoundary }
            : { reason: state.continue ? 'advanced' : 'blocked' },
    );
};
