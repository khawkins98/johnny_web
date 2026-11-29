import { extractTscompArchive, type TscompArchiveSpec } from '../dgds/archive/tscomp.ts';
import { validateRiffSampleArchive } from '../dgds/audio-samples.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import { isSupportedResourceType, loadResourceEntry, loadResources } from '../dgds/resource.ts';
import type { GamePackageDefinition } from './game-package.ts';
import { resolvePackageDbName, saveFiles } from './idb.ts';

interface ExtractArchiveOptions {
    buffer: ArrayBuffer | ArrayBufferView;
    filename: string;
    game: GamePackageDefinition;
    onProgress?: (stage: string) => void;
    dbName?: string;
    signal?: AbortSignal;
}

const abortReason = (signal?: AbortSignal): unknown => signal?.reason ?? new DOMException('Aborted', 'AbortError');

export const buildArchiveSpec = (game: GamePackageDefinition): TscompArchiveSpec => {
    const install = game.resources.archiveSpec;
    if (install) {
        return {
            ...(install.expectedZipSha256 ? { expectedZipSha256: install.expectedZipSha256 } : {}),
            ...(install.expectedOutputSha256 ? { expectedOutputSha256: install.expectedOutputSha256 } : {}),
            strictHash: false,
            rawEntries: install.rawEntries ? [...install.rawEntries] : [],
            compressedEntries: install.compressedEntries ? [...install.compressedEntries] : [],
        };
    }

    const rawEntries = [game.resources.map, game.resources.archive];
    if (game.audio?.archive && !rawEntries.includes(game.audio.archive)) {
        rawEntries.push(game.audio.archive);
    }
    return {
        strictHash: false,
        rawEntries,
        compressedEntries: [],
    };
};

const validateExtractedArchive = (
    outputs: Record<string, ArrayBuffer>,
    game: GamePackageDefinition,
    onProgress?: (stage: string) => void,
    signal?: AbortSignal,
): void => {
    const mapBuf = outputs[game.resources.map];
    const arcBuf = outputs[game.resources.archive];
    if (!mapBuf || !arcBuf || game.resources.map === game.resources.archive) return;

    onProgress?.('Validating game data...');
    let resIndex;
    try {
        resIndex = loadResources(mapBuf, arcBuf);
    } catch (err) {
        throw new Error(`Could not validate game data: ${err instanceof Error ? err.message : String(err)}`, {
            cause: err,
        });
    }

    const archive = resIndex.getResource(game.resources.archive);
    if (!archive) {
        throw new Error(`Invalid game data: missing archive entry ${game.resources.archive} in ${game.resources.map}.`);
    }

    for (const entry of archive.entries) {
        if (signal?.aborted) throw abortReason(signal);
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

    if (game.resources.intro) {
        const intro = archive.loadEntry(game.resources.intro);
        const images =
            typeof intro === 'object' && intro !== null && 'images' in intro
                ? (intro as { images?: unknown }).images
                : null;
        const firstImage = Array.isArray(images)
            ? (images[0] as { width?: unknown; height?: unknown } | undefined)
            : undefined;
        if (
            !firstImage ||
            typeof firstImage.width !== 'number' ||
            typeof firstImage.height !== 'number' ||
            firstImage.width <= 0 ||
            firstImage.height <= 0
        ) {
            throw new Error(`Invalid game data: missing or empty ${game.resources.intro}.`);
        }
    }

    if (game.audio?.archive && outputs[game.audio.archive]) {
        if (signal?.aborted) throw abortReason(signal);
        try {
            validateRiffSampleArchive(outputs[game.audio.archive]!, game.audio.sampleOffsets, game.audio.archive);
        } catch (err) {
            throw new Error(
                `Corrupted audio archive ${game.audio.archive}: ${err instanceof Error ? err.message : String(err)}`,
                { cause: err },
            );
        }
    }
};

export const extractArchiveToIndexedDB = async ({
    buffer,
    filename,
    game,
    onProgress,
    dbName,
    signal,
}: ExtractArchiveOptions): Promise<Record<string, ArrayBuffer>> => {
    if (signal?.aborted) throw abortReason(signal);
    const spec = buildArchiveSpec(game);
    const outputs = await extractTscompArchive(buffer, filename, spec, {
        onProgress: (stage) => {
            if (!signal?.aborted && stage !== 'Done!') onProgress?.(stage);
        },
        onHashWarning: (expected, actual) => {
            browserLogger.warn(
                `Unverified ZIP hash: got ${actual}, expected ${expected}. Attempting extraction anyway.`,
            );
        },
        onOutputHashWarning: (entryName, expected, actual) => {
            browserLogger.warn(
                `Unverified ${entryName} hash: got ${actual}, expected ${expected}. Validating extracted resources.`,
            );
        },
    });
    if (signal?.aborted) throw abortReason(signal);

    validateExtractedArchive(
        outputs,
        game,
        (stage) => {
            if (!signal?.aborted) onProgress?.(stage);
        },
        signal,
    );
    if (signal?.aborted) throw abortReason(signal);

    const entries = Object.entries(outputs);
    if (entries.length > 0) {
        onProgress?.(`Saving ${entries.map(([name]) => name).join(', ')}...`);
        const resolvedDbName = dbName ?? resolvePackageDbName(game);
        const saveOptions = { dbName: resolvedDbName, ...(signal ? { signal } : {}) };
        await saveFiles(entries, saveOptions);
    }

    if (!signal?.aborted) onProgress?.('Done!');
    return outputs;
};
