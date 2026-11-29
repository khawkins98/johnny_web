/**
 * scripting-log.ts — shared scene-lifecycle logging helpers for the TTM/ADS
 * opcode layers.
 *
 * Debug logging — emitters live in the canonical `log.ts`; the host decides
 * whether anything prints by pushing flags in via `setLogging()`. Re-exported
 * here so existing opcode-layer importers keep a stable path.
 *
 * Split out of `script-runner.ts` so the TTM/ADS opcode modules and the
 * dispatch-table module can all depend on these leaf helpers without
 * importing back through `script-runner.ts` (which would create a cycle).
 */
import { traceEvent } from './trace-event.ts';
import type { TraceSink } from './trace-event.ts';
import { debugLog, emitSceneLog, getTimestamp, isConsoleLogging, verboseLog } from './log.ts';
import type { LoadedAdsResource } from '../resources/ads.ts';
import type { LoadedTtmResource } from '../resources/ttm.ts';

export { debugLog, verboseLog };

interface SceneLogStateLike {
    gagId?: number | { id?: number } | string | null;
    data?: Pick<LoadedAdsResource, 'scenes'> | null;
    currentScene?: number;
    runs?: number;
    trace?: TraceSink | null;
    getTraceTick?: () => number;
    tick?: number | null;
    sceneIdx?: number | null;
    tagId?: number | null;
}

export const sceneLog = (state: SceneLogStateLike, action: string, target = ''): void => {
    let gagId: number | string = typeof state.gagId === 'object' ? (state.gagId?.id ?? '?') : (state.gagId ?? '?');
    const currentScene = state.currentScene;
    if (currentScene !== undefined && state.data?.scenes?.[currentScene]) {
        const tId = state.data.scenes[currentScene].tagId;
        gagId = typeof tId === 'object' ? (tId?.id ?? '?') : (tId ?? '?');
    }

    traceEvent(state, 'scene-lifecycle', {
        action,
        target,
        gagId,
        runs: state.runs || 0,
    });
    if (!isConsoleLogging()) return;

    let runStr = '';
    if (state.runs !== undefined && state.runs > 0) runStr = `R:${state.runs}`;
    const cycles = [runStr].filter(Boolean).join(' ');

    const gagStr = `[Gag ${String(gagId).padEnd(2, ' ')}]`.padEnd(9, ' ');
    const actStr = action.padEnd(12, ' ');
    const tgtStr = target.padEnd(25, ' ');
    const cycStr = cycles ? `(${cycles})` : '';

    const timestamp = getTimestamp();
    const line = `[${timestamp}] ${gagStr} | ${actStr} | ${tgtStr} | ${cycStr}`;
    emitSceneLog(line, timestamp);
};

/**
 * Build a human-readable label for a TTM child scene, including the tag
 * description if available: e.g. "4:113(flip pages)" or "4:113".
 */
export const sceneLabel = (
    scenesRes: readonly (Pick<LoadedTtmResource, 'tags'> | undefined)[] | undefined,
    sceneIdx: number,
    tagId: number,
): string => {
    const desc = scenesRes?.[sceneIdx]?.tags?.find((t) => t.id === tagId)?.description;
    return desc ? `${sceneIdx}:${tagId}(${desc})` : `${sceneIdx}:${tagId}`;
};
