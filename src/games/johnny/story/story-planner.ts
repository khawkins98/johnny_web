import { bakeClouds, wordsFromRandom, type CloudDescriptor } from '../clouds.ts';
import { DEFAULT_START_TIME, normalizeStartTime } from '../start-time.ts';
import type { FaithfulRng } from '../../../dgds/scripting/faithful-rng.ts';
import { accumulateIslandLayout, isLayoutCompatible, resolveIslandOrigin } from './island-origin.ts';
import { hasAll, JOHNNY_SCENES, PickClass, SceneFlags, type JohnnySceneRecord } from './scene-catalogue.ts';

export type StoryRandomSource = Pick<FaithfulRng, 'modulo' | 'bit' | 'weightedBucket'>;

export interface IslandTitleState {
    readonly island: boolean;
    readonly islandLayoutId: number;
    readonly lowTide: boolean;
    readonly tidePhase: number;
    readonly startTime: number;
    readonly band: string | null;
    readonly forceNight: boolean;
    readonly forceHighTide: boolean;
    readonly night: boolean;
    readonly raft: number;
    readonly x: number;
    readonly y: number;
    readonly waves: boolean;
    readonly holidayAllowed: boolean;
    readonly oceanIndex: number;
    readonly presentationKey: Readonly<Record<string, never>>;
    readonly clouds: readonly Readonly<CloudDescriptor>[];
    readonly storyDay: number;
    readonly sceneOffset: { readonly x: number; readonly y: number };
}

export interface StoryWalkSpec {
    readonly fromSpot: number;
    readonly fromHeading: number | null;
    readonly toSpot: number;
    readonly toHeading: number | null;
}

export interface StoryPoseSpec {
    readonly spot: number | null;
    readonly heading: number | null;
}

export interface StorySelectionRef {
    readonly script: string;
    readonly tagId: number;
}

export interface StorySelection {
    readonly script: string;
    readonly tagId: number;
    readonly pose: StoryPoseSpec | null;
    readonly titleState: IslandTitleState;
    readonly walk: StoryWalkSpec | null;
    readonly sequenceEnd: boolean;
    readonly transition: number | null;
    readonly preview?: boolean;
    readonly sequence: {
        readonly index: number;
        readonly total: number;
        readonly storyDay: number;
        readonly anchor: StorySelectionRef | null;
    };
}

export interface IslandStateOptions {
    startTime?: number;
    band?: string | null;
    layoutBits?: number;
    forceHighTide?: boolean;
    forceNight?: boolean;
    wavesOff?: boolean;
}

export type IslandStateBase = Omit<IslandTitleState, 'sceneOffset'>;

export interface PlannedEntry {
    scene: JohnnySceneRecord;
    walkFrom: JohnnySceneRecord | null;
}

export interface PlannedBatch {
    planned: readonly PlannedEntry[];
    islandState: IslandStateBase;
    startTime: number;
}

const F = SceneFlags;

const randomIndex = (random: () => number, length: number): number =>
    Math.min(length - 1, Math.floor(random() * length));
const pick = <T>(random: () => number, values: readonly T[]): T | undefined =>
    values[randomIndex(random, values.length)];

// Weight-roulette over candidate scenes (binary picker FUN_1018_0d76 sums byte@0x02).
const weightedPick = (
    random: () => number,
    candidates: readonly JohnnySceneRecord[],
    storyRandom: StoryRandomSource | null = null,
    site = 'director-weighted-scene',
): JohnnySceneRecord | null => {
    if (candidates.length === 0) return null;
    const total = candidates.reduce((sum, candidate) => sum + candidate.weight, 0);
    let roll = storyRandom ? storyRandom.modulo(total, site) + 1 : Math.floor(random() * total) + 1;
    for (const candidate of candidates) {
        if (roll <= candidate.weight) return candidate;
        roll -= candidate.weight;
    }
    return candidates[candidates.length - 1] ?? null;
};

