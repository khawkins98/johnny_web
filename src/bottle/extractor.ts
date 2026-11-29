import { extractTscompArchive, type TscompArchiveSpec } from '../dgds/archive/tscomp.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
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
