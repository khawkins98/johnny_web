/**
 * story-steps.ts — the data behind the story timeline: the 11 story scenes,
 * the everyday gags by kind, and the times of day each can play at.
 *
 * Pure functions over the host catalogue (JOHNNY_SCENES). Day locks and
 * story-clock windows decide which gags the game can choose; this module
 * answers "on day D at this time, which gags can appear?" in the same terms
 * the picker uses.
 */
import { JOHNNY_SCENES, SceneFlags, TIDE_PHASES, type JohnnySceneRecord } from './story-controller.ts';

export interface TideBand {
    readonly id: 'early' | 'late' | 'night';
    readonly label: string;
    readonly min: number;
    readonly max: number;
}

export interface GagRef {
    readonly script: string;
    readonly tagId: number;
}

export interface DescribedGag extends GagRef {
    readonly key: string;
    readonly final: boolean;
    readonly first: boolean;
    readonly keyDay: number | null;
    readonly weight: number;
    readonly tideMin: number;
    readonly tideMax: number;
    readonly forceNight: boolean;
    readonly offIsland: boolean;
}

export type GagFactsResult<T extends GagRef = GagRef> = T | (T & DescribedGag);

export interface GagFamilyGroup {
    readonly id: string;
    readonly label: string;
    readonly gags: DescribedGag[];
}

export interface VisitGagInput {
    readonly script: string;
    readonly tagId: number;
    readonly index?: number;
    readonly sequence?: { readonly index?: number };
}

export interface VisitStep {
    readonly script: string;
    readonly tagId: number;
    readonly index: number;
    readonly role: 'seen' | 'live' | 'planned';
    readonly key: string;
    readonly filler: boolean;
    repeat: number;
}

/**
 * The story clock in three bands rather than 16 phases. The catalogue calls
 * these "tide" windows (tideMin/tideMax), but in the original the phase is a
 * half-hour clock counted from StartTime that repeats every 8 hours, and
 * phases 12+ bake the night sky. The beach's high/low tide is a separate
 * per-batch coin flip (story-controller createIslandState), so the bands are
 * named for the time of day. Every window starts and ends on phase 0, 8, 12 or
 * 16, so these bands are exact: a gag can appear for a whole band or not at all.
 */
export const TIDE_BANDS: readonly TideBand[] = Object.freeze([
    Object.freeze({ id: 'early', label: 'Early day', min: 0, max: 8 }),
    Object.freeze({ id: 'late', label: 'Late day', min: 8, max: 12 }),
    Object.freeze({ id: 'night', label: 'Night', min: 12, max: TIDE_PHASES }),
]);

export const bandForPhase = (phase: number | null | undefined): TideBand | null =>
    phase == null ? null : (TIDE_BANDS.find((band) => phase >= band.min && phase < band.max) ?? null);

export const bandById = (id: string | null | undefined): TideBand | null =>
    TIDE_BANDS.find((band) => band.id === id) ?? null;

const keyOf = ({ script, tagId }: GagRef): string => `${script}:${tagId}`;
// POSE and STAND.ADS records are idle fillers between gags, not gags people look for.
const isFiller = (record: Pick<JohnnySceneRecord, 'script'>): boolean =>
    record.script === 'POSE' || record.script === 'STAND.ADS';

export const findRecord = ({ script, tagId }: GagRef): JohnnySceneRecord | null =>
    JOHNNY_SCENES.find((record) => record.script === script && record.tagId === tagId) ?? null;

/** The key scene that unlocks a story day, if it has one. */
export const keySceneFor = (day: number): JohnnySceneRecord | null =>
    day > 0 ? (JOHNNY_SCENES.find((record) => record.day === day) ?? null) : null;

const coversBand = (record: Pick<JohnnySceneRecord, 'tideMin' | 'tideMax'>, band: TideBand): boolean =>
    record.tideMin <= band.min && band.max <= record.tideMax;

