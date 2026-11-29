import type {
    StorySequenceApi,
    StorySequenceRunRequest,
    StorySequenceSelection,
    StorySequenceStatus,
} from './game-package.ts';

export interface DebugRunAttempt {
    readonly generation: number;
    readonly controller: AbortController;
    readonly signal: AbortSignal;
}

interface DebugRunCoordinator {
    request: (req: StorySequenceRunRequest) => StorySequenceSelection | null;
    keep: () => boolean;
    reset: () => void;
    status: () => StorySequenceStatus | null;
    subscribeStatus: (listener: (status: StorySequenceStatus | null) => void) => () => void;
    activate: (selection: StorySequenceSelection) => void;
    beginAttempt: () => DebugRunAttempt;
    endAttempt: (attempt: DebugRunAttempt) => void;
    interrupted: (attempt: DebugRunAttempt) => boolean;
    interruptionReason: (attempt: DebugRunAttempt) => unknown;
    takeOverride: () => StorySequenceSelection | null;
    destroy: () => void;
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
    sequenceTools: StorySequenceApi | null | undefined;
    stopRuntime: (reason: string) => unknown;
    stopAudio?: () => void;
}): DebugRunCoordinator | null => {
    if (!sequenceTools) return null;
    let pendingOverride: StorySequenceSelection | null = null;
    let activeAttempt: DebugRunAttempt | null = null;
    let activeSelection: StorySequenceSelection | null = null;
    // A preview the viewer chose to keep: it plays on, no longer reported as temporary.
    let keptSelection: StorySequenceSelection | null = null;
    let generation = 0;
    let interruptionReason = 'script_override';
    let destroyed = false;
    const statusListeners = new Set<(status: StorySequenceStatus | null) => void>();

    const status = (): StorySequenceStatus | null => {
        const resumedSequence = sequenceTools.status?.() ?? null;
        if (!activeSelection?.preview) return resumedSequence;

        const script = activeSelection.script ?? '';
        const tagId = activeSelection.tagId ?? 0;
        const titleState = activeSelection.titleState;
        const hasBand = Boolean(titleState && typeof titleState === 'object' && 'band' in titleState);
        const titleStoryDay =
            titleState &&
            typeof titleState === 'object' &&
            'storyDay' in titleState &&
            typeof titleState.storyDay === 'number'
                ? titleState.storyDay
                : undefined;

        return Object.freeze({
            ...(titleState && typeof titleState === 'object' ? titleState : {}),
            storyDay: titleStoryDay ?? resumedSequence?.storyDay ?? 1,
            current: 1,
            total: 1,
            remaining: 0,
            active: Object.freeze({ script, tagId }),
            next: null,
            final: Object.freeze({ script, tagId }),
            preview: true,
            resume: resumedSequence,
            ...(keptSelection === activeSelection ? { ...(hasBand ? { band: null } : {}), preview: false } : {}),
        });
    };

    const publishStatus = (): void => {
        if (destroyed) return;
        const current = status();
        for (const listener of statusListeners) listener(current);
    };

    const unsubscribeUpstream = sequenceTools.subscribeStatus?.(publishStatus);

    const request = ({
        mode,
        script,
        tagId,
        storyDay,
        band,
        slot,
        childTag,
        route,
    }: StorySequenceRunRequest): StorySequenceSelection | null => {
        if (destroyed) return null;
        const requireTarget = (): { readonly script: string; readonly tagId: number } => {
            if (typeof script !== 'string' || !script || typeof tagId !== 'number' || !Number.isFinite(tagId)) {
                throw new TypeError(`Debug run mode "${mode}" requires a non-empty script and finite tagId`);
            }
            return { script, tagId };
        };

        const options = band == null ? { storyDay } : { storyDay, band };
        let override: StorySequenceSelection | null = null;
        switch (mode) {
            case 'live':
                sequenceTools.returnToLive?.();
                break;
            case 'preview': {
                const target = requireTarget();
                override = sequenceTools.preview(target.script, target.tagId, options);
                // A preview interrupts the gag in progress; remember it so the viewer can go back.
                sequenceTools.holdPlace?.('preview');
                break;
            }
            case 'preview-child': {
                const target = requireTarget();
                if (
                    typeof slot !== 'number' ||
                    !Number.isFinite(slot) ||
                    typeof childTag !== 'number' ||
                    !Number.isFinite(childTag)
                ) {
                    throw new TypeError('Debug run mode "preview-child" requires finite slot and childTag');
                }
                override = Object.freeze({
                    ...sequenceTools.preview(target.script, target.tagId, options),
                    previewRoute: { slot, tag: childTag, route, continueAds: true },
                });
                sequenceTools.holdPlace?.('preview');
                break;
            }
            case 'sequence': {
                const target = requireTarget();
                sequenceTools.planFrom(target.script, target.tagId, options);
                break;
            }
        }

        generation++;
        interruptionReason = 'script_override';
        pendingOverride = override;
        stopAudio();
        activeAttempt?.controller.abort('script_override');
        stopRuntime('script_override');
        activeSelection = null;
        keptSelection = null;
        publishStatus();
        return override;
    };

    /** Keep the temporary day and time of day as the saved position, without a cut. */
    const keep = (): boolean => {
        if (destroyed) return false;
        const current = status();
        if (!current) return false;
        const canKeep = sequenceTools.canKeep ? sequenceTools.canKeep(current) : Boolean(current.band);
        if (!canKeep) return false;
        const previousKept = keptSelection;
        if (current.preview) keptSelection = activeSelection;
        try {
            sequenceTools.keepVisit?.({
                storyDay: current.storyDay,
                band: current.band ?? null,
                preview: Boolean(current.preview),
            });
        } catch (error) {
            keptSelection = previousKept;
            throw error;
        }
        publishStatus();
        return true;
    };

    return Object.freeze({
        request,
        keep,
        reset() {
            if (destroyed) return;
            generation++;
            interruptionReason = 'restart';
            pendingOverride = null;
            activeSelection = null;
            keptSelection = null;
            activeAttempt?.controller.abort('restart');
            stopAudio();
            stopRuntime('restart');
            sequenceTools.clearRun?.();
            publishStatus();
        },
        status,
        subscribeStatus(listener: (status: StorySequenceStatus | null) => void) {
            if (destroyed) return () => {};
            statusListeners.add(listener);
            listener(status());
            return () => statusListeners.delete(listener);
        },
        activate(selection: StorySequenceSelection) {
            if (destroyed) return;
            activeSelection = selection;
            publishStatus();
        },
        beginAttempt(): DebugRunAttempt {
            if (destroyed) {
                const controller = new AbortController();
                controller.abort('destroy');
                return Object.freeze({
                    generation,
                    controller,
                    get signal() {
                        return this.controller.signal;
                    },
                });
            }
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
        destroy() {
            if (destroyed) return;
            destroyed = true;
            if (typeof unsubscribeUpstream === 'function') {
                unsubscribeUpstream();
            }
            statusListeners.clear();
            activeAttempt?.controller.abort('destroy');
            activeAttempt = null;
            pendingOverride = null;
            activeSelection = null;
            keptSelection = null;
        },
    });
};
