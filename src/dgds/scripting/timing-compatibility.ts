import { isFrameBoundary } from './frame-timing.ts';
import type { FrameBoundary } from './frame-timing.ts';
import { DGDS_TICK_MS, WM_TIMER_MS } from './timing.ts';

const DEFAULT_TIMING_PROFILE = 'faithful-browser';
const ORIGINAL_GAME_TICK_MS = 16;

interface TimingPatch {
    readonly name: string;
    readonly map: (ticks: number, meta: { boundary: FrameBoundary; context: Record<string, unknown> }) => number;
}

interface TimingCompatibilityOptions {
    profile?: string;
    patches?: readonly TimingPatch[];
}

interface PresentCadenceStep {
    isPresent: boolean;
    accumulatorMs: number;
}

interface MappedFrameBoundary {
    readonly authoredDelayTicks: number;
    readonly holdTicks: number;
    readonly profile: string;
    readonly patches: readonly string[];
}

interface TimingCompatibility {
    readonly profile: string;
    readonly patchNames: readonly string[];
    mapTimeLimit: (authoredTicks: number) => number;
    advancePresentCadence: (
        accumulatorMs: number | undefined,
        frameDelta: number,
        periodMs?: number,
    ) => PresentCadenceStep;
    gameClockAtPresent: (presentIndex: number, periodMs?: number) => number;
    mapFrameBoundary: (boundary: FrameBoundary, context?: Record<string, unknown>) => MappedFrameBoundary;
}

const identityFrameCadence = (ticks: number): number => ticks;

export const createTimingCompatibility = ({
    profile = DEFAULT_TIMING_PROFILE,
    patches = [{ name: 'game-clock-frame-hold', map: identityFrameCadence }],
}: TimingCompatibilityOptions = {}): TimingCompatibility => ({
    profile,
    patchNames: patches.map((patch) => patch.name),

    mapTimeLimit(authoredTicks: number): number {
        return Math.max(1, Math.ceil((authoredTicks * ORIGINAL_GAME_TICK_MS) / DGDS_TICK_MS));
    },

    advancePresentCadence(
        accumulatorMs: number | undefined,
        frameDelta: number,
        periodMs = WM_TIMER_MS,
    ): PresentCadenceStep {
        const next = (accumulatorMs === undefined ? periodMs : accumulatorMs) + frameDelta;
        const isPresent = next >= periodMs;
        return { isPresent, accumulatorMs: isPresent ? next - periodMs : next };
    },

    gameClockAtPresent(presentIndex: number, periodMs = WM_TIMER_MS): number {
        return Math.floor((presentIndex * periodMs) / ORIGINAL_GAME_TICK_MS);
    },

    mapFrameBoundary(boundary: FrameBoundary, context: Record<string, unknown> = {}): MappedFrameBoundary {
        if (!isFrameBoundary(boundary)) {
            throw new TypeError('Expected a faithful DGDS frame boundary');
        }

        const holdTicks = patches.reduce(
            (ticks, patch) => patch.map(ticks, { boundary, context }),
            boundary.delayTicks,
        );

        return Object.freeze({
            authoredDelayTicks: boundary.delayTicks,
            holdTicks: Math.max(0, Math.round(holdTicks || 0)),
            profile,
            patches: patches.map((patch) => patch.name),
        });
    },
});
