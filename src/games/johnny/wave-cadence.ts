/**
 * Johnny Castaway's shoreline wave cadence (FUN_1010_0e74).
 *
 * Three counters (A, B, C) cycle 0..2 one at a time, and the wave regions
 * read them as A, B, C, A (the fourth low-tide region shares A). Each step
 * waits one four-tick countdown. A batch starts on the frames baked into the
 * screen, which is one step on from 2, 2, 2.
 */
import type { DgdsAnimatedLayerCadence } from '../../dgds/scripting/runtime.ts';

const WAVE_REGION_COUNTERS = Object.freeze([0, 1, 2, 0] as const);

const advanceWaveCounters = ([a = 0, b = 0, c = 0]: readonly number[]): [number, number, number] => {
    if (a === c) a++;
    else if (b === a) c++;
    else b++;
    return [a > 2 ? 0 : a, b > 2 ? 0 : b, c > 2 ? 0 : c];
};

const BAKED_WAVE_COUNTERS = Object.freeze(advanceWaveCounters([2, 2, 2]));
const WAVE_COUNTDOWN_TICKS = 4;

export const johnnyWaveCadence = Object.freeze<DgdsAnimatedLayerCadence>({
    stepTicks: WAVE_COUNTDOWN_TICKS,
    reset: () => BAKED_WAVE_COUNTERS,
    step: (counters) => advanceWaveCounters(counters),
    layerCounter: (counters, index) => counters[WAVE_REGION_COUNTERS[index] ?? 0] ?? 0,
});
