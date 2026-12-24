import { extractTscompArchive, type TscompArchiveSpec } from '../dgds/archive/tscomp.ts';
import { validateExtractedPackageData } from '../dgds/archive/validate-package.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import { abortReason, getRequiredPackageFiles, type GamePackageDefinition } from './game-package.ts';
import { resolvePackageDbName, saveFiles } from './idb.ts';

interface ExtractArchiveOptions {
    buffer: ArrayBuffer | ArrayBufferView;
    filename: string;
    game: GamePackageDefinition;
    onProgress?: (stage: string) => void;
    dbName?: string;
    signal?: AbortSignal;
}

export const buildArchiveSpec = (game: GamePackageDefinition): TscompArchiveSpec => {
    const install = game.resources.archiveSpec;
    if (install) {
        return {
            ...(install.expectedZipSha256 ? { expectedZipSha256: install.expectedZipSha256 } : {}),
            ...(install.alternateZipSha256 ? { alternateZipSha256: [...install.alternateZipSha256] } : {}),
            ...(install.expectedOutputSha256 ? { expectedOutputSha256: install.expectedOutputSha256 } : {}),
            strictHash: false,
            rawEntries: install.rawEntries ? [...install.rawEntries] : [],
            compressedEntries: install.compressedEntries ? [...install.compressedEntries] : [],
        };
    }

    return {
        strictHash: false,
        rawEntries: [...getRequiredPackageFiles(game)],
        compressedEntries: [],
    };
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

    validateExtractedPackageData(outputs, game, {
        onProgress: (stage) => {
            if (!signal?.aborted) onProgress?.(stage);
        },
    });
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
