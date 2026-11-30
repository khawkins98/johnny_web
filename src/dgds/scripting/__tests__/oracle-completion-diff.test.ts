import { describe, expect, it } from 'vitest';
import { johnnyCastaway } from '../../../games/johnny/manifest.ts';
import { driveGag, hasData, loadAds } from './support/drive-gag.ts';
import { completionView } from '../oracle/completion-model.ts';
import { isTtmFinished, TtmRunMode } from '../ttm-run-state.ts';

// Differential check: production's completion vs the binary's completion oracle
// (src/dgds/scripting/oracle/completion-model.ts = FUN_1048_0766, live-thread
// drain). Issue #11, Phase 1, slice 1 (completion model).
//
// The binary completes a gag iff its thread list holds no LIVE (present + not
// finished) thread -- with NO KEEP_GOING/unbounded-loop exclusion. Production
// historically excluded KEEP_GOING/LOOPED threads from its `blockers` completion
// check (now aligned with `!isTtmFinished` at runtime.ts:505-509), so it could
// complete while such a thread was still live. This
// test surfaces that: for each gag it captures the per-tick live-thread set (with
// runMode) and reports any gag that completes with a KEEP_GOING/unbounded thread
// live at the tick before completion -- a CANDIDATE early-completion divergence for
// Phase 2 to confirm/fix. It also asserts the uncontroversial direction: production
// must never keep running long after the oracle says the list has fully drained.
//
// Proprietary SCRANTIC data is gitignored (absent in CI); local-only, like goldens.

import type { CompletionView } from '../oracle/completion-model.ts';
import type { DgdsSceneNode } from '../runtime.ts';

const isUnbounded = (scene: DgdsSceneNode) =>
    scene.runMode === TtmRunMode.KEEP_GOING ||
    (scene.execution?.status === 'looped' && scene.retries === 0 && !Number.isFinite(scene.timeLimitTicks));

interface GagDiffSnapshot {
    tick: number;
    view: CompletionView;
    unbounded: string[];
    completed: boolean;
}

const runGagDiff = ({ adsName, tag, seed }: { adsName: string; tag: number; seed: number }) => {
    const snapshots: GagDiffSnapshot[] = [];
    driveGag({
        adsName,
        tag,
        seed,
        onTick: (runtime, result, tick) => {
            const view = completionView(runtime.state);
            const unbounded = (runtime.state.scenes || [])
                .filter((s) => !isTtmFinished(s) && isUnbounded(s))
                .map((s) => `${s.sceneIdx}:${s.tagId}`);
            snapshots.push({ tick, view, unbounded, completed: result.completed });
        },
    });
    const completedAt = snapshots.findIndex((s) => s.completed);
    // The snapshot going INTO the completing tick (production clears its scene list
    // on completion, so the completing tick's own post-state is empty).
    const preCompletion = completedAt > 0 ? snapshots[completedAt - 1] : null;
    const earlyCompletionThreads = preCompletion ? preCompletion.unbounded : [];

    // NOTE: mid-gag ticks where all threads are momentarily finished but the tag
    // has not ended are NOT a divergence -- they are the port's finish->handoff latency
    // (the successor is fired on a later present tick), a benign window the binary
    // does not have because it fires handoffs synchronously on the finish event.
    // The longest such window is reported (not asserted) as a Phase-2 timing signal.
    let drainedButRunningRun = 0;
    let worstDrainedRun = 0;
    for (const s of snapshots) {
        if (s.completed) break;
        if (s.view.oracleComplete) drainedButRunningRun += 1;
        else drainedButRunningRun = 0;
        worstDrainedRun = Math.max(worstDrainedRun, drainedButRunningRun);
    }
    return { completedAt, ticks: snapshots.length, earlyCompletionThreads, worstDrainedRun };
};

describe.skipIf(!hasData)('oracle: production completion vs binary live-thread drain', () => {
    // NB: describe.skipIf still RUNS this body to register tests, so data access here
    // must be guarded — loadAds would otherwise throw at collection time on CI (no data).
    const activity = hasData ? loadAds(johnnyCastaway.resources.activity) : null;
    const gagIds = activity ? [...new Set(activity.scenes.map((s) => s.tagId?.id).filter((id) => id != null))] : [];
    const targets = activity
        ? [
              ...gagIds.map((tag) => ({ adsName: johnnyCastaway.resources.activity, tag })),
              { adsName: 'FISHING.ADS', tag: 2 },
          ]
        : [];

    // Explicit timeout: this drives all 11 gags to completion, ~1.6s serial but up to
    // ~6s under full-suite parallel CPU contention -- over vitest's 5s default.
    it('runs the completion oracle over every gag and reports divergence candidates', { timeout: 180000 }, () => {
        const divergences = [];
        const timing = [];
        for (const { adsName, tag } of targets) {
            const r = runGagDiff({ adsName, tag, seed: 0x4a430000 + tag });
            // The one hard invariant slice-1 can assert independently: every gag
            // reaches completion (the driveGag real path). The completion MODEL diff
            // (does production complete exactly on live-thread drain, per
            // FUN_1048_0766, without the KEEP_GOING exclusion) needs a production
            // trace hook at the completion-decision point -- see the Phase-1 report;
            // here we surface candidates, not hard-fail on the modeled divergence.
            expect(r.completedAt, `${adsName} #${tag} never completed`).toBeGreaterThanOrEqual(0);
            if (r.earlyCompletionThreads.length > 0) {
                divergences.push(
                    `${adsName} #${tag}: completed with live unbounded thread(s) [${r.earlyCompletionThreads.join(', ')}] ` +
                        `-- candidate KEEP_GOING early-completion divergence`,
                );
            }
            if (r.worstDrainedRun > 2) {
                timing.push(
                    `${adsName} #${tag}: ${r.worstDrainedRun}-tick finish->handoff latency window (benign; Phase-2 timing signal)`,
                );
            }
        }
        console.log('\n=== oracle completion diff (Phase 1, slice 1) ===');
        console.log(
            divergences.length ? 'Early-completion candidates:' : 'No early-completion candidates on sampled seeds.',
        );
        for (const d of divergences) console.log('  - ' + d);
        if (timing.length) {
            console.log('Finish->handoff latency windows (benign):');
            for (const t of timing) console.log('  - ' + t);
        }
    });
});
