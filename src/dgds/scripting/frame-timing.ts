/**
 * Faithful DGDS frame-timing values.
 */
const DGDS_FRAME_BOUNDARY = 'dgds-frame-boundary';

export interface FrameBoundary {
    readonly type: typeof DGDS_FRAME_BOUNDARY;
    readonly delayTicks: number;
}

export const createFrameBoundary = (delayTicks: number): FrameBoundary =>
    Object.freeze({
        type: DGDS_FRAME_BOUNDARY,
        delayTicks: Math.max(0, Math.trunc(delayTicks || 0)),
    });

export const isFrameBoundary = (value: unknown): value is FrameBoundary =>
    typeof value === 'object' && value !== null && (value as { type?: unknown }).type === DGDS_FRAME_BOUNDARY;
