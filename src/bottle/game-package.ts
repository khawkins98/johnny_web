import type { DgdsGameBackgroundProfile } from '../dgds/scripting/runtime.ts';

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
    /** Other known-good packagings of the same floppy image, accepted like `expectedZipSha256`. */
    readonly alternateZipSha256?: readonly string[];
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

/**
 * Return the deduplicated list of top-level files required to boot and run a
 * Bottle game package (map, resource archive, and optional audio archive).
 */
export { getRequiredPackageFiles } from '../dgds/archive/validate-package.ts';

// Cohesive Bottle contracts live in their own modules; re-export them so the
// package definition stays the single import point for existing consumers.
export type { BottleMountTargets, BottleOverlayKind, BottleStorageAdapter, BottleTitleShell } from './mount-targets.ts';
export { createBottleSessionController, type BottleSessionController } from './session-controller.ts';
export {
    readTitleStoryDay,
    type SequenceActiveRef,
    type SequenceApi,
    type SequenceRunRequest,
    type SequenceSceneDescription,
    type SequenceSelection,
    type SequenceSnapshotItem,
    type SequenceStatus,
    type StorySequenceApi,
    type StorySequenceRunRequest,
    type StorySequenceSelection,
    type StorySequenceStatus,
} from './sequence-contract.ts';
