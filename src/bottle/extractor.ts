import { extractTscompArchive, type TscompArchiveSpec } from '../dgds/archive/tscomp.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import type { GamePackageDefinition } from './game-package.ts';
import { saveFile } from './idb.ts';

export interface ExtractArchiveOptions {
    buffer: ArrayBuffer | ArrayBufferView;
    filename: string;
    game: GamePackageDefinition;
    onProgress?: (stage: string) => void;
    dbName?: string;
}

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
}: ExtractArchiveOptions): Promise<Record<string, ArrayBuffer>> => {
    const spec = buildArchiveSpec(game);
    const outputs = await extractTscompArchive(buffer, filename, spec, {
        onProgress: (stage) => {
            if (stage !== 'Done!') onProgress?.(stage);
        },
        onHashWarning: (expected, actual) => {
            browserLogger.warn(
                `Unverified ZIP hash: got ${actual}, expected ${expected}. Attempting extraction anyway.`,
            );
        },
    });

    for (const [name, data] of Object.entries(outputs)) {
        onProgress?.(`Saving ${name}...`);
        await saveFile(name, data, dbName ? { dbName } : undefined);
    }

    onProgress?.('Done!');
    return outputs;
};
