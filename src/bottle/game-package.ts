import type { ChildScenePreviewRoute } from '../dgds/hosts/preview-route-stepper.ts';
import type { DgdsGameBackgroundProfile, PreviewRouteStep } from '../dgds/scripting/runtime.ts';

const deepFreeze = <T>(value: T): T => {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
    return value;
};

export function requireStringField(
    value: unknown,
    path: string,
    subject = 'Bottle game package',
): asserts value is string {
    if (typeof value !== 'string' || value.length === 0) {
        throw new TypeError(`${subject} requires ${path}`);
    }
}

interface GameArchiveCompressedEntry {
    readonly archiveName: string;
    readonly outputName: string;
}

interface GameArchiveInstallSpec {
    readonly expectedZipSha256?: string;
    readonly expectedOutputSha256?: Readonly<Record<string, string>>;
    readonly rawEntries?: readonly string[];
    readonly compressedEntries?: readonly GameArchiveCompressedEntry[];
}

interface GameResourcesSpec {
    readonly map: string;
    readonly archive: string;
    readonly intro?: string;
    readonly activity?: string;
    readonly aliases?: Readonly<Record<string, string>>;
    readonly archiveSpec?: GameArchiveInstallSpec;
    readonly storageDbName?: string;
}

interface GameAudioSpec {
    readonly archive: string;
    readonly sampleOffsets: readonly number[];
    readonly baseRate?: number;
}

interface GameDebugSpec {
    readonly dayCount?: number;
    readonly scriptExtensions?: readonly string[];
}

export interface GamePackageDefinition {
    readonly id: string;
    readonly title: string;
    readonly version: string;
    readonly resources: GameResourcesSpec;
    readonly background?: DgdsGameBackgroundProfile;
    readonly audio?: GameAudioSpec;
    readonly debug?: GameDebugSpec;
}

export interface BottleStorageAdapter {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
    removeItem?: (key: string) => void;
}

export type BottleOverlayKind = 'none' | 'title' | 'data-error';

interface BottleTitleShell {
    readonly onOverlayChange?: (overlay: BottleOverlayKind) => void;
    readonly onPlaybackChange?: (playing: boolean) => void;
}

export interface BottleMountTargets {
    readonly mainCanvas: HTMLCanvasElement;
    readonly canvas: HTMLCanvasElement;
    readonly startOverlay?: HTMLElement | null;
    readonly titlePicture?: HTMLCanvasElement | null;
    readonly startPlayButton?: HTMLElement | null;
    readonly startPictureButton?: HTMLElement | null;
    readonly startHelpButton?: HTMLElement | null;
    readonly startHelp?: HTMLElement | null;
    readonly startSettingsButton?: HTMLElement | null;
    readonly dataErrorOverlay?: HTMLElement | null;
    readonly dataErrorCard?: HTMLElement | null;
    readonly dataErrorDetail?: HTMLElement | null;
    readonly dataErrorInstruction?: HTMLElement | null;
    readonly uploadInstruction?: HTMLElement | null;
    readonly filePicker?: HTMLInputElement | null;
    readonly titleShell?: BottleTitleShell | null;
    readonly onOverlayChange?: (overlay: BottleOverlayKind) => void;
    readonly onPlaybackChange?: (playing: boolean) => void;
    readonly onStartReady?: (start: () => void) => void;
    readonly onStageHashChange?: (hash: string) => void;
    readonly initialStageHash?: string;
    readonly storage?: BottleStorageAdapter | null;
    readonly isSoundEnabled?: () => boolean;
}

export interface BottleSessionController<TSelection = StorySequenceSelection> {
    setNextSelectionOverride: (selection: TSelection | null) => void;
    takeNextSelectionOverride: () => TSelection | null;
    stopRuntime: (reason?: string) => boolean;
    destroy: () => void;
}

export const createBottleSessionController = <TSelection = StorySequenceSelection>({
    stopRuntime = () => false,
}: {
    stopRuntime?: (reason?: string) => boolean;
} = {}): BottleSessionController<TSelection> => {
    let nextSelectionOverride: TSelection | null = null;
    let destroyed = false;

    return {
        setNextSelectionOverride(selection) {
            if (destroyed) return;
            nextSelectionOverride = selection;
        },
        takeNextSelectionOverride() {
            const selection = nextSelectionOverride;
            nextSelectionOverride = null;
            return selection;
        },
        stopRuntime(reason) {
            if (destroyed) return false;
            return stopRuntime(reason);
        },
        destroy() {
            destroyed = true;
            nextSelectionOverride = null;
        },
    };
};

interface StorySequenceActiveRef {
    readonly script: string;
    readonly tagId: number;
}

interface StorySequenceTitleState {
    readonly storyDay?: number;
    readonly band?: string | null;
    readonly lowTide?: boolean;
    readonly night?: boolean;
    readonly tidePhase?: number;
    readonly startTime?: number;
    readonly island?: boolean;
    readonly forceNight?: boolean;
    readonly forceHighTide?: boolean;
}

