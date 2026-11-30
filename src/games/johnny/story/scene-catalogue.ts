export interface JohnnySceneRecord {
    readonly script: string;
    readonly tagId: number;
    readonly startSpot: number | null;
    readonly startHeading: number | null;
    readonly endSpot: number | null;
    readonly endHeading: number | null;
    readonly day: number;
    readonly flags: number;
    readonly tideMin: number;
    readonly tideMax: number;
    readonly width: number;
    readonly weight: number;
    readonly repeat: boolean;
    readonly forceLayout0: boolean;
    readonly forceNight: boolean;
    readonly wavesOff: boolean;
    readonly flagsD: number;
    readonly classBits: number;
}

export interface StorySceneDescription {
    readonly script: string;
    readonly tagId: number;
    readonly fixedDay: number | null;
    readonly final: boolean;
    readonly first: boolean;
    readonly action: 'solo-finale' | 'ending-finale' | 'starting-event';
}

export const SceneFlags = Object.freeze({
    FINAL: 0x01,
    FIRST: 0x02,
    ISLAND: 0x04,
    LEFT_ISLAND: 0x08,
    VARPOS_OK: 0x10,
    NORAFT: 0x40,
    HOLIDAY_NOK: 0x80,
    // POSE: a pure-engine "stand at spot facing heading" filler (binary adsId 0xFF,
    // no ADS). Rendered from the walk sprite sheet; see Chunk 2. The tide window
    // ([tideMin, tideMax)) replaces the old boolean LOWTIDE_OK from the binary.
    POSE: 0x100,
});

const F = SceneFlags;

/**
 * The picker's record classes: the low nibble of the catalogue's flagsB word
 * (`+0xb`), which FUN_1018_0d76 (1018:0d76) masks on. The batch planner
 * FUN_1018_08b9 asks for the ENDING class, then one FIRST-class record for the
 * opening slot, then INTERMEDIATE-class records until the budget is spent; REPEAT
 * marks the idle poses that run 1..6 times. KEYFRAME is the planner's own mask for
 * the 10%-gated pick among the current story day's records.
 */
export const PickClass = Object.freeze({
    FIRST: 0x01,
    INTERMEDIATE: 0x02,
    ENDING: 0x04,
    REPEAT: 0x08,
    KEYFRAME: 0x80,
});

// Pure-pose records have no ADS file; this sentinel marks their `script`.
const POSE = 'POSE';
const A = 0;
const B = 1;
const C = 2;
const D = 3;
const E = 4;
const G = 5;
const S = 0;
const SW = 1;
const W = 2;
const NW = 3;
const NE = 5;
const EAST = 6;
const SE = 7;

