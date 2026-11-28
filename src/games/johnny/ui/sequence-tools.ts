import type { DgdsTitleState, PreviewRouteStep } from '../../../dgds/scripting/runtime.ts';
import type { GagRef, VisitGagInput } from '../story-steps.ts';

export interface SequenceStatus {
    readonly storyDay?: number;
    readonly band?: string | null;
    readonly lowTide?: boolean;
    readonly night?: boolean;
    readonly preview?: boolean;
    readonly island?: boolean;
    readonly forceNight?: boolean;
    readonly forceHighTide?: boolean;
    readonly tidePhase?: number | null;
    readonly startTime?: number;
    readonly active?: GagRef | null;
    readonly current?: number;
    readonly total?: number;
}

export interface SequenceRunRequest {
    mode: 'live' | 'preview' | 'preview-child' | 'sequence';
    script?: string;
    tagId?: number;
    storyDay?: number;
    band?: string | null;
    slot?: number;
    childTag?: number;
    route?: readonly PreviewRouteStep[];
}

export interface SequenceTools {
    status?: () => SequenceStatus | null;
    subscribeStatus?: (listener: (status: SequenceStatus | null) => void) => (() => void) | void;
    startRun?: (request: SequenceRunRequest) => unknown;
    preview?: (
        script: string,
        tagId: number,
        options?: { storyDay?: number; band?: string | null },
    ) => { titleState?: DgdsTitleState | Record<string, unknown> | null } | null;
    keepVisit?: (visit?: { storyDay?: number; band?: string | null; preview?: boolean }) => void;
    getStoryDay?: () => number;
    setStoryDay?: (day: number) => number;
    getStartTime?: () => number | null;
    snapshot?: () => readonly VisitGagInput[];
}