// Repeat count for an idle (flagsB & 0x08) scene: centre-weighted buckets summing 100 -> 1..6.
const REPEAT_WEIGHTS = [10, 20, 30, 20, 10, 10] as const;
const repeatCount = (random: () => number, storyRandom: StoryRandomSource | null = null): number => {
    if (storyRandom) {
        let bucket = 0;
        while (bucket === 0) bucket = storyRandom.weightedBucket(REPEAT_WEIGHTS, 'director-repeat-count');
        return bucket;
    }
    let roll = Math.floor(random() * 100);
    for (let bucket = 0; bucket < REPEAT_WEIGHTS.length; bucket++) {
        const w = REPEAT_WEIGHTS[bucket];
        if (w === undefined) continue;
        if (roll < w) return bucket + 1;
        roll -= w;
    }
    return REPEAT_WEIGHTS.length;
};

// A percentage coin (FUN_1018_1f1b with one bucket): true when the draw lands in it.
const chance = (random: () => number, storyRandom: StoryRandomSource | null, percent: number, site: string): boolean =>
    storyRandom ? storyRandom.weightedBucket([percent], site) !== 0 : random() * 100 < percent;

// The 16-phase clock (binary 30ba, FUN_1018_0540 / hasher FUN_1018_0c48) is
// TIME-OF-DAY driven at half-hour resolution, offset by StartTime, NOT random:
//   hphase(x) = (floor(x/50) + floor((x%100)/30) + 14) % 16
//   tidePhase = (hphase(hour*100 + (min<30?0:30)) - hphase(StartTime) + 16) % 16
// so it advances one phase per half hour and wraps every eight hours. StartTime is
// the HHMM "Start Time" of the original's settings dialog (FUN_1008_12f7 rounds it to
// the half hour; the data segment defaults it to 0900 and SCRANTIC.INI persists it).
// The phase is recomputed when each batch is planned. It gates eligibility through
// every record's [tideMin, tideMax) window and picks the sky at the bake: phases
// 12..15 bake NIGHT.SCR (FUN_1010_0136, `30ba < 0xc` selects a day ocean). It does
// NOT pick the rendered tide: that is 30c2, a per-batch coin flip (createIslandState).
// The catalogue calls the window a tide window, so the name stays.
export const TIDE_PHASES = 16;
const NIGHT_PHASE = 12; // NIGHT.SCR when tidePhase >= 12 (0x0c)
const hphase = (x: number): number => (Math.floor(x / 50) + Math.floor((x % 100) / 30) + 14) % TIDE_PHASES;
export const tidePhaseFor = (date: Date, startTime = DEFAULT_START_TIME): number => {
    const now = date.getHours() * 100 + (date.getMinutes() < 30 ? 0 : 30);
    return (hphase(now) - hphase(startTime) + TIDE_PHASES) % TIDE_PHASES;
};
export const isNightPhase = (tidePhase: number): boolean => tidePhase >= NIGHT_PHASE;
export const inTideWindow = (
    candidate: Pick<JohnnySceneRecord, 'tideMin' | 'tideMax'>,
    tidePhase: number | null,
): boolean => tidePhase == null || (candidate.tideMin <= tidePhase && tidePhase < candidate.tideMax);

/**
 * Can the planner reach this record on `storyDay` at `tidePhase` by any path? Shared
 * with the story timeline. A common record (day 0) needs the phase in its
 * [tideMin, tideMax) window (FUN_1018_0d76's ordinary classes). A day-locked record
 * is reached only through the 10% keyframe gate (FUN_1018_0d76(0x80)), which
 * compares the day and nothing else: no tide window, so a night-only key scene can
 * play by day (normal-play captures: JOHNNY#6 at phase 1, JOHNNY#1 at phases 3-4).
 */
export const isStoryEligible = (
    candidate: Pick<JohnnySceneRecord, 'day' | 'tideMin' | 'tideMax'>,
    storyDay: number,
    tidePhase: number | null = null,
): boolean => (candidate.day !== 0 ? candidate.day === storyDay : inTideWindow(candidate, tidePhase));

export const TIMELINE_PHASES: Readonly<Record<string, number>> = { early: 0, late: 8, night: 12 };

// Pin a representative phase for an explicit timeline run only.
export const timelinePhase = (band: string): number => {
    const phase = TIMELINE_PHASES[band];
    if (phase == null) throw new RangeError('Unknown timeline band: ' + band);
    return phase;
};

