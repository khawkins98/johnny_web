#!/usr/bin/env node
/**
 * pnpm run extract -- [--force] "<path-to-zip-or-ima>"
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

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const allowUnverifiedZip = args.includes('--force');
const archivePath = args.find((arg) => arg !== '--force');

if (!archivePath) {
    console.error('Usage: pnpm run extract -- [--force] "<path-to-zip-or-ima>"');
    console.error('');
    console.error('Download the ZIP from Archive.org:');
    console.error(
        '  https://archive.org/details/screen-antics-johnny-castaway-16-color-v1.01-int.-1.4.93-win3.1-1.44m',
    );
    process.exit(1);
}

if (!existsSync(archivePath)) {
    console.error(`✗  File not found: ${archivePath}`);
    process.exit(1);
}

try {
    const archiveBuf = readFileSync(archivePath);
    const files = await extractTscompArchive(
        archiveBuf,
        path.basename(archivePath),
        { ...JOHNNY_ARCHIVE_SPEC, strictHash: !allowUnverifiedZip },
        {
            onProgress: (stage) => console.log(`→ ${stage}`),
            onHashWarning: (expected, actual) => {
                console.warn(
                    `⚠  Unverified ZIP SHA-256 (continuing due to --force): expected ${expected}, got ${actual}`,
                );
            },
        },
    );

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
        console.error(
            '   Tip: pass an extracted .ima/.img floppy image directly, or re-run with --force to try extracting anyway.',
        );
        process.exit(1);
    }
    console.error(`✗  ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
