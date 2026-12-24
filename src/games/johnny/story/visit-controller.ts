import type { SequenceStatus } from '../../../bottle/game-package.ts';
import type { StartTimeStorage } from '../start-time.ts';
import type { PreferencesStore, StorageAdapter } from '../state/preferences-store.ts';
import {
    describeScene,
    findScene,
    hasAll,
    SceneFlags,
    type JohnnySceneRecord,
    type StorySceneDescription,
} from './scene-catalogue.ts';
import {
    batchOptions,
    chooseDebugFinal,
    chooseEnding,
    createIslandState,
    createPlan,
    makeSelection,
    tidePhaseFor,
    timelinePhase,
    type PlannedBatch,
    type StoryRandomSource,
    type StorySelection,
    type StorySelectionRef,
} from './story-planner.ts';
import { createStoryProgress } from './story-progress.ts';

/** Johnny's sequence status: the generic Bottle status plus tide and island state. */
export interface StorySequenceStatus extends SequenceStatus {
    readonly storyDay: number;
    readonly total: number;
    readonly current: number;
    readonly remaining: number;
    readonly final: StorySelectionRef;
    readonly anchor: StorySelectionRef | null;
    readonly lowTide: boolean;
    readonly tidePhase: number;
    readonly night: boolean;
    readonly band: string | null;
    readonly island: boolean;
    readonly forceNight: boolean;
    readonly forceHighTide: boolean;
    readonly startTime: number;
    readonly active?: StorySelectionRef;
    readonly next: StorySelectionRef | null;
}

export interface StoryControllerOptions {
    random?: () => number;
    storyRandom?: StoryRandomSource | null;
    storage?: StorageAdapter | StartTimeStorage | null;
    preferences?: PreferencesStore;
    now?: () => Date;
}

export interface StoryPreviewOptions {
    storyDay?: number;
    band?: string | null;
}

export interface KeepVisitOptions {
    storyDay?: number;
    band?: string | null;
    preview?: boolean;
}

export interface JohnnyStoryController {
    next: () => StorySelection;
    preview: (script: string, tagId: number | string, options?: StoryPreviewOptions) => StorySelection;
    planFrom: (script: string, tagId: number | string, options?: StoryPreviewOptions) => StorySequenceStatus | null;
    holdPlace: (kind?: 'preview' | 'visit') => void;
    returnToLive: () => void;
    keepVisit: (options?: KeepVisitOptions) => void;
    clearRun: () => void;
    status: () => StorySequenceStatus | null;
    getStoryDay: () => number;
    getStartTime: () => number | null;
    setStoryDay: (day: number) => number;
    advanceStoryDay: () => number;
    resetStory: () => number;
    setRandomSource: (source: StoryRandomSource | null) => void;
    subscribeStatus: (listener: (status: StorySequenceStatus | null) => void) => () => void;
    describe: (script: string, tagId: number | string) => StorySceneDescription | null;
    snapshot: () => readonly StorySelection[];
}

interface HeldPlace {
    kind: 'preview' | 'visit';
    queue: StorySelection[];
    status: StorySequenceStatus | null;
}

const F = SceneFlags;

const debugStoryDay = (sceneMetadata: JohnnySceneRecord, requestedDay: number): number =>
    sceneMetadata.day || Math.max(1, Math.min(11, Number(requestedDay) || 1));