export const createIslandState = (
    finalScene: JohnnySceneRecord,
    storyDay: number,
    date: Date,
    random: () => number,
    storyRandom: StoryRandomSource | null = null,
    {
        startTime = DEFAULT_START_TIME,
        band = null,
        layoutBits = 0,
        forceHighTide = false,
        forceNight = false,
        wavesOff = false,
    }: IslandStateOptions = {},
): IslandStateBase => {
    const tidePhase = band == null ? tidePhaseFor(date, startTime) : timelinePhase(band);
    const island = hasAll(finalScene.flags, F.ISLAND);
    // The bake (FUN_1010_0136) in the binary's order. Sky first: solid black for an
    // off-island batch (30b4 == 2, catalogue 0x2000), NIGHT.SCR when the phase is
    // 12..15 or a planned record carries 0x800 (30b4 == 1), else one of the three
    // day oceans by a random draw. The wall clock plays no part beyond the phase.
    const night = forceNight || isNightPhase(tidePhase);
    const draw = storyRandom
        ? (divisor: number, site: string) => storyRandom.modulo(divisor, site)
        : (divisor: number) => randomIndex(random, divisor);
    // Browser-created clouds remain on `random` and cannot advance this stream.
    const oceanIndex = !island || night ? 0 : draw(3, 'island-ocean');
    // Tide next (30c2): the planner resets it to -1; flagsB 0x200 on any planned
    // record sets 0 (high tide, FUN_1010_1c41); otherwise the bake flips a coin,
    // `rand & 1`, with 1 = low tide. The phase and the records' tide windows never
    // touch it, so a low-window gag can play at high tide and vice versa.
    const lowTide =
        !forceHighTide && (storyRandom ? storyRandom.bit(1, 'island-tide') === 1 : randomIndex(random, 2) === 1);
    let x = 0;
    let y = 0;
    // The island world origin is chosen ONCE per island CHAIN and held fixed for
    // every scene in it (binary FUN_1010_1b00 via the New-Scene bake FUN_1010_0136):
    // a fixed layout when any planned record carries +0xd 0x10/0x20, else a random
    // band for the tide, narrowed by the records' quadrant bits. LEFT_ISLAND is a
    // per-scene foreground nudge, not a whole-island move.
    if (island) {
        ({ x, y } = resolveIslandOrigin(layoutBits, lowTide, draw));
    }
    const raft = hasAll(finalScene.flags, F.NORAFT) ? 0 : storyDay <= 2 ? 1 : storyDay <= 5 ? storyDay - 1 : 5;
    return Object.freeze({
        island,
        // The host always composes Johnny's persistent island with the primary
        // island layout. TTM scenes may load ISLAND2.SCR for their own drawing;
        // that child-local background id must not move the host-owned island.
        islandLayoutId: 1,
        lowTide,
        tidePhase,
        startTime,
        band,
        forceNight,
        forceHighTide,
        night,
        raft,
        x,
        y,
        // false when any planned record carries flagsB 0x1000 (30b2 = 1): the waves
        // stand on their bake frames for the whole batch (frame-renderer honours it).
        waves: !wavesOff,
        holidayAllowed: !hasAll(finalScene.flags, F.HOLIDAY_NOK),
        oceanIndex,
        presentationKey: Object.freeze({}),
        // FUN_1010_0a38 at every bake: static for the batch, day and night (clouds.ts).
        clouds: Object.freeze(bakeClouds(wordsFromRandom(random)).map((cloud) => Object.freeze(cloud))),
        storyDay,
    });
};

/**
 * The picker, FUN_1018_0d76(mask, phase, budget). A candidate must carry the
 * class bit, be a common record (day 0), have the phase in its tide window, have
 * width/2 < budget (999 for the ending class) and not clash with the island layout
 * folded so far (FUN_1018_0edb); one is drawn by weight roulette in catalogue
 * order. The KEYFRAME mask is different: it first spends a draw on the 10% gate
 * (word % 10 == 0), calls `onKeyframeGate`, and then weighs every record locked
 * to that day, ignoring tide windows and the layout. Returns null when nothing
 * qualifies (or the gate stays shut).
 */
