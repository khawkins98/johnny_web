/**
 * island-places.ts — the places on the story timeline's island map (issue #96).
 *
 * The map shows one painted object per kind of thing you can go and watch, not one per
 * gag: 51 markers read as noise, and the catalogue's own positions are where Johnny
 * stands when a gag begins (35 of 51 at two spots), not where the shark or the boat is.
 * So each everyday gag belongs to exactly one place, grouped by what the viewer sees.
 *
 * `x`, `y` and `width` are percentages of the map picture: the object's centre and its
 * width. They were placed by eye on the provisional artwork.
 */
import {
    everydayGagsByFamily,
    bandsFor,
    findRecord,
    gagFacts,
    storyScenes,
    type DescribedGag,
    type GagFactsResult,
    type GagRef,
} from './story-steps.ts';

export interface IslandPlaceSpec {
    readonly id: string;
    readonly name: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly gags: readonly GagRef[];
}

export interface IslandPlace extends Omit<IslandPlaceSpec, 'gags'> {
    readonly gags: GagFactsResult<GagRef>[];
}

export interface StoryTrailEntry {
    readonly scene: DescribedGag;
    readonly day: number | null;
    readonly x: number;
    readonly y: number;
}

const gags = (script: string, ...tags: number[]): GagRef[] =>
    tags.map((tagId) => Object.freeze({ script: `${script}.ADS`, tagId }));
const place = (
    id: string,
    name: string,
    x: number,
    y: number,
    width: number,
    list: readonly GagRef[],
): IslandPlaceSpec => Object.freeze({ id, name, x, y, width, gags: Object.freeze(list) });

export const ISLAND_PLACES: readonly IslandPlaceSpec[] = Object.freeze([
    // Roughly top to bottom. The map itself sorts them into reading order for the keyboard.
    place('canoe', "The natives' canoe", 10, 11, 11, gags('ACTIVITY', 5, 9)),
    // Everything that passes or calls: the telescope's boat, plane and helicopter, the tanker,
    // the plane that buzzes him, and the boat he swims out to (WALKSTUF 1).
    place('visitors', 'Visitors', 89, 17, 12, [...gags('VISITOR', 1, 3, 5), ...gags('WALKSTUF', 1)]),
    place('diving', 'The diving spot', 13, 29, 9.5, gags('ACTIVITY', 1, 4)),
    place('lilliput', 'Lilliput', 37, 42, 7.5, gags('BUILDING', 2, 4, 6)),
    place('leafbed', 'The leaf bed', 59, 43, 7.5, gags('BUILDING', 3)),
    place('summer', 'A hot summer day', 25, 47, 7.5, gags('MISCGAG', 1)),
    place('coconuts', 'The coconut palm', 77, 47, 6.5, gags('VISITOR', 4, 6, 7)),
    place('campfire', 'The campfire', 47, 51, 7.5, gags('BUILDING', 5, 7, 8, 9)),
    place('reading', 'The reading spot', 59, 61, 8, gags('ACTIVITY', 6, 7, 10, 12)),
    place('sandcastle', 'The sandcastle', 31, 64.5, 7.5, gags('BUILDING', 1)),
    place('jogging', 'The jogging track', 44, 67, 7, gags('WALKSTUF', 3)),
    place('fishing', 'The fishing spot', 71, 75, 8, gags('FISHING', 1, 2, 3, 4, 5, 6, 7, 8)),
    place('raft', 'Raft trips', 92, 74, 9.5, gags('WALKSTUF', 2)),
    place('bath', 'The bath', 34, 84, 9.5, gags('ACTIVITY', 8, 11)),
    place('shark', 'Shark waters', 9, 83, 11, gags('MISCGAG', 2)),
    place('bottle', 'Bottle beach', 58, 86.5, 8, gags('JOHNNY', 4, 5)),
]);

/** Where the eleven story-day markers sit: a gentle trail across the top of the sea. */
export const storyTrail = (): StoryTrailEntry[] =>
    storyScenes().map((scene, index) => ({
        scene,
        day: scene.keyDay,
        x: 22 + index * 5.6,
        y: 9.5 + Math.sin(index * 0.9) * 2.4,
    }));

/** Places with each gag's catalogue facts (windows, flags), ready for the map. */
export const islandPlaces = (): IslandPlace[] =>
    ISLAND_PLACES.map((entry) => ({
        ...entry,
        gags: entry.gags.filter(findRecord).map((gag) => gagFacts(gag)),
    }));

/** The place a gag belongs to, or null for story scenes and fillers. */
export const placeForGag = (gag: GagRef | null | undefined): IslandPlaceSpec | null =>
    gag
        ? (ISLAND_PLACES.find((entry) =>
              entry.gags.some((item) => item.script === gag.script && item.tagId === gag.tagId),
          ) ?? null)
        : null;

/** Whether anything at a place can play in `bandId` (any time when no band is given). */
export const placeOpenAt = (
    entry: {
        readonly gags: readonly (GagRef & {
            forceNight?: boolean;
            keyDay?: number | null;
            tideMin?: number | null;
            tideMax?: number | null;
        })[];
    },
    bandId: string | null | undefined,
): boolean => !bandId || entry.gags.some((gag) => bandsFor(gag).some((band) => band.id === bandId));

/** Every everyday gag key the catalogue has, for checking the table covers them all. */
export const everydayGagKeys = (): string[] =>
    everydayGagsByFamily().flatMap((group) => group.gags.map((gag) => gag.key));