/** Story-clock window [min, max) over 16 phases as words, in the bands above. */
export function describeTideWindow(min: number, max: number): string {
    if (min === 0 && max === TIDE_PHASES) return 'Any time';
    if (min === 0 && max === 12) return 'Daytime only';
    const names = TIDE_BANDS.filter((band) => min <= band.min && band.max <= max).map((band) =>
        band.label.toLowerCase(),
    );
    return names.length ? `${names.join(' or ')} only`.replace(/^./, (c) => c.toUpperCase()) : 'Any time';
}

/**
 * When a gag can play, in words. A key scene is reached only through the game's
 * 10% keyframe gate, which looks at the story day and ignores the clock window
 * (story-controller isStoryEligible), so its window is not what decides.
 */
export function describeWhenItPlays(gag: {
    keyDay?: number | null;
    tideMin?: number | null;
    tideMax?: number | null;
}): string {
    if (gag.keyDay) return `Any time of day on day ${gag.keyDay}, in about 1 visit in 10`;
    return gag.tideMin != null && gag.tideMax != null ? describeTideWindow(gag.tideMin, gag.tideMax) : 'Any time';
}

const describeRecord = (record: JohnnySceneRecord): DescribedGag => ({
    key: keyOf(record),
    script: record.script,
    tagId: record.tagId,
    final: Boolean(record.flags & SceneFlags.FINAL),
    // An ending that can also be a whole visit on its own (binary flagsB & 1).
    first: Boolean(record.flags & SceneFlags.FIRST),
    keyDay: record.day || null,
    weight: record.weight,
    tideMin: record.tideMin,
    tideMax: record.tideMax,
    // The scene bakes the night sky whatever the clock says (binary flagsB & 0x800).
    forceNight: Boolean(record.forceNight),
    // The scene is set away from the island, so no island sky is drawn at all.
    offIsland: !(record.flags & SceneFlags.ISLAND),
});

/** Catalogue facts for a gag reference ({script, tagId}); the reference itself if unknown. */
export const gagFacts = <T extends GagRef>(gag: T): GagFactsResult<T> => {
    const record = findRecord(gag);
    return record ? { ...gag, ...describeRecord(record) } : { ...gag };
};

/**
 * Gags the game can choose on `day` in time band `band`: the day's key scene first,
 * then common gags by selection weight (heaviest first). This is the controller's
 * eligibility (isStoryEligible) by band: a common gag needs its window to cover
 * the band; the key scene comes through the keyframe gate, which ignores the
 * clock, so it is listed in every band on its day.
 */
export function gagsFor(day: number, band: TideBand): DescribedGag[] {
    const seen = new Set<string>();
    const gags: DescribedGag[] = [];
    for (const record of JOHNNY_SCENES) {
        if (isFiller(record)) continue;
        if (record.day !== 0 ? record.day !== day : !coversBand(record, band)) continue;
        const key = keyOf(record);
        if (seen.has(key)) continue;
        seen.add(key);
        gags.push(describeRecord(record));
    }
    return gags.sort((a, b) => Number(Boolean(b.keyDay)) - Number(Boolean(a.keyDay)) || b.weight - a.weight);
}

/** The 11 story scenes in day order: each day's key scene. */
export function storyScenes(): DescribedGag[] {
    const scenes: DescribedGag[] = [];
    for (let day = 1; day <= 11; day++) {
        const record = keySceneFor(day);
        if (record) scenes.push(describeRecord(record));
    }
    return scenes;
}

/**
 * Everyday gags (those not locked to a story day) in the groups people look for. The groups
 * are the original's own script files under plainer names; within a group, likeliest first.
 */
export const GAG_FAMILIES = Object.freeze([
    Object.freeze({ id: 'FISHING', label: 'Fishing' }),
    Object.freeze({ id: 'ACTIVITY', label: 'Around the island' }),
    Object.freeze({ id: 'BUILDING', label: 'Camp life' }),
    Object.freeze({ id: 'VISITOR', label: 'Visitors and coconuts' }),
    Object.freeze({ id: 'WALKSTUF', label: 'Out and about' }),
    Object.freeze({ id: 'JOHNNY', label: 'Bottles' }),
    Object.freeze({ id: 'MISCGAG', label: 'Odds and ends' }),
] as const);