export const createJohnnyStoryController = ({
    random = Math.random,
    storyRandom: initialStoryRandom = null,
    storage,
    preferences,
    now = () => new Date(),
}: StoryControllerOptions = {}): JohnnyStoryController => {
    let storyRandom = initialStoryRandom;
    const progress = createStoryProgress({ storage, preferences, now });

    let queue: StorySelection[] = [];
    let transition = 0;
    let sequenceStatus: StorySequenceStatus | null = null;
    // The selection now playing, and the place a temporary visit or preview was started from
    // (that selection, the rest of its visit and its status), so "Go back" can return to it.
    let playing: StorySelection | null = null;
    let heldPlace: HeldPlace | null = null;
    // Anti-repeat state (FUN_1018_08b9): 30e8 is the previous batch's ending, 30ea the
    // previous batch's keyframe intermediate (or none). The ending roulette refuses
    // only 30e8; the keyframe gate refuses both. Session memory, as in the binary.
    let lastEnding: JohnnySceneRecord | null = null;
    let lastKeyframe: JohnnySceneRecord | null = null;
    const statusListeners = new Set<(status: StorySequenceStatus | null) => void>();

    const publishStatus = (): void => {
        for (const listener of statusListeners) listener(sequenceStatus);
    };

    const installPlan = (
        { planned, islandState, startTime }: PlannedBatch,
        anchor: StorySelectionRef | null = null,
    ): void => {
        const wipe = transition;
        queue = planned.map(({ scene: selected, walkFrom }, index) =>
            makeSelection({
                selected,
                walkFrom,
                islandState,
                index,
                total: planned.length,
                wipe,
                anchor,
            }),
        );
        const firstPlanned = planned[0]!;
        const lastPlanned = planned[planned.length - 1]!;
        sequenceStatus = Object.freeze({
            storyDay: islandState.storyDay,
            total: planned.length,
            current: 0,
            remaining: planned.length,
            final: Object.freeze({ script: lastPlanned.scene.script, tagId: lastPlanned.scene.tagId }),
            anchor,
            lowTide: islandState.lowTide,
            tidePhase: islandState.tidePhase,
            night: islandState.night,
            band: islandState.band,
            island: islandState.island,
            forceNight: islandState.forceNight,
            forceHighTide: islandState.forceHighTide,
            // The Start Time this batch's phase was counted from (the story timeline
            // shows the clock ranges of its bands from it).
            startTime,
            next: Object.freeze({ script: firstPlanned.scene.script, tagId: firstPlanned.scene.tagId }),
        });
        publishStatus();
        transition = (transition + 1) % 5;
    };

    const buildSequence = (): void => {
        const date = now();
        const startTime = progress.getEffectiveStartTime();
        const storyDay = progress.updateStoryDay(date);
        const { ending: finalScene, keyframe } = chooseEnding({
            storyDay,
            tidePhase: tidePhaseFor(date, startTime),
            random,
            storyRandom,
            lastEnding,
            lastKeyframe,
            onKeyframeGate: progress.resetKeyframeTarget,
        });
        lastEnding = finalScene;
        lastKeyframe = keyframe;
        // A day-locked keyframe planned for this sequence unlocks the next story day
        // (the dual-counter's second half; the binary sets 30ee and increments 2d9b
        // by the next planning). The calendar counter then chases it on the next
        // real-date change (see updateStoryDay).
        if (finalScene.day !== 0 || keyframe) progress.unlockKeyframeDay();
        installPlan(
            createPlan({
                storyDay,
                finalScene,
                keyframe,
                date,
                startTime,
                random,
                storyRandom,
            }),
        );
    };

    const holdPlace = (kind: 'preview' | 'visit' = 'preview'): void => {
        // Hopping from one visit or preview to another keeps the original place; a visit begun
        // from a preview outlives that preview.
        if (heldPlace && kind === 'visit') heldPlace.kind = 'visit';
        if (heldPlace || !playing) return;
        heldPlace = { kind, queue: [playing, ...queue], status: sequenceStatus };
    };

    return {
        next(): StorySelection {
            // A single-gag preview is over once the visit beneath it carries on, and a visit is
            // over once it runs out: either way there is no longer a place to go back to.
            if (heldPlace?.kind === 'preview' || queue.length === 0) heldPlace = null;
            if (queue.length === 0) buildSequence();
            const selection = queue.shift()!;
            playing = selection;
            // However the visit was planned, the next one must not end the same way.
            if (selection.sequenceEnd) lastEnding = findScene(selection.script, selection.tagId) ?? lastEnding;
            if (sequenceStatus) {
                const nextSelection = queue[0];
                sequenceStatus = Object.freeze({
                    ...sequenceStatus,
                    current: selection.sequence.index,
                    remaining: queue.length,
                    active: Object.freeze({ script: selection.script, tagId: selection.tagId }),
                    next: nextSelection
                        ? Object.freeze({ script: nextSelection.script, tagId: nextSelection.tagId })
                        : null,
                });
            }
            publishStatus();
            return selection;
        },
        preview(script, tagId, { storyDay: requestedDay = 1, band = null } = {}): StorySelection {
            const selected = findScene(script, tagId);
            if (!selected) throw new RangeError(`Unknown Johnny scene ${script}#${tagId}`);
            const storyDay = debugStoryDay(selected, requestedDay);
            const finalScene = hasAll(selected.flags, F.FINAL)
                ? selected
                : chooseDebugFinal(selected, band == null ? null : timelinePhase(band), random);
            const date = now();
            const batch = finalScene === selected ? [selected] : [finalScene, selected];
            const islandState = createIslandState(finalScene, storyDay, date, random, storyRandom, {
                startTime: progress.getEffectiveStartTime(),
                band,
                ...batchOptions(batch),
            });
            return Object.freeze({
                ...makeSelection({ selected, islandState, index: 0, total: 1, wipe: null }),
                sequenceEnd: false,
                transition: null,
                preview: true,
            });
        },
        planFrom(script, tagId, { storyDay: requestedDay = 1, band = null } = {}): StorySequenceStatus | null {
            const selected = findScene(script, tagId);
            if (!selected) throw new RangeError(`Unknown Johnny scene ${script}#${tagId}`);
            const storyDay = debugStoryDay(selected, requestedDay);
            const finalScene = hasAll(selected.flags, F.FINAL)
                ? selected
                : chooseDebugFinal(selected, band == null ? null : timelinePhase(band), random);
            const anchorScene = hasAll(selected.flags, F.FINAL) ? null : selected;
            const anchor = Object.freeze({ script: selected.script, tagId: selected.tagId });
            holdPlace('visit');
            installPlan(
                createPlan({
                    storyDay,
                    finalScene,
                    anchorScene,
                    date: now(),
                    startTime: progress.getEffectiveStartTime(),
                    band,
                    random,
                    storyRandom,
                }),
                anchor,
            );
            return sequenceStatus;
        },
        holdPlace: (kind = 'preview') => holdPlace(kind),
        /**
         * Leave a temporary visit: back to the gag it interrupted (from that gag's start) and
         * the rest of its visit, or a fresh visit on the saved day and clock if none is held.
         */
        returnToLive() {
            const held = heldPlace;
            heldPlace = null;
            playing = null;
            if (!held) {
                queue = [];
                buildSequence();
                return;
            }
            queue = [...held.queue];
            sequenceStatus = held.status;
            publishStatus();
        },
        /**
         * Make a temporary visit the saved position without interrupting it: its day becomes
         * the story day and its time of day becomes the story clock's current phase.
         */
        keepVisit({ storyDay, band, preview = false }: KeepVisitOptions = {}) {
            heldPlace = null;
            // Setting the day drops an unlocked next day, so leave it alone when the day is unchanged.
            if (storyDay != null && storyDay !== progress.getStoryDay()) progress.setStoryDay(storyDay);
            const keptTime = band != null ? { startTime: progress.setStartTimeForPhase(timelinePhase(band)) } : {};
            // A single gag has no visit of its own to carry on: plan one from the new position.
            // The gag it interrupted belongs to the old position, so it is no longer "the gag
            // playing" either: a later preview must not hold it as the place to go back to.
            if (preview) {
                queue = [];
                playing = null;
            } else if (sequenceStatus) sequenceStatus = Object.freeze({ ...sequenceStatus, ...keptTime, band: null });
            publishStatus();
        },
        clearRun() {
            heldPlace = null;
            playing = null;
            queue = [];
            sequenceStatus = null;
            publishStatus();
        },
        status: () => sequenceStatus,
        getStoryDay: progress.getStoryDay,
        getStartTime: progress.getStartTime,
        setStoryDay: progress.setStoryDay,
        advanceStoryDay: progress.advanceStoryDay,
        resetStory: progress.resetStory,
        setRandomSource(source) {
            storyRandom = source;
        },
        subscribeStatus(listener) {
            statusListeners.add(listener);
            listener(sequenceStatus);
            return () => statusListeners.delete(listener);
        },
        describe: describeScene,
        snapshot: () => Object.freeze([...queue]),
    };
};