// Per-scene [width, weight] from the binary record (byte@0x07 walk-span width, byte@0x02
// selection weight). Width is spent from the 300-unit sequence budget; weight drives the
// intermediate-picker roulette. Pure poses are uniformly width 5 / weight 1 and repeat.
const SCENE_METRICS = new Map<string, readonly [number, number]>([
    ['ACTIVITY#8', [15, 30]],
    ['ACTIVITY#4', [10, 10]],
    ['ACTIVITY#1', [10, 10]],
    ['ACTIVITY#5', [50, 10]],
    ['ACTIVITY#7', [15, 10]],
    ['ACTIVITY#6', [25, 10]],
    ['ACTIVITY#10', [25, 10]],
    ['ACTIVITY#11', [30, 5]],
    ['ACTIVITY#12', [25, 10]],
    ['ACTIVITY#9', [20, 10]],
    ['BUILDING#1', [25, 10]],
    ['BUILDING#2', [60, 10]],
    ['BUILDING#5', [25, 10]],
    ['BUILDING#7', [10, 10]],
    ['BUILDING#9', [25, 10]],
    ['BUILDING#8', [10, 10]],
    ['BUILDING#3', [60, 10]],
    ['BUILDING#4', [105, 10]],
    ['BUILDING#6', [105, 10]],
    ['WALKSTUF#2', [15, 10]],
    ['WALKSTUF#3', [60, 10]],
    ['WALKSTUF#1', [60, 10]],
    ['VISITOR#4', [15, 10]],
    ['VISITOR#6', [10, 10]],
    ['VISITOR#7', [10, 10]],
    ['VISITOR#5', [60, 10]],
    ['VISITOR#1', [25, 15]],
    ['VISITOR#3', [105, 10]],
    ['MARY#2', [45, 10]],
    ['MARY#3', [60, 10]],
    ['MARY#1', [30, 10]],
    ['MARY#4', [35, 10]],
    ['MARY#5', [45, 10]],
    ['FISHING#1', [25, 10]],
    ['FISHING#2', [25, 10]],
    ['FISHING#7', [25, 10]],
    ['FISHING#8', [20, 10]],
    ['FISHING#3', [15, 10]],
    ['FISHING#6', [15, 10]],
    ['FISHING#4', [12, 10]],
    ['FISHING#5', [10, 10]],
    ['JOHNNY#4', [30, 15]],
    ['JOHNNY#5', [30, 15]],
    ['JOHNNY#2', [30, 10]],
    ['JOHNNY#3', [15, 10]],
    ['JOHNNY#6', [15, 10]],
    ['JOHNNY#1', [20, 10]],
    ['MISCGAG#2', [20, 10]],
    ['MISCGAG#1', [15, 10]],
    ['STAND#1', [15, 1]],
    ['STAND#2', [15, 1]],
    ['STAND#3', [15, 1]],
    ['STAND#4', [15, 1]],
    ['STAND#5', [15, 1]],
    ['STAND#6', [15, 1]],
    ['STAND#7', [15, 1]],
    ['STAND#8', [15, 1]],
    ['STAND#9', [15, 1]],
    ['STAND#10', [15, 1]],
    ['STAND#11', [15, 1]],
    ['STAND#12', [15, 1]],
    ['STAND#15', [15, 10]],
    ['STAND#16', [15, 10]],
    ['SUZY#1', [35, 10]],
    ['SUZY#2', [25, 10]],
]);

// Raw catalogue flagsB bit 0x0200 forces 30c2 = 0 (FUN_1010_1c41): the batch is
// baked at high tide, which also selects the wide island-position band 0.
// Kept as a semantic datum rather than folded into SceneFlags, whose bits are
// browser selection behavior rather than a copy of the executable record.
const FORCE_LAYOUT0 = new Set([
    'ACTIVITY#8',
    'WALKSTUF#2',
    'BUILDING#2',
    'MARY#2',
    'MARY#3',
    'MARY#4',
    'MARY#5',
    'ACTIVITY#1',
    'FISHING#5',
    'JOHNNY#4',
    'JOHNNY#5',
    'MISCGAG#2',
    'ACTIVITY#6',
    'ACTIVITY#11',
    'BUILDING#4',
    'BUILDING#6',
    'VISITOR#3',
]);

// Raw catalogue flagsB bit 0x0800 sets 30b4 = 1 (FUN_1010_1c41): the batch bakes
// NIGHT.SCR whatever the phase says (FUN_1010_0136 only draws a day ocean when
// `30b4 == 0 && 30ba < 12`). Only MARY#1 carries it; its window [12,16) is night anyway.
const FORCE_NIGHT = new Set(['MARY#1']);

// Raw catalogue flagsB bit 0x1000 sets 30b2 = 1 (FUN_1010_1c41): the bake draws the
// waves once, also into the background plate, and clears the wave timer
// (FUN_1010_0136 `2f40 = 0`; FUN_1010_040e skips the wave pass while 30b2 is set), so
// the ocean stands still for the whole batch. The gags that bake a sandcastle or a
// ship near the water line use it.
const WAVES_OFF = new Set(['BUILDING#2', 'BUILDING#4', 'BUILDING#6', 'MARY#1', 'VISITOR#3']);