export function everydayGagsByFamily(): GagFamilyGroup[] {
    const seen = new Set<string>();
    const groups = new Map<string, GagFamilyGroup>(GAG_FAMILIES.map((family) => [family.id, { ...family, gags: [] }]));
    for (const record of JOHNNY_SCENES) {
        if (isFiller(record) || record.day !== 0) continue;
        const key = keyOf(record);
        if (seen.has(key)) continue;
        seen.add(key);
        const id = record.script.replace(/\.ADS$/, '');
        const group = groups.get(id) ?? groups.get('MISCGAG');
        if (group) group.gags.push(describeRecord(record));
    }
    return [...groups.values()]
        .filter((group) => group.gags.length)
        .map((group) => ({ ...group, gags: group.gags.sort((a, b) => b.weight - a.weight) }));
}

export interface GagTimingFields {
    readonly script?: string;
    readonly tagId?: number;
    readonly forceNight?: boolean;
    readonly keyDay?: number | null;
    readonly tideMin?: number | null;
    readonly tideMax?: number | null;
}

/**
 * The time bands worth offering for a gag, matching what the player will then see: a scene
 * that forces night only ever shows night; a story scene ignores its clock window; any other
 * gag needs its window to cover the band.
 */
export const bandsFor = (gag: GagTimingFields | null | undefined): TideBand[] =>
    gag?.forceNight
        ? TIDE_BANDS.filter((band) => band.id === 'night')
        : gag?.keyDay || gag?.tideMin == null || gag?.tideMax == null
          ? [...TIDE_BANDS]
          : TIDE_BANDS.filter((band) => gag.tideMin! <= band.min && band.max <= gag.tideMax!);

/** The band to use for `gag`: the wanted one if it can play then, else the time now, else its first. */
export const bandForGag = (
    gag: GagTimingFields | null | undefined,
    wanted: string | null | undefined,
    now: string | null = null,
): TideBand['id'] => {
    const allowed = bandsFor(gag);
    return (
        (allowed.find((band) => band.id === wanted) ?? allowed.find((band) => band.id === now) ?? allowed[0])?.id ??
        'early'
    );
};

/** A short label for a gag that cannot play at every time of day, else ''. */
export const restrictionLabel = (gag: GagTimingFields | null | undefined): string =>
    gag?.keyDay || gag?.tideMin == null || gag?.tideMax == null || (gag.tideMin === 0 && gag.tideMax === TIDE_PHASES)
        ? ''
        : describeTideWindow(gag.tideMin, gag.tideMax);

/** How many gags each time band allows on `day`, keyed by band id. */
export const gagCountsByBand = (day: number): Record<string, number> =>
    Object.fromEntries(TIDE_BANDS.map((band) => [band.id, gagsFor(day, band).length]));

/**
 * The live visit in order: played, live, then planned gags. Back-to-back idle
 * poses fold into one entry with a count so the strip shows the visit's shape.
 */
export function visitSequence({
    seen = [],
    active = null,
    current = 0,
    planned = [],
}: {
    seen?: readonly VisitGagInput[];
    active?: VisitGagInput | null;
    current?: number;
    planned?: readonly VisitGagInput[];
}): VisitStep[] {
    const raw: Array<{ script: string; tagId: number; index: number; role: 'seen' | 'live' | 'planned' }> = [
        ...seen
            .filter((gag) => gag.index != null && gag.index < current)
            .map((gag) => ({ script: gag.script, tagId: gag.tagId, index: gag.index!, role: 'seen' as const })),
        ...(active ? [{ script: active.script, tagId: active.tagId, index: current, role: 'live' as const }] : []),
        ...planned.map((gag, offset) => ({
            script: gag.script,
            tagId: gag.tagId,
            index: gag.index ?? gag.sequence?.index ?? current + offset + 1,
            role: 'planned' as const,
        })),
    ];
    const visit: VisitStep[] = [];
    for (const gag of raw) {
        const filler = gag.script === 'POSE' || gag.script === 'STAND.ADS';
        const previous = visit.at(-1);
        if (previous && filler && previous.filler && previous.role === gag.role) {
            previous.repeat++;
            continue;
        }
        visit.push({ ...gag, key: keyOf(gag), filler, repeat: 1 });
    }
    return visit;
}
