import { extractTscompArchive, type TscompArchiveSpec } from '../dgds/archive/tscomp.ts';
import { saveFile } from './idb.ts';

const EXPECTED_ZIP_SHA256 = 'e084d527921708642a79724e9f0210da659bbc0905c6ce9a3a1f416e4628091c';

const BROWSER_ARCHIVE_SPEC: TscompArchiveSpec = {
    expectedZipSha256: EXPECTED_ZIP_SHA256,
    strictHash: false,
    rawEntries: ['RESOURCE.MAP'],
    compressedEntries: [
        { archiveName: 'SCRANTIC.SC$', outputName: 'SCRANTIC.SCR' },
        { archiveName: 'RESOURCE.00$', outputName: 'RESOURCE.001' },
    ],
};

export const extractArchiveToIndexedDB = async (
    buffer: ArrayBuffer | ArrayBufferView,
    filename: string,
    onProgress?: (stage: string) => void,
): Promise<void> => {
    const outputs = await extractTscompArchive(buffer, filename, BROWSER_ARCHIVE_SPEC, {
        onProgress: (stage) => {
            if (stage !== 'Done!') onProgress?.(stage);
        },
        onHashWarning: (expected, actual) => {
            console.warn(`Unverified ZIP hash: got ${actual}, expected ${expected}. Attempting extraction anyway.`);
        },
    });

    onProgress?.('Saving SCRANTIC.SCR...');
    await saveFile('SCRANTIC.SCR', outputs['SCRANTIC.SCR']!);

    onProgress?.('Saving RESOURCE.001...');
    await saveFile('RESOURCE.001', outputs['RESOURCE.001']!);

    onProgress?.('Saving RESOURCE.MAP...');
    await saveFile('RESOURCE.MAP', outputs['RESOURCE.MAP']!);

    onProgress?.('Done!');
};
