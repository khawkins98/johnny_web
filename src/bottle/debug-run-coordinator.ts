import type { ChildScenePreviewRoute } from '../dgds/hosts/preview-route-stepper.ts';
import type { PreviewRouteStep } from '../dgds/scripting/runtime.ts';

export interface DebugSequenceActiveRef {
    readonly script: string;
    readonly tagId: number;
}

export interface DebugSequenceTitleState {
    readonly storyDay?: number;
    readonly band?: string | null;
    readonly lowTide?: boolean;
    readonly night?: boolean;
    readonly tidePhase?: number;
    readonly startTime?: number;
    readonly island?: boolean;
    readonly forceNight?: boolean;
    readonly forceHighTide?: boolean;
    readonly [key: string]: unknown;
}

export interface DebugSequenceSelection {
    readonly script?: string;
    readonly tagId?: number | null;
    readonly preview?: boolean;
    readonly titleState?: DebugSequenceTitleState | null;
    readonly previewRoute?: ChildScenePreviewRoute;
    readonly [key: string]: unknown;
}

export interface DebugSequenceStatus {
    readonly storyDay: number;
    readonly band?: string | null;
    readonly lowTide?: boolean;
    readonly preview?: boolean;
    readonly active?: DebugSequenceActiveRef | null;
    readonly next?: DebugSequenceActiveRef | null;
    readonly final?: DebugSequenceActiveRef | null;
    readonly current?: number;
    readonly total?: number;
    readonly remaining?: number;
    readonly resume?: DebugSequenceStatus | null;
    readonly [key: string]: unknown;
}

export interface DebugSequenceTools {
    preview: (script: string, tagId: number, options: { storyDay?: number; band?: string }) => DebugSequenceSelection;
    planFrom: (script: string, tagId: number, options: { storyDay?: number; band?: string }) => void;
    returnToLive?: () => void;
    clearRun?: () => void;
    holdPlace?: (reason: string) => void;
    keepVisit?: (visit: { storyDay: number; band: string; preview: boolean }) => void;
    status?: () => DebugSequenceStatus | null;
    subscribeStatus?: (listener: () => void) => (() => void) | void;
    describe?: (script: string, tagId: number) => Record<string, unknown> | null;
    getStoryDay?: () => number;
    setStoryDay?: (day: number) => number;
    advanceStoryDay?: () => number;
    startRun?: (request: DebugRunRequest) => unknown;
}

export interface DebugRunRequest {
    mode: 'live' | 'preview' | 'preview-child' | 'sequence';
    script?: string;
    tagId?: number;
    storyDay?: number;
    band?: string | null;
    slot?: number;
    childTag?: number;
    route?: readonly PreviewRouteStep[];
}

export interface DebugRunAttempt {
    readonly generation: number;
    readonly controller: AbortController;
    readonly signal: AbortSignal;
}

export interface DebugRunCoordinator {
    request: (req: DebugRunRequest) => DebugSequenceSelection | null;
    keep: () => boolean;
    reset: () => void;
    status: () => DebugSequenceStatus | null;
    subscribeStatus: (listener: (status: DebugSequenceStatus | null) => void) => () => void;
    activate: (selection: DebugSequenceSelection) => void;
    beginAttempt: () => DebugRunAttempt;
    endAttempt: (attempt: DebugRunAttempt) => void;
    interrupted: (attempt: DebugRunAttempt) => boolean;
    interruptionReason: (attempt: DebugRunAttempt) => unknown;
    takeOverride: () => DebugSequenceSelection | null;
}

/**
 * Coordinate one atomic debug-run handoff across title-owned and DGDS-owned
 * playback. A host attempt spans its walk, ADS runtime, and final transition.
 */
