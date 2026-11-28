import type { FrameBoundary } from './frame-timing.ts';

export const ExecutionStatus = Object.freeze({
    YIELDED: 'yielded',
    LOOPED: 'looped',
    COMPLETED: 'completed',
} as const);

export type ExecutionStatusValue = (typeof ExecutionStatus)[keyof typeof ExecutionStatus];

export interface ExecutionOutcomeDetails {
    reason?: string;
    frameBoundary?: FrameBoundary;
    [key: string]: unknown;
}

export interface ExecutionOutcome {
    readonly status: ExecutionStatusValue;
    readonly sceneIdx: number | null;
    readonly tagId: number | null;
    readonly programCounter: number | null;
    readonly reason?: string;
    readonly frameBoundary?: FrameBoundary;
    readonly [key: string]: unknown;
}

export interface ExecutionOutcomeStateLike {
    sceneIdx?: number | null;
    tagId?: number | null;
    reentry?: number | null;
}

export const executionOutcome = (
    status: ExecutionStatusValue,
    state: ExecutionOutcomeStateLike | null | undefined,
    details: ExecutionOutcomeDetails = {},
): ExecutionOutcome =>
    Object.freeze({
        status,
        sceneIdx: state?.sceneIdx ?? null,
        tagId: state?.tagId ?? null,
        programCounter: state?.reentry ?? null,
        ...details,
    });

export const pendingExecution = (
    state: ExecutionOutcomeStateLike | null | undefined,
    reason = 'not-started',
): ExecutionOutcome => executionOutcome(ExecutionStatus.YIELDED, state, { reason });
