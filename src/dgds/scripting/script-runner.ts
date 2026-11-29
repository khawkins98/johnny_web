/**
 * script-runner.ts — runScript(), the TTM frame interpreter.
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

/**
 * Initialize host assets from a separate TTM frame-zero prologue.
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
    if (script === undefined || state.reentry === -1) {
        return executionOutcome(ExecutionStatus.COMPLETED, state, { reason: 'no-script' });
    }
    if (state.endOfSequence) {
        state.endOfSequence = false;
        state.frameReady = false;
        state.continue = true;
        return completeScript(state, 'purge');
    }
    if (state.gotoRestart) {
        state.gotoRestart = false;
        state.reentry = 0;
        state.continue = true;
    }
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
        state.reentryNow = i;
        handler(state, ...(c.params ?? []));
        if (state.jumpTo !== undefined) {
            i = state.jumpTo - 1;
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
    if (!frameBoundary) state.endOfSequence = false;
    return executionOutcome(
        ExecutionStatus.YIELDED,
        state,
        frameBoundary
            ? { reason: 'frame-boundary', frameBoundary }
            : { reason: state.continue ? 'advanced' : 'blocked' },
    );
};
