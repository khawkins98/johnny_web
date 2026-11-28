#!/usr/bin/env node
/**
 * pnpm run extract -- "<path-to-zip>"
 *
 * Extracts the three screensaver data files needed by johnny_web from the
 * original Johnny Castaway floppy disk ZIP image available on Archive.org:
 *
 *   https://archive.org/details/screen-antics-johnny-castaway-16-color-v1.01-int.-1.4.93-win3.1-1.44m
 *
 * Output written to: public/data/RESOURCE.MAP, RESOURCE.001, SCRANTIC.SCR
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractTscompArchive, ZipHashMismatchError } from './dgds/archive/tscomp.ts';
import type { TscompArchiveSpec } from './dgds/archive/tscomp.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'data');

const EXPECTED_ZIP_SHA256 = 'e084d527921708642a79724e9f0210da659bbc0905c6ce9a3a1f416e4628091c';

const JOHNNY_ARCHIVE_SPEC: TscompArchiveSpec = {
    expectedZipSha256: EXPECTED_ZIP_SHA256,
    strictHash: true,
    rawEntries: ['RESOURCE.MAP'],
    compressedEntries: [
        { archiveName: 'SCRANTIC.SC$', outputName: 'SCRANTIC.SCR' },
        { archiveName: 'RESOURCE.00$', outputName: 'RESOURCE.001' },
    ],
};

const zipPath = process.argv[2];

if (!zipPath) {
    console.error('Usage: pnpm run extract -- "<path-to-zip>"');
    console.error('');
    console.error('Download the ZIP from Archive.org:');
    console.error(
        '  https://archive.org/details/screen-antics-johnny-castaway-16-color-v1.01-int.-1.4.93-win3.1-1.44m',
    );
    process.exit(1);
}

if (!existsSync(zipPath)) {
    console.error(`✗  File not found: ${zipPath}`);
    process.exit(1);
}

try {
    const zipBuf = readFileSync(zipPath);
    const files = await extractTscompArchive(zipBuf, path.basename(zipPath), JOHNNY_ARCHIVE_SPEC, {
        onProgress: (stage) => console.log(`→ ${stage}`),
    });

    mkdirSync(outDir, { recursive: true });
    for (const [name, data] of Object.entries(files)) {
        const target = path.join(outDir, name);
        writeFileSync(target, Buffer.from(data));
        console.log(`   ${name}: ${(data.byteLength / 1024).toFixed(1)} KB`);
    }

    console.log('');
    console.log('✓  Done! Files written to public/data/');
    console.log('   Run: pnpm run dev');
} catch (error) {
    if (error instanceof ZipHashMismatchError) {
        console.error('✗  Unsupported or corrupted ZIP file.');
        console.error(`   Expected SHA-256: ${error.expected}`);
        console.error(`   Actual SHA-256:   ${error.actual}`);
        process.exit(1);
    }
    console.error(`✗  ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