export const pickRecord = (
    mask: number,
    {
        storyDay,
        tidePhase,
        budget = 999,
        layoutBits = 0,
    }: { storyDay: number; tidePhase: number; budget?: number; layoutBits?: number },
    {
        random = Math.random,
        storyRandom = null,
        onKeyframeGate,
    }: {
        random?: () => number;
        storyRandom?: StoryRandomSource | null;
        onKeyframeGate?: () => void;
    } = {},
): JohnnySceneRecord | null => {
    let candidates: JohnnySceneRecord[];
    let site: string;
    if (mask === PickClass.KEYFRAME) {
        if (storyRandom ? storyRandom.modulo(10, 'director-keyframe-gate') !== 0 : random() >= 0.1) return null;
        onKeyframeGate?.();
        candidates = JOHNNY_SCENES.filter((candidate) => candidate.day === storyDay);
        site = 'director-keyframe-scene';
    } else {
        const limit = mask === PickClass.ENDING ? 999 : budget;
        candidates = JOHNNY_SCENES.filter(
            (candidate) =>
                (candidate.classBits & mask) !== 0 &&
                candidate.day === 0 &&
                inTideWindow(candidate, tidePhase) &&
                candidate.width / 2 < limit &&
                isLayoutCompatible(candidate.flagsD, layoutBits),
        );
        site =
            mask === PickClass.ENDING
                ? 'director-final-scene'
                : mask === PickClass.FIRST
                  ? 'director-first-scene'
                  : 'director-intermediate-scene';
    }
    if (candidates.length === 0) return null;
    return weightedPick(random, candidates, storyRandom, site);
};

/**
 * The head of FUN_1018_08b9: the gated keyframe pick, then the ending roulette.
 * A keyframe that is neither the previous ending nor the previous keyframe is
 * taken: as the ending when it carries the ending bit, else as a pending
 * intermediate. The ending is then drawn from the ENDING class and re-drawn
 * (not pooled out) while it is null, equals the previous ending, or is a solo
 * ending (flagsB & 1) while a keyframe intermediate is pending. The binary
 * loops until the stream cooperates; a degenerate `random` here would never
 * cooperate, so after many refusals the refused records are dropped from the
 * pool instead.
 */
export const chooseEnding = ({
    storyDay,
    tidePhase,
    random = Math.random,
    storyRandom = null,
    lastEnding = null,
    lastKeyframe = null,
    onKeyframeGate,
}: {
    storyDay: number;
    tidePhase: number;
    random?: () => number;
    storyRandom?: StoryRandomSource | null;
    lastEnding?: JohnnySceneRecord | null;
    lastKeyframe?: JohnnySceneRecord | null;
    onKeyframeGate?: () => void;
}): { ending: JohnnySceneRecord; keyframe: JohnnySceneRecord | null } => {
    let keyframe: JohnnySceneRecord | null = null;
    let ending: JohnnySceneRecord | null = null;
    const key = pickRecord(PickClass.KEYFRAME, { storyDay, tidePhase }, { random, storyRandom, onKeyframeGate });
    if (key && key !== lastEnding && key !== lastKeyframe) {
        if (key.classBits & PickClass.ENDING) ending = key;
        else keyframe = key;
    }
    const refused = (candidate: JohnnySceneRecord | null): boolean =>
        !candidate || candidate === lastEnding || Boolean(keyframe && (candidate.classBits & PickClass.FIRST) !== 0);
    for (let attempt = 0; attempt < 64 && refused(ending); attempt++) {
        ending = pickRecord(PickClass.ENDING, { storyDay, tidePhase }, { random, storyRandom });
    }
    if (refused(ending)) {
        const pool = JOHNNY_SCENES.filter(
            (candidate) =>
                (candidate.classBits & PickClass.ENDING) !== 0 &&
                candidate.day === 0 &&
                inTideWindow(candidate, tidePhase) &&
                !refused(candidate),
        );
        if (pool.length > 0) ending = weightedPick(random, pool, storyRandom, 'director-final-scene');
        else ending ??= JOHNNY_SCENES.find((candidate) => (candidate.classBits & PickClass.ENDING) !== 0) ?? null;
    }
    return {
        ending: ending ?? JOHNNY_SCENES[0]!,
        keyframe,
    };
};

