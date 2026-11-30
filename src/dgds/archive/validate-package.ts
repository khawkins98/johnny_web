import { validateRiffSampleArchive } from '../audio-samples.ts';
import { isSupportedResourceType, loadResourceEntry, loadResources, type LoadedResource } from '../resource.ts';
import { isPlayableAdsResource } from '../resources/ads.ts';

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
}

/**
 * Return the deduplicated list of top-level files required to boot and validate a
 * DGDS game package (map, resource archive, and optional audio archive).
 */
export const getRequiredPackageFiles = (spec: PackageValidationSpec): readonly string[] => {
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
    const { onProgress } = hooks;

    const missingFiles = getRequiredPackageFiles(spec).filter((name) => !outputs[name]);
    if (missingFiles.length > 0) {
        throw new Error(`Invalid game data: missing required file(s): ${missingFiles.join(', ')}.`);
    }

    const mapBuf = outputs[spec.resources.map]!;
    const arcBuf = outputs[spec.resources.archive]!;

    onProgress?.('Validating game data...');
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
        throw new Error(`Invalid game data: missing archive entry ${spec.resources.archive} in ${spec.resources.map}.`);
    }

    // Decode every supported entry once and validate configured intro/activity assets in the same pass.
    let introFound = false;
    let introLoaded: LoadedResource | undefined;
    let activityFound = false;
    let activityLoaded: LoadedResource | undefined;
    for (const entry of archive.entries) {
        const isIntro = Boolean(spec.resources.intro && !introFound && entry.name === spec.resources.intro);
        const isActivity = Boolean(spec.resources.activity && !activityFound && entry.name === spec.resources.activity);
        if (isIntro) introFound = true;
        if (isActivity) activityFound = true;
        if (!isSupportedResourceType(entry.type)) {
            if (isIntro || isActivity) {
                throw new Error(`Invalid game data: ${entry.name} has unsupported resource type ${entry.type}.`);
            }
            continue;
        }
        let loaded: LoadedResource;
        try {
            loaded = loadResourceEntry(entry);
        } catch (err) {
            throw new Error(
                `Corrupted game resource ${entry.name}: ${err instanceof Error ? err.message : String(err)}`,
                { cause: err },
            );
        }
        if (isIntro) introLoaded = loaded;
        if (isActivity) activityLoaded = loaded;
    }

    if (spec.resources.intro) {
        const firstImage = introLoaded && 'images' in introLoaded ? introLoaded.images[0] : undefined;
        if (!firstImage || firstImage.width <= 0 || firstImage.height <= 0) {
            throw new Error(`Invalid game data: missing or empty ${spec.resources.intro}.`);
        }
    }

    if (spec.resources.activity) {
        if (!activityFound) {
            throw new Error(`Invalid game data: missing ${spec.resources.activity}.`);
        }
        if (!isPlayableAdsResource(activityLoaded)) {
            throw new Error(`Invalid game data: ${spec.resources.activity} is not a valid ADS activity script.`);
        }
    }

    if (spec.audio?.archive) {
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
