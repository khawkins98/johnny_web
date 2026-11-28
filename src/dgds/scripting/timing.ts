/**
 * Browser-to-DGDS timing adapter.
 */
export const DGDS_TICK_MS = 20;
export const WM_TIMER_MS = 55;
export const MAX_CATCH_UP_TICKS = 1;

export interface FixedStepClockOptions {
    tickMs?: number;
    maxCatchUpTicks?: number;
}

export interface FixedStepClock {
    consume: (timestamp: number) => number;
    reset: () => void;
}

export const createFixedStepClock = ({
    tickMs = DGDS_TICK_MS,
    maxCatchUpTicks = MAX_CATCH_UP_TICKS,
}: FixedStepClockOptions = {}): FixedStepClock => {
    let previousTimestamp: number | undefined;
    let accumulator = 0;

    return {
        consume(timestamp: number): number {
            if (!Number.isFinite(timestamp)) return 0;

            if (previousTimestamp === undefined) {
                previousTimestamp = timestamp;
                return 1;
            }

            const elapsed = Math.max(0, timestamp - previousTimestamp);
            previousTimestamp = timestamp;
            accumulator += elapsed;

            const ticks = Math.min(Math.floor((accumulator + Number.EPSILON) / tickMs), maxCatchUpTicks);
            accumulator -= ticks * tickMs;

            if (ticks === maxCatchUpTicks && accumulator >= tickMs) {
                accumulator %= tickMs;
            }

            return ticks;
        },

        reset(): void {
            previousTimestamp = undefined;
            accumulator = 0;
        },
    };
};