// A debug-run ending for an anchored ordinary scene: a common, non-solo ending
// whose layout accepts the anchor; explicit timeline runs also filter its phase.
export const chooseDebugFinal = (
    anchor: JohnnySceneRecord,
    phase: number | null = null,
    random: () => number = Math.random,
): JohnnySceneRecord => {
    const candidates = JOHNNY_SCENES.filter(
        (candidate) =>
            (candidate.classBits & (PickClass.ENDING | PickClass.FIRST)) === PickClass.ENDING &&
            candidate.day === 0 &&
            (phase == null || (candidate.tideMin <= phase && phase < candidate.tideMax)) &&
            isLayoutCompatible(anchor.flagsD, accumulateIslandLayout([candidate])) &&
            (hasAll(anchor.flags, F.VARPOS_OK) ||
                !hasAll(candidate.flags, F.LEFT_ISLAND) ||
                hasAll(anchor.flags, F.VARPOS_OK)),
    );
    return pick(random, candidates) ?? anchor;
};

// What FUN_1010_1c41 folds into the batch state from every planned record's
// flags (ending first): the island layout word, and the 0x200 / 0x800 / 0x1000
// bits that force high tide, the night sky and still waves for the whole batch.
export const batchOptions = (batch: readonly JohnnySceneRecord[]) => ({
    layoutBits: accumulateIslandLayout(batch),
    forceHighTide: batch.some((selected) => selected.forceLayout0),
    forceNight: batch.some((selected) => selected.forceNight),
    wavesOff: batch.some((selected) => selected.wavesOff),
});

export const makeSelection = ({
    selected,
    walkFrom = null,
    islandState,
    index,
    total,
    wipe,
    anchor = null,
}: {
    selected: JohnnySceneRecord;
    walkFrom?: JohnnySceneRecord | null;
    islandState: IslandStateBase;
    index: number;
    total: number;
    wipe: number | null;
    anchor?: StorySelectionRef | null;
}): StorySelection => {
    const sequenceEnd = index === total - 1;
    // TTM sprite offset (FUN_1010_00fc): 30c6 + 1, or 30c6 + 0x111 for LEFT_ISLAND,
    // where titleState.x is 30c6 (the island world origin, also the host walk
    // offset). Off-island scenes get no offset.
    const sceneOffset = Object.freeze({
        x: islandState.x + (islandState.island ? 1 : 0) + (hasAll(selected.flags, F.LEFT_ISLAND) ? 272 : 0),
        y: islandState.y,
    });
    return Object.freeze({
        script: selected.script,
        tagId: selected.tagId,
        // A pure-pose scene (binary adsId 0xFF) has no ADS; the host stands
        // Johnny at the spot/heading from the walk sheet instead of playing a
        // script. Carry the pose so the presentation loop can branch on it.
        pose: hasAll(selected.flags, F.POSE)
            ? Object.freeze({ spot: selected.startSpot, heading: selected.startHeading })
            : null,
        titleState: Object.freeze({ ...islandState, sceneOffset }),
        walk:
            walkFrom?.endSpot != null && selected.startSpot != null
                ? Object.freeze({
                      fromSpot: walkFrom.endSpot,
                      fromHeading: walkFrom.endHeading,
                      toSpot: selected.startSpot,
                      toHeading: selected.startHeading,
                  })
                : null,
        sequenceEnd,
        transition: sequenceEnd ? wipe : null,
        sequence: Object.freeze({
            index: index + 1,
            total,
            storyDay: islandState.storyDay,
            anchor,
        }),
    });
};

// An idle record's repeat count (FUN_1018_08b9): centre-weighted 1..6, re-drawn
// while it would overrun the budget (a count of 1 is always accepted, as is one
// that lands exactly on 0). The binary re-draws until the stream cooperates; a
// degenerate `random` never would, so after many tries the count is clamped.
const fittingRepeatCount = (
    record: JohnnySceneRecord,
    budget: number,
    random: () => number,
    storyRandom: StoryRandomSource | null,
): number => {
    let reps = repeatCount(random, storyRandom);
    for (let attempt = 0; attempt < 1000 && reps > 1 && record.width * reps > budget; attempt++) {
        reps = repeatCount(random, storyRandom);
    }
    if (reps > 1 && record.width * reps > budget) reps = Math.max(1, Math.floor(budget / record.width));
    return reps;
};

