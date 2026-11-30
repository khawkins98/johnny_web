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

import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFilesAtomically } from './cli/atomic-write.ts';
import {
    ArchiveOutputHashMismatchError,
    extractTscompArchive,
    MAX_ARCHIVE_INPUT_BYTES,
    ZipHashMismatchError,
} from './dgds/archive/tscomp.ts';
import { validateExtractedPackageData } from './dgds/archive/validate-package.ts';
import { johnnyCastaway } from './games/johnny/manifest.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultOutDir = path.join(root, 'public', 'data');
const outDir = process.env.JOHNNY_DATA_DIR ? path.resolve(process.env.JOHNNY_DATA_DIR) : defaultOutDir;
const outDirLabel = process.env.JOHNNY_DATA_DIR ? outDir : 'public/data/';

function printUsage(exitCode: number): never {
    const out = exitCode === 0 ? console.log : console.error;
    out('Usage: pnpm run extract -- [--force] [--] "<path-to-zip-or-ima>"');
    out('');
    out('Download the ZIP from Archive.org:');
    out('  https://archive.org/details/screen-antics-johnny-castaway-16-color-v1.01-int.-1.4.93-win3.1-1.44m');
    process.exit(exitCode);
}

const rawArgs = process.argv.slice(2);
// pnpm 10 forwards a single leading '--' when invoked as `pnpm run extract -- ...`.
const args = rawArgs[0] === '--' && process.env.npm_lifecycle_event === 'extract' ? rawArgs.slice(1) : rawArgs;
let allowUnverified = false;
let endOfOptions = false;
let archivePath: string | undefined;

for (const arg of args) {
    if (!endOfOptions && arg === '--') {
        endOfOptions = true;
    } else if (!endOfOptions && arg === '--force') {
        allowUnverified = true;
    } else if (!endOfOptions && (arg === '--help' || arg === '-h')) {
        printUsage(0);
    } else if (!endOfOptions && arg.startsWith('-')) {
        console.error(`✗  Unknown option: ${arg}`);
        printUsage(1);
    } else if (archivePath !== undefined) {
        console.error(`✗  Unexpected extra argument: ${arg}`);
        printUsage(1);
    } else {
        archivePath = arg;
    }
}

if (!archivePath) {
    printUsage(1);
}

try {
    const archiveStat = statSync(archivePath);
    if (!archiveStat.isFile()) {
        console.error(`✗  Not a file: ${archivePath}`);
        process.exit(1);
    }
    if (archiveStat.size > MAX_ARCHIVE_INPUT_BYTES) {
        console.error(
            `✗  Archive input size ${archiveStat.size} exceeds maximum allowed size (${MAX_ARCHIVE_INPUT_BYTES} bytes).`,
        );
        process.exit(1);
    }
} catch (error) {
    if (typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT') {
        console.error(`✗  File not found: ${archivePath}`);
    } else {
        console.error(`✗  ${error instanceof Error ? error.message : String(error)}`);
    }
    process.exit(1);
}

try {
    const archiveBuf = readFileSync(archivePath);
    const files = await extractTscompArchive(
        archiveBuf,
        path.basename(archivePath),
        { ...johnnyCastaway.resources.archiveSpec, strictHash: !allowUnverified },
        {
            onProgress: (stage) => {
                if (stage !== 'Done!') console.log(`→ ${stage}`);
            },
            onHashWarning: (expected, actual) => {
                console.warn(
                    `⚠  Unverified ZIP SHA-256 (continuing due to --force): expected ${expected}, got ${actual}`,
                );
            },
            onOutputHashWarning: (entryName, expected, actual) => {
                console.warn(
                    `⚠  Unverified ${entryName} SHA-256 (continuing due to --force): expected ${expected}, got ${actual}`,
                );
            },
        },
    );

    validateExtractedPackageData(files, johnnyCastaway, {
        onProgress: (stage) => console.log(`→ ${stage}`),
    });

    const written = writeFilesAtomically(outDir, files);
    for (const entry of written) {
        console.log(`   ${entry.name}: ${(entry.byteLength / 1024).toFixed(1)} KB`);
    }

    console.log('');
    console.log(`✓  Done! Files written to ${outDirLabel}`);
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
    if (error instanceof ArchiveOutputHashMismatchError) {
        console.error(`✗  Unverified or corrupted extracted file (${error.entryName}).`);
        console.error(`   Expected SHA-256: ${error.expected}`);
        console.error(`   Actual SHA-256:   ${error.actual}`);
        console.error(
            '   Tip: verify the source floppy image, or re-run with --force to proceed despite the hash mismatch (structural validation still runs).',
        );
        process.exit(1);
    }
    console.error(`✗  ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