// Raw catalogue word +0xd: the island layout word (binary FUN_1010_1c41). 0x10 pins
// the batch to fixed layout 1 (island layer 0 at 289/299), 0x20 to fixed layout 2
// (17/309); bits 1/2/4/8 restrict the random origin to the top-left, top-right,
// bottom-left or bottom-right quadrant of the band. Records absent here are 0.
const FLAGS_D = new Map<string, number>([
    ['BUILDING#2', 0x08],
    ['VISITOR#5', 0x01],
    ['MARY#2', 0x08],
    ['MARY#3', 0x08],
    ['MARY#1', 0x08],
    ['MARY#4', 0x08],
    ['MARY#5', 0x03],
    ['FISHING#3', 0x10],
    ['FISHING#6', 0x10],
    ['FISHING#4', 0x20],
    ['FISHING#5', 0x05],
    ['ACTIVITY#11', 0x0a],
    ['BUILDING#4', 0x08],
    ['BUILDING#6', 0x08],
    ['ACTIVITY#9', 0x10],
    ['VISITOR#1', 0x10],
    ['WALKSTUF#1', 0x10],
    ['VISITOR#3', 0x10],
]);

// The binary's flagsB low nibble (PickClass bits), asserted record for record by the
// catalogue oracle. Every common non-ending record is 0x03 (first slot or
// intermediate) except ACTIVITY#8, 0x01 (first slot only); endings are 0x04, or 0x05
// when they also play alone (F.FIRST: ACTIVITY#11, MARY#3/#5, SUZY, JOHNNY#6/#1);
// the idle poses are 0x0b.
const classBitsFor = (key: string, flags: number): number => {
    if (flags & F.POSE) return PickClass.FIRST | PickClass.INTERMEDIATE | PickClass.REPEAT;
    if (flags & F.FINAL) return PickClass.ENDING | (flags & F.FIRST ? PickClass.FIRST : 0);
    return key === 'ACTIVITY#8' ? PickClass.FIRST : PickClass.FIRST | PickClass.INTERMEDIATE;
};

// A scene record. `tideMin`/`tideMax` are the binary's tide-eligibility window
// [tideMin, tideMax) over the 16 tide phases (default [0,16) = any tide). `width`/`weight`
// come from SCENE_METRICS; `repeat` (binary flagsB & 0x08) marks the idle poses that may
// repeat 1..6x in a sequence; `classBits` is the flagsB low nibble the picker masks on.
const scene = (
    script: string,
    tagId: number,
    startSpot: number | null,
    startHeading: number | null,
    endSpot: number | null,
    endHeading: number | null,
    day: number,
    flags: number,
    tideMin = 0,
    tideMax = 16,
): JohnnySceneRecord => {
    const isPose = script === POSE;
    const key = `${script.replace('.ADS', '')}#${tagId}`;
    const [width, weight] = isPose ? ([5, 1] as const) : (SCENE_METRICS.get(key) ?? ([15, 10] as const));
    return Object.freeze({
        script,
        tagId,
        startSpot,
        startHeading,
        endSpot,
        endHeading,
        day,
        flags,
        tideMin,
        tideMax,
        width,
        weight,
        repeat: isPose,
        forceLayout0: FORCE_LAYOUT0.has(key),
        forceNight: FORCE_NIGHT.has(key),
        wavesOff: WAVES_OFF.has(key),
        flagsD: FLAGS_D.get(key) ?? 0,
        classBits: classBitsFor(key, flags),
    });
};

/**
 * Host catalogue reconstructed from the original executable behavior and
 * cross-checked against the decoded ADS tags. This metadata is not present in
 * RESOURCE.001; it determines which authored scene the host asks DGDS to run.
 */
