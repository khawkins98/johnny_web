/**
 * Generic sequence contract between Bottle and a title's story controller.
 *
 * Bottle only reads the story day, time-of-day band, and night flag. Titles
 * may carry any further state (tides, island placement, ...) as opaque fields.
 */
import type { ChildScenePreviewRoute } from '../dgds/hosts/preview-route-stepper.ts';
import type { PreviewRouteStep } from '../dgds/scripting/runtime.ts';

export interface SequenceActiveRef {
    readonly script: string;
    readonly tagId: number;
}

/**
 * Generic fields Bottle reads from a selection's title state. Titles attach
 * their own state alongside; Bottle passes it through without interpreting it.
 */
interface SequenceTitleState {
    readonly storyDay?: number;
    readonly band?: string | null;
    readonly night?: boolean;
}

export interface SequenceSelection {
    readonly script?: string;
    readonly tagId?: number | null;
    readonly preview?: boolean;
    readonly titleState?: SequenceTitleState | Readonly<Record<string, unknown>> | null;
    readonly previewRoute?: ChildScenePreviewRoute;
    readonly walk?: object | null;
    readonly pose?: object | null;
    readonly sequenceEnd?: boolean;
    readonly transition?: number | null;
}

export interface SequenceSnapshotItem extends SequenceSelection {
    readonly script: string;
    readonly tagId: number;
    readonly sequence?: { readonly index?: number };
}

export interface SequenceStatus {
    readonly storyDay: number;
    readonly band?: string | null;
    readonly night?: boolean;
    readonly preview?: boolean;
    readonly active?: SequenceActiveRef | null;
    readonly next?: SequenceActiveRef | null;
    readonly final?: SequenceActiveRef | null;
    readonly anchor?: SequenceActiveRef | null;
    readonly current?: number;
    readonly total?: number;
    readonly remaining?: number;
    readonly resume?: SequenceStatus | null;
    /** Game-owned status fields Bottle passes through without interpreting. */
    readonly [key: string]: unknown;
}

export interface SequenceSceneDescription {
    readonly script?: string;
    readonly tagId?: number;
    readonly fixedDay?: number | null;
    readonly final?: boolean;
    readonly first?: boolean;
    readonly action?: string;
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

export interface SequenceApi {
    preview: (
        script: string,
        tagId: number,
        options?: { storyDay?: number; band?: string | null },
    ) => SequenceSelection;
    planFrom: (script: string, tagId: number, options?: { storyDay?: number; band?: string | null }) => unknown;
    returnToLive?: () => void;
    clearRun?: () => void;
    holdPlace?: (reason: string) => void;
    keepVisit?: (visit?: { storyDay?: number; band?: string | null; preview?: boolean }) => void;
    status?: () => SequenceStatus | null;
    subscribeStatus?: (listener: (status: SequenceStatus | null) => void) => (() => void) | void;
    describe?: (script: string, tagId: number) => SequenceSceneDescription | null;
    getStoryDay?: () => number;
    getStartTime?: () => number | null;
    setStoryDay?: (day: number) => number;
    advanceStoryDay?: () => number;
    resetStory?: () => number;
    snapshot?: () => readonly SequenceSnapshotItem[];
    startRun?: (request: SequenceRunRequest) => unknown;
    canKeep?: (status: SequenceStatus) => boolean;
}

/** @deprecated Use `SequenceSelection`. */
export type StorySequenceSelection = SequenceSelection;
/** @deprecated Use `SequenceStatus`. */
export type StorySequenceStatus = SequenceStatus;
/** @deprecated Use `SequenceRunRequest`. */
export type StorySequenceRunRequest = SequenceRunRequest;
/** @deprecated Use `SequenceApi`. */
export type StorySequenceApi = SequenceApi;

export const readTitleStoryDay = (titleState: unknown): number | undefined =>
    titleState &&
    typeof titleState === 'object' &&
    'storyDay' in titleState &&
    typeof (titleState as { storyDay?: unknown }).storyDay === 'number'
        ? (titleState as { storyDay: number }).storyDay
        : undefined;