export interface StorySequenceSelection {
    readonly script?: string;
    readonly tagId?: number | null;
    readonly preview?: boolean;
    readonly titleState?: StorySequenceTitleState | Record<string, unknown> | null;
    readonly previewRoute?: ChildScenePreviewRoute;
    readonly walk?: object | null;
    readonly pose?: object | null;
    readonly sequenceEnd?: boolean;
    readonly transition?: number | null;
}

interface StorySequenceSnapshotItem extends StorySequenceSelection {
    readonly script: string;
    readonly tagId: number;
    readonly sequence?: { readonly index?: number };
}

export interface StorySequenceStatus {
    readonly storyDay: number;
    readonly band?: string | null;
    readonly lowTide?: boolean;
    readonly night?: boolean;
    readonly tidePhase?: number;
    readonly startTime?: number;
    readonly island?: boolean;
    readonly forceNight?: boolean;
    readonly forceHighTide?: boolean;
    readonly preview?: boolean;
    readonly active?: StorySequenceActiveRef | null;
    readonly next?: StorySequenceActiveRef | null;
    readonly final?: StorySequenceActiveRef | null;
    readonly anchor?: StorySequenceActiveRef | null;
    readonly current?: number;
    readonly total?: number;
    readonly remaining?: number;
    readonly resume?: StorySequenceStatus | null;
}

interface StorySequenceSceneDescription {
    readonly script?: string;
    readonly tagId?: number;
    readonly fixedDay?: number | null;
    readonly final?: boolean;
    readonly first?: boolean;
    readonly action?: string;
}

export interface StorySequenceRunRequest {
    mode: 'live' | 'preview' | 'preview-child' | 'sequence';
    script?: string;
    tagId?: number;
    storyDay?: number;
    band?: string | null;
    slot?: number;
    childTag?: number;
    route?: readonly PreviewRouteStep[];
}

export interface StorySequenceApi {
    preview: (
        script: string,
        tagId: number,
        options?: { storyDay?: number; band?: string | null },
    ) => StorySequenceSelection;
    planFrom: (script: string, tagId: number, options?: { storyDay?: number; band?: string | null }) => unknown;
    returnToLive?: () => void;
    clearRun?: () => void;
    holdPlace?: (reason: string) => void;
    keepVisit?: (visit?: { storyDay?: number; band?: string | null; preview?: boolean }) => void;
    status?: () => StorySequenceStatus | null;
    subscribeStatus?: (listener: (status: StorySequenceStatus | null) => void) => (() => void) | void;
    describe?: (script: string, tagId: number) => StorySequenceSceneDescription | null;
    getStoryDay?: () => number;
    getStartTime?: () => number | null;
    setStoryDay?: (day: number) => number;
    advanceStoryDay?: () => number;
    resetStory?: () => number;
    snapshot?: () => readonly StorySequenceSnapshotItem[];
    startRun?: (request: StorySequenceRunRequest) => unknown;
    canKeep?: (status: StorySequenceStatus) => boolean;
}

/**
 * Validate and freeze the title/version knowledge supplied to Bottle DGDS.
 *
 * The base contract contains identity and archive discovery only. Individual
 * hosts validate optional capabilities such as presentation entry points,
 * background metadata, audio catalogues, or interaction models.
 */
export const defineGamePackage = <T extends GamePackageDefinition>(definition: T): Readonly<T> => {
    if (!definition || typeof definition !== 'object') {
        throw new TypeError('Bottle game package must be an object');
    }

    requireStringField(definition.id, 'id');
    requireStringField(definition.title, 'title');
    requireStringField(definition.version, 'version');
    requireStringField(definition.resources?.map, 'resources.map');
    requireStringField(definition.resources?.archive, 'resources.archive');
    return deepFreeze(definition);
};

export const abortReason = (signal?: AbortSignal): unknown =>
    signal?.reason ?? new DOMException('Aborted', 'AbortError');

export const readTitleStoryDay = (titleState: unknown): number | undefined =>
    titleState &&
    typeof titleState === 'object' &&
    'storyDay' in titleState &&
    typeof (titleState as { storyDay?: unknown }).storyDay === 'number'
        ? (titleState as { storyDay: number }).storyDay
        : undefined;

/**
 * Return the deduplicated list of top-level files required to boot and run a
 * Bottle game package (map, resource archive, and optional audio archive).
 */
export const getRequiredPackageFiles = (game: GamePackageDefinition): readonly string[] => {
    const files: string[] = [];
    for (const candidate of [game.resources.map, game.resources.archive, game.audio?.archive]) {
        if (candidate && !files.includes(candidate)) {
            files.push(candidate);
        }
    }
    return files;
};