export const JOHNNY_SCENES: readonly JohnnySceneRecord[] = Object.freeze([
    scene('ACTIVITY.ADS', 8, null, null, D, SE, 0, F.FIRST | F.ISLAND | F.VARPOS_OK, 0, 8),
    scene('BUILDING.ADS', 1, G, W, A, W, 0, F.ISLAND | F.VARPOS_OK),
    scene('WALKSTUF.ADS', 2, E, EAST, D, SE, 0, F.ISLAND | F.VARPOS_OK, 0, 12),
    scene('BUILDING.ADS', 2, G, W, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('VISITOR.ADS', 4, D, S, D, W, 0, F.ISLAND | F.VARPOS_OK),
    scene('VISITOR.ADS', 6, D, S, D, SW, 0, F.ISLAND | F.VARPOS_OK),
    scene('VISITOR.ADS', 7, D, S, D, SW, 0, F.ISLAND | F.VARPOS_OK),
    scene('VISITOR.ADS', 5, E, SW, null, null, 0, F.FINAL | F.ISLAND | F.LEFT_ISLAND | F.VARPOS_OK),
    scene('MARY.ADS', 2, E, EAST, null, null, 1, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('MARY.ADS', 3, G, SW, null, null, 4, F.FINAL | F.FIRST | F.ISLAND | F.VARPOS_OK, 8, 16),
    scene('MARY.ADS', 1, E, SW, null, null, 5, F.FINAL | F.ISLAND | F.VARPOS_OK, 12, 16),
    scene('MARY.ADS', 4, E, EAST, null, null, 7, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene(
        'MARY.ADS',
        5,
        null,
        null,
        null,
        null,
        8,
        F.FINAL | F.FIRST | F.ISLAND | F.LEFT_ISLAND | F.VARPOS_OK | F.NORAFT,
    ),
    scene('ACTIVITY.ADS', 4, E, SE, E, SE, 0, F.ISLAND | F.VARPOS_OK),
    scene('ACTIVITY.ADS', 1, E, SE, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('BUILDING.ADS', 5, D, W, D, EAST, 0, F.ISLAND | F.VARPOS_OK, 0, 12),
    scene('BUILDING.ADS', 7, D, W, D, EAST, 0, F.ISLAND | F.VARPOS_OK, 0, 12),
    scene('BUILDING.ADS', 9, D, W, D, EAST, 0, F.ISLAND | F.VARPOS_OK, 12, 16),
    scene('BUILDING.ADS', 8, D, W, D, EAST, 0, F.ISLAND | F.VARPOS_OK, 12, 16),
    scene('FISHING.ADS', 1, D, W, D, EAST, 0, F.ISLAND | F.VARPOS_OK),
    scene('FISHING.ADS', 2, D, W, D, EAST, 0, F.ISLAND | F.VARPOS_OK),
    scene('FISHING.ADS', 7, E, EAST, E, W, 0, F.ISLAND | F.LEFT_ISLAND | F.VARPOS_OK),
    scene('FISHING.ADS', 8, E, EAST, E, W, 0, F.ISLAND | F.LEFT_ISLAND | F.VARPOS_OK),
    scene('FISHING.ADS', 3, D, W, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('FISHING.ADS', 6, D, W, null, null, 0, F.FINAL | F.ISLAND),
    scene('FISHING.ADS', 4, E, EAST, null, null, 0, F.FINAL | F.ISLAND | F.LEFT_ISLAND),
    scene('FISHING.ADS', 5, E, EAST, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('JOHNNY.ADS', 4, E, SW, G, NE, 0, F.ISLAND | F.VARPOS_OK, 0, 12),
    scene('JOHNNY.ADS', 5, E, SW, G, NE, 0, F.ISLAND | F.VARPOS_OK, 0, 12),
    scene('WALKSTUF.ADS', 3, D, W, E, EAST, 0, F.ISLAND | F.VARPOS_OK),
    scene('MISCGAG.ADS', 2, D, W, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK, 0, 8),
    scene('ACTIVITY.ADS', 5, E, SW, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('MISCGAG.ADS', 1, D, EAST, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('ACTIVITY.ADS', 7, D, SW, G, S, 0, F.ISLAND | F.VARPOS_OK),
    scene('ACTIVITY.ADS', 6, D, SW, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('ACTIVITY.ADS', 10, D, SW, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('ACTIVITY.ADS', 11, null, null, null, null, 0, F.FINAL | F.FIRST | F.ISLAND | F.VARPOS_OK),
    scene('ACTIVITY.ADS', 12, D, SW, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 1, A, SW, A, SW, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 2, A, W, A, W, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 3, A, NW, A, NW, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 4, B, SW, B, SW, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 5, B, S, B, S, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 6, B, SE, B, SE, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 7, C, NE, C, NE, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 8, C, EAST, C, EAST, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 9, D, NW, D, NW, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 10, D, SE, D, SE, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 11, E, NW, E, NW, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 12, G, S, G, S, 0, F.ISLAND | F.VARPOS_OK),
    scene('BUILDING.ADS', 3, A, EAST, C, EAST, 0, F.ISLAND | F.VARPOS_OK),
    scene('BUILDING.ADS', 4, A, EAST, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK, 0, 12),
    scene('BUILDING.ADS', 6, A, EAST, null, null, 0, F.FINAL | F.ISLAND | F.VARPOS_OK, 12, 16),
    scene(POSE, 1, A, NW, A, NW, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, A, W, A, W, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, A, SW, A, SW, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, B, SW, B, SW, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, B, SE, B, SE, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, B, S, B, S, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, C, NE, C, NE, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, C, EAST, C, EAST, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, C, SE, C, SE, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, D, NE, D, NE, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, E, NW, E, NW, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, G, SW, G, SW, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, G, S, G, S, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    scene(POSE, 1, G, SE, G, SE, 0, F.ISLAND | F.VARPOS_OK | F.POSE),
    // Binary flagsB=0x3 (intermediate/first-intermediate, no 0x4 ending bit) -- the day-2
    // keyframe plays as an intermediate, NOT a finale (matches JOHNNY#3, same 0x3 class).
    // The old table mis-flagged it FINAL; day 2's finale comes from the general ending pool.
    scene('JOHNNY.ADS', 2, E, SW, G, NE, 2, F.ISLAND | F.VARPOS_OK),
    scene('SUZY.ADS', 1, null, null, null, null, 3, F.FINAL | F.FIRST),
    scene('JOHNNY.ADS', 3, E, SW, G, NE, 6, F.ISLAND | F.VARPOS_OK),
    scene('SUZY.ADS', 2, null, null, null, null, 9, F.FINAL | F.FIRST, 12, 16),
    scene('JOHNNY.ADS', 6, null, null, null, null, 10, F.FINAL | F.FIRST, 12, 16),
    scene('JOHNNY.ADS', 1, null, null, null, null, 11, F.FINAL | F.FIRST, 12, 16),
    scene('STAND.ADS', 15, A, S, A, S, 0, F.ISLAND | F.VARPOS_OK),
    scene('STAND.ADS', 16, C, S, C, S, 0, F.ISLAND | F.VARPOS_OK),
    scene('ACTIVITY.ADS', 9, E, EAST, null, null, 0, F.FINAL | F.ISLAND, 0, 12),
    scene('VISITOR.ADS', 1, A, S, A, S, 0, F.ISLAND),
    scene('WALKSTUF.ADS', 1, A, NE, null, null, 0, F.FINAL | F.ISLAND),
    scene('VISITOR.ADS', 3, B, NE, null, null, 0, F.FINAL | F.ISLAND | F.HOLIDAY_NOK),
]);

export const hasAll = (flags: number, required: number): boolean => (flags & required) === required;

export const findScene = (script: string, tagId: number | string): JohnnySceneRecord | undefined =>
    JOHNNY_SCENES.find((candidate) => candidate.script === script && candidate.tagId === Number(tagId));

export const describeScene = (script: string, tagId: number | string): StorySceneDescription | null => {
    const selected = findScene(script, tagId);
    if (!selected) return null;
    const final = hasAll(selected.flags, F.FINAL);
    const first = hasAll(selected.flags, F.FIRST);
    return Object.freeze({
        script: selected.script,
        tagId: selected.tagId,
        fixedDay: selected.day || null,
        final,
        first,
        action: final ? (first ? 'solo-finale' : 'ending-finale') : 'starting-event',
    });
};
