import { validateRiffSampleArchive } from '../audio-samples.ts';
import { isSupportedResourceType, loadResourceEntry, loadResources } from '../resource.ts';

export interface PackageValidationSpec {
    readonly resources: {
        readonly map: string;
        readonly archive: string;
        readonly intro?: string;
        readonly activity?: string;
    };
    readonly audio?: {
        readonly archive: string;
        readonly sampleOffsets: readonly number[];
    };
}

export interface ValidatePackageHooks {
    readonly onProgress?: (stage: string) => void;
    readonly signal?: AbortSignal;
    readonly getAbortError?: (signal: AbortSignal) => unknown;
}

const getRequiredFiles = (spec: PackageValidationSpec): readonly string[] => {
    const files: string[] = [];
    for (const candidate of [spec.resources.map, spec.resources.archive, spec.audio?.archive]) {
        if (candidate && !files.includes(candidate)) {
            files.push(candidate);
        }
    }
    return files;
};

/**
 * Validate extracted package files before persisting them to disk or IndexedDB.
 * Decodes every supported DGDS resource entry, verifies configured intro/activity
 * assets, and bounds-checks the RIFF sample bank.
 */
export const validateExtractedPackageData = (
    outputs: Record<string, ArrayBuffer>,
    spec: PackageValidationSpec,
    hooks: ValidatePackageHooks = {},
): void => {
    const { onProgress, signal, getAbortError } = hooks;
    const checkAborted = (): void => {
        if (!signal?.aborted) return;
        throw getAbortError ? getAbortError(signal) : (signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };

    checkAborted();
    const missingFiles = getRequiredFiles(spec).filter((name) => !outputs[name]);
    if (missingFiles.length > 0) {
        throw new Error(`Invalid game data: missing required file(s): ${missingFiles.join(', ')}.`);
    }

    const mapBuf = outputs[spec.resources.map]!;
    const arcBuf = outputs[spec.resources.archive]!;

    onProgress?.('Validating game data...');
    if (spec.resources.map !== spec.resources.archive) {
        let resIndex;
        try {
            resIndex = loadResources(mapBuf, arcBuf);
        } catch (err) {
            throw new Error(`Could not validate game data: ${err instanceof Error ? err.message : String(err)}`, {
                cause: err,
            });
        }

        const archive = resIndex.getResource(spec.resources.archive);
        if (!archive) {
            throw new Error(
                `Invalid game data: missing archive entry ${spec.resources.archive} in ${spec.resources.map}.`,
            );
        }

        // Decode every supported entry up front so corrupt game resources never get committed.
        for (const entry of archive.entries) {
            checkAborted();
            if (!isSupportedResourceType(entry.type)) continue;
            try {
                loadResourceEntry(entry);
            } catch (err) {
                throw new Error(
                    `Corrupted game resource ${entry.name}: ${err instanceof Error ? err.message : String(err)}`,
                    { cause: err },
                );
            }
        }

        if (spec.resources.intro) {
            const intro = archive.loadEntry(spec.resources.intro);
            const firstImage = intro && 'images' in intro ? intro.images[0] : undefined;
            if (!firstImage || firstImage.width <= 0 || firstImage.height <= 0) {
                throw new Error(`Invalid game data: missing or empty ${spec.resources.intro}.`);
            }
        }

        if (spec.resources.activity) {
            const activityEntry = archive.getEntry(spec.resources.activity);
            if (!activityEntry) {
                throw new Error(`Invalid game data: missing ${spec.resources.activity}.`);
            }
            if (isSupportedResourceType(activityEntry.type) && !archive.loadEntry(spec.resources.activity)) {
                throw new Error(`Invalid game data: could not load ${spec.resources.activity}.`);
            }
        }
    }

    if (spec.audio?.archive) {
        checkAborted();
        try {
            validateRiffSampleArchive(outputs[spec.audio.archive]!, spec.audio.sampleOffsets, spec.audio.archive);
        } catch (err) {
            throw new Error(
                `Corrupted audio archive ${spec.audio.archive}: ${err instanceof Error ? err.message : String(err)}`,
                { cause: err },
            );
        }
    }
};