/**
 * The body of FUN_1018_08b9(phase, 300) once the ending (and any pending keyframe
 * intermediate) is known. The 300-unit walk-span budget pays for the ending and
 * the keyframe first; their layout words are folded first too (FUN_1010_1c41,
 * ending first). Unless the ending plays alone (flagsB & 1), the opening slot is
 * the pending keyframe on a 50% coin, else a FIRST-class pick. Then, while the
 * budget is not exactly spent and fewer than 298 records are queued: a pending
 * keyframe goes in on a 5% coin (its width was already paid), else an
 * INTERMEDIATE-class pick is placed, 1..6 times for an idle pose. A keyframe
 * never inserted is simply dropped. A debug `anchorScene` takes the opening
 * slot instead of the FIRST pick.
 */
export const createPlan = ({
    storyDay,
    finalScene,
    keyframe = null,
    anchorScene = null,
    date = new Date(),
    startTime,
    band = null,
    random = Math.random,
    storyRandom = null,
}: {
    storyDay: number;
    finalScene: JohnnySceneRecord;
    keyframe?: JohnnySceneRecord | null;
    anchorScene?: JohnnySceneRecord | null;
    date?: Date;
    startTime?: number;
    band?: string | null;
    random?: () => number;
    storyRandom?: StoryRandomSource | null;
}): PlannedBatch => {
    const resolvedStartTime = normalizeStartTime(startTime) ?? DEFAULT_START_TIME;
    const tidePhase = band == null ? tidePhaseFor(date, resolvedStartTime) : timelinePhase(band);
    const planned: PlannedEntry[] = [];
    const folded: JohnnySceneRecord[] = [finalScene];
    let previous: JohnnySceneRecord | null = null;
    let budget = 300 - finalScene.width;
    let pending: JohnnySceneRecord | null = null;
    if (keyframe) {
        budget -= keyframe.width;
        folded.push(keyframe);
        pending = keyframe;
    }
    const place = (record: JohnnySceneRecord): void => {
        planned.push({ scene: record, walkFrom: previous });
        previous = record;
    };
    const pay = (record: JohnnySceneRecord): void => {
        budget -= record.width;
        folded.push(record);
    };
    const pickNext = (mask: number): JohnnySceneRecord | null =>
        pickRecord(
            mask,
            { storyDay, tidePhase, budget, layoutBits: accumulateIslandLayout(folded) },
            { random, storyRandom },
        );

    if (anchorScene) {
        place(anchorScene);
        pay(anchorScene);
    } else if ((finalScene.classBits & PickClass.FIRST) === 0) {
        if (
            pending &&
            (pending.classBits & PickClass.FIRST) !== 0 &&
            chance(random, storyRandom, 50, 'director-keyframe-first')
        ) {
            place(pending);
            pending = null;
        } else {
            const first = pickNext(PickClass.FIRST);
            if (first) {
                place(first);
                pay(first);
            }
        }
    } else {
        budget = 0;
    }
    while (budget !== 0 && planned.length < 298) {
        if (pending && chance(random, storyRandom, 5, 'director-keyframe-insert')) {
            place(pending);
            pending = null;
            continue;
        }
        const next = pickNext(PickClass.INTERMEDIATE);
        if (!next) break;
        const reps = next.classBits & PickClass.REPEAT ? fittingRepeatCount(next, budget, random, storyRandom) : 1;
        for (let placed = 0; placed < reps && planned.length < 298; placed++) {
            place(next);
            pay(next);
        }
    }
    planned.push({ scene: finalScene, walkFrom: previous });
    // The executable has folded every planned record's flags into the batch state
    // before the bake (FUN_1018_08b9 -> FUN_1010_1c41), ending first.
    const islandState = createIslandState(finalScene, storyDay, date, random, storyRandom, {
        startTime: resolvedStartTime,
        band,
        ...batchOptions(folded),
    });
    return { planned, islandState, startTime: resolvedStartTime };
};
