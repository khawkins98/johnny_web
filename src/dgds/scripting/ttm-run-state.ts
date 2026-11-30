/** Explicit ADS-visible state of one TTM sequence invocation. */
export const TtmRunState = Object.freeze({
    STARTING: 'starting',
    RUNNING: 'running',
    WAITING: 'waiting',
    FINISHED: 'finished',
} as const);

export type TtmRunStateValue = (typeof TtmRunState)[keyof typeof TtmRunState];

export const TtmRunMode = Object.freeze({
    ONCE: 'once',
    COUNTED: 'counted',
    TIME_LIMITED: 'time-limited',
    KEEP_GOING: 'keep-going',
} as const);

export type TtmRunModeValue = (typeof TtmRunMode)[keyof typeof TtmRunMode];

export interface TtmRunStateLike {
    runState?: TtmRunStateValue | string | null;
}

export const isTtmRunning = (scene: TtmRunStateLike | null | undefined): boolean =>
    scene != null &&
    (scene.runState === TtmRunState.STARTING ||
        scene.runState === TtmRunState.RUNNING ||
        scene.runState === TtmRunState.WAITING);

export const isTtmFinished = (scene: TtmRunStateLike | null | undefined): boolean =>
    scene?.runState === TtmRunState.FINISHED;