export const createDebugRunCoordinator = ({
    sequenceTools,
    stopRuntime,
    stopAudio = () => {},
}: {
    sequenceTools: DebugSequenceTools | null | undefined;
    stopRuntime: (reason: string) => unknown;
    stopAudio?: () => void;
}): DebugRunCoordinator | null => {
    if (!sequenceTools) return null;
    let pendingOverride: DebugSequenceSelection | null = null;
    let activeAttempt: DebugRunAttempt | null = null;
    let activeSelection: DebugSequenceSelection | null = null;
    // A preview the viewer chose to keep: it plays on, no longer reported as temporary.
    let keptSelection: DebugSequenceSelection | null = null;
    let generation = 0;
    let interruptionReason = 'script_override';
    const statusListeners = new Set<(status: DebugSequenceStatus | null) => void>();

    const status = (): DebugSequenceStatus | null => {
        const resumedSequence = sequenceTools.status?.() ?? null;
        if (!activeSelection?.preview) return resumedSequence;

        const script = activeSelection.script ?? '';
        const tagId = activeSelection.tagId ?? 0;
        return Object.freeze({
            storyDay: activeSelection.titleState?.storyDay ?? resumedSequence?.storyDay ?? 1,
            current: 1,
            total: 1,
            remaining: 0,
            active: Object.freeze({ script, tagId }),
            next: null,
            final: Object.freeze({ script, tagId }),
            ...Object.fromEntries(
                ['band', 'night', 'tidePhase', 'startTime', 'island', 'forceNight', 'forceHighTide'].map((key) => [
                    key,
                    activeSelection?.titleState?.[key],
                ]),
            ),
            lowTide: activeSelection.titleState?.lowTide ?? false,
            preview: true,
            resume: resumedSequence,
            ...(keptSelection === activeSelection ? { band: null, preview: false } : {}),
        });
    };

    const publishStatus = (): void => {
        for (const listener of statusListeners) listener(status());
    };

    sequenceTools.subscribeStatus?.(publishStatus);

    const request = ({
        mode,
        script,
        tagId,
        storyDay,
        band,
        slot,
        childTag,
        route,
    }: DebugRunRequest): DebugSequenceSelection | null => {
        const options = band == null ? { storyDay } : { storyDay, band };
        if (mode === 'live') sequenceTools.returnToLive?.();
        // A preview interrupts the gag in progress; remember it so the viewer can go back.
        else if (mode === 'preview' || mode === 'preview-child') sequenceTools.holdPlace?.('preview');
        const override =
            mode === 'live'
                ? null
                : mode === 'preview' || mode === 'preview-child'
                  ? mode === 'preview-child'
                      ? Object.freeze({
                            ...sequenceTools.preview(script!, tagId!, options),
                            previewRoute: { slot: slot!, tag: childTag!, route, continueAds: true },
                        })
                      : sequenceTools.preview(script!, tagId!, options)
                  : (sequenceTools.planFrom(script!, tagId!, options), null);

        generation++;
        interruptionReason = 'script_override';
        pendingOverride = override;
        stopAudio();
        activeAttempt?.controller.abort('script_override');
        stopRuntime('script_override');
        activeSelection = null;
        publishStatus();
        return override;
    };

    /** Keep the temporary day and time of day as the saved position, without a cut. */
    const keep = (): boolean => {
        const current = status();
        if (!current?.band) return false;
        sequenceTools.keepVisit?.({
            storyDay: current.storyDay,
            band: current.band,
            preview: Boolean(current.preview),
        });
        if (current.preview) keptSelection = activeSelection;
        publishStatus();
        return true;
    };

    return Object.freeze({
        request,
        keep,
        reset() {
            generation++;
            interruptionReason = 'restart';
            pendingOverride = null;
            activeSelection = null;
            activeAttempt?.controller.abort('restart');
            stopAudio();
            stopRuntime('restart');
            sequenceTools.clearRun?.();
            publishStatus();
        },
        status,
        subscribeStatus(listener: (status: DebugSequenceStatus | null) => void) {
            statusListeners.add(listener);
            listener(status());
            return () => statusListeners.delete(listener);
        },
        activate(selection: DebugSequenceSelection) {
            activeSelection = selection;
            publishStatus();
        },
        beginAttempt(): DebugRunAttempt {
            const attempt: DebugRunAttempt = Object.freeze({
                generation,
                controller: new AbortController(),
                get signal() {
                    return this.controller.signal;
                },
            });
            activeAttempt = attempt;
            return attempt;
        },
        endAttempt(attempt: DebugRunAttempt) {
            if (activeAttempt === attempt) activeAttempt = null;
        },
        interrupted: (attempt: DebugRunAttempt) => attempt.signal.aborted || attempt.generation !== generation,
        // A second abort cannot replace AbortSignal.reason. Honor the latest
        // request if a title reset overtakes an already queued preview.
        interruptionReason: (attempt: DebugRunAttempt) =>
            attempt.generation !== generation ? interruptionReason : attempt.signal.reason,
        takeOverride() {
            const override = pendingOverride;
            pendingOverride = null;
            return override;
        },
    });
};
