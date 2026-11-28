import { createFixedStepClock, DGDS_TICK_MS } from '../scripting/timing.ts';
import type { FixedStepClock } from '../scripting/timing.ts';

export interface BrowserSchedulerOptions {
    clock?: FixedStepClock;
    requestFrame?: (callback: (timestamp: number) => void) => number;
    cancelFrame?: (frameId: number) => void;
    isPaused?: () => boolean;
}

export interface BrowserScheduler {
    start: (onTicks: (ticks: number) => void) => () => void;
    stop: () => void;
    readonly running: boolean;
}

const fallbackRequestFrame = (callback: (timestamp: number) => void): number =>
    setTimeout(() => callback(globalThis.performance?.now?.() ?? Date.now()), DGDS_TICK_MS) as unknown as number;

const fallbackCancelFrame = (frameId: number): void => clearTimeout(frameId);

/**
 * Browser animation-frame adapter.
 */
export const createBrowserScheduler = ({
    clock = createFixedStepClock(),
    requestFrame = globalThis.requestAnimationFrame?.bind(globalThis) || fallbackRequestFrame,
    cancelFrame = globalThis.cancelAnimationFrame?.bind(globalThis) || fallbackCancelFrame,
    isPaused = () => false,
}: BrowserSchedulerOptions = {}): BrowserScheduler => {
    let frameId: number | null = null;
    let running = false;

    const stop = () => {
        if (!running) return;
        running = false;
        if (frameId !== null) cancelFrame(frameId);
        frameId = null;
    };

    const start = (onTicks: (ticks: number) => void) => {
        if (running) throw new Error('Browser scheduler is already running');
        running = true;

        const frame = (timestamp: number) => {
            if (!running) return;
            frameId = requestFrame(frame);
            const ticks = clock.consume(timestamp);
            if (!isPaused()) onTicks(ticks);
        };

        frameId = requestFrame(frame);
        return stop;
    };

    return {
        start,
        stop,
        get running() {
            return running;
        },
    };
};
