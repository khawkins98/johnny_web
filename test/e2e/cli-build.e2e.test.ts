import * as fflate from 'fflate';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { build, createServer } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import {
    dumpADSScripts,
    dumpAvailableTypes,
    dumpImages,
    dumpMovieScripts,
    dumpResourceEntriesCompressed,
    dumpResourceIndex,
    dumpSamples,
} from '../../src/cli/dump-writer.ts';
import { decompressTscomp, extractTscompArchive, toArrayBuffer } from '../../src/dgds/archive/tscomp.ts';
import { loadResources } from '../../src/dgds/resource.ts';
import { buildSyntheticArchiveBundle, buildTscompFile } from './fixtures/synthetic-archive.ts';
import { buildSyntheticDgds, JOHNNY_SAMPLE_OFFSETS } from './fixtures/synthetic-dgds.ts';
import { openBrowserSession, startPreviewServer, startStaticDistServer } from './support/browser-harness.ts';
import {
    cleanupAllSandboxes,
    createTempSandbox,
    REPO_ROOT,
    runNode,
    runPnpm,
    snapshotDirState,
} from './support/cli-sandbox.ts';

const PUBLIC_DATA_DIR = path.join(REPO_ROOT, 'public', 'data');
const REPO_DUMPS_DIR = path.join(REPO_ROOT, 'dumps');

let distReady = false;
const ensureDistBuiltOnce = async (): Promise<void> => {
    if (distReady && fs.existsSync(path.join(REPO_ROOT, 'dist', 'index.html'))) return;
    if (!fs.existsSync(path.join(REPO_ROOT, 'dist', 'index.html'))) {
        const res = await runPnpm(['run', 'build'], { timeoutMs: 60_000 });
        expect(res.exitCode).toBe(0);
    }
    distReady = true;
};

const EXPECTED_ZIP_SHA256 = 'e084d527921708642a79724e9f0210da659bbc0905c6ce9a3a1f416e4628091c';

const ARCHIVE_SPEC = {
    expectedZipSha256: EXPECTED_ZIP_SHA256,
    strictHash: false,
    rawEntries: ['RESOURCE.MAP'],
    compressedEntries: [
        { archiveName: 'SCRANTIC.SC$', outputName: 'SCRANTIC.SCR' },
        { archiveName: 'RESOURCE.00$', outputName: 'RESOURCE.001' },
    ],
} as const;

const walkFiles = (rootDir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
        const full = path.join(rootDir, entry.name);
        if (entry.isDirectory()) {
            out.push(...walkFiles(full));
        } else {
            out.push(full);
        }
    }
    return out;
};

const readFat12Entry = (ima: Uint8Array, cluster: number): number => {
    const fatOffset = 512;
    const entryByte = fatOffset + Math.floor((cluster * 3) / 2);
    const word = (ima[entryByte] ?? 0) | ((ima[entryByte + 1] ?? 0) << 8);
    return (cluster & 1) === 0 ? word & 0x0fff : word >> 4;
};

const findFat12ClusterChain = (ima: Uint8Array, targetName: string): number[] => {
    const rootDirOffset = 19 * 512;
    const view = new DataView(ima.buffer, ima.byteOffset, ima.byteLength);
    for (let i = 0; i < 224; i += 1) {
        const offset = rootDirOffset + i * 32;
        if ((ima[offset] ?? 0) === 0x00) break;
        const base = new TextDecoder().decode(ima.subarray(offset, offset + 8)).trim();
        const ext = new TextDecoder().decode(ima.subarray(offset + 8, offset + 11)).trim();
        const full = ext ? `${base}.${ext}` : base;
        if (full.toUpperCase() === targetName.toUpperCase()) {
            const chain: number[] = [];
            let cluster = view.getUint16(offset + 26, true);
            while (cluster >= 2 && cluster < 0xff8) {
                chain.push(cluster);
                cluster = readFat12Entry(ima, cluster);
            }
            return chain;
        }
    }
    return [];
};

afterEach(() => {
    cleanupAllSandboxes();
});

describe('F1: CLI extract & dump contracts', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[cli] F1-T1-01: extract usage guard exits 1 with stderr hint and writes zero files', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const res = await runNode(['src/extract.ts']);
            expect(res.exitCode).toBe(1);
            expect(res.stderr).toContain('Usage:');
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });

        it('[cli] F1-T1-02: extract strict SHA-256 enforcement rejects synthetic ZIP and exits 1', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const sandbox = createTempSandbox('f1-t1-02-');
            const bundle = buildSyntheticArchiveBundle();
            const zipPath = sandbox.writeFile('synthetic.zip', bundle.zipBytes);

            const res = await runNode(['src/extract.ts', zipPath]);
            expect(res.exitCode).toBe(1);
            expect(res.stderr).toMatch(/Unsupported or corrupted ZIP|SHA-256/i);
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });

        it('[cli] F1-T1-03: shared TSComp + FAT12 unpacker (strictHash: false) recovers exact fixtures', async () => {
            const bundle = buildSyntheticArchiveBundle({ fragmented: false });
            const warnings: Array<{ expected: string; actual: string }> = [];

            const outputs = await extractTscompArchive(bundle.zipBytes, 'synthetic.zip', ARCHIVE_SPEC, {
                onHashWarning: (expected, actual) => warnings.push({ expected, actual }),
            });

            expect(warnings).toHaveLength(1);
            expect(warnings[0]?.expected).toBe(EXPECTED_ZIP_SHA256);
            expect(warnings[0]?.actual).toMatch(/^[0-9a-f]{64}$/);
            expect(new Uint8Array(outputs['RESOURCE.MAP']!)).toEqual(bundle.dgds.resourceMap);
            expect(new Uint8Array(outputs['RESOURCE.001']!)).toEqual(bundle.dgds.resource001);
            expect(new Uint8Array(outputs['SCRANTIC.SCR']!)).toEqual(bundle.dgds.scranticScr);
        });

        it('[cli] F1-T1-04: shared TSComp + fragmented FAT12 cluster chain recovers exact RESOURCE.001', async () => {
            const bundle = buildSyntheticArchiveBundle({ fragmented: true });
            const chain = findFat12ClusterChain(bundle.imaBytes, 'RESOURCE.00$');
            expect(chain.length).toBeGreaterThan(2);
            const hasNonContiguousHop = chain.some((cluster, idx) => idx > 0 && cluster !== chain[idx - 1]! + 1);
            expect(hasNonContiguousHop).toBe(true);

            const outputs = await extractTscompArchive(bundle.imaBytes, 'JOHNNY.IMA', ARCHIVE_SPEC);
            expect(new Uint8Array(outputs['RESOURCE.001']!)).toEqual(bundle.dgds.resource001);
            expect(new Uint8Array(outputs['SCRANTIC.SCR']!)).toEqual(bundle.dgds.scranticScr);
            expect(new Uint8Array(outputs['RESOURCE.MAP']!)).toEqual(bundle.dgds.resourceMap);
        });

        it('[cli] F1-T1-05: dump-writer pipeline writes expected artifacts into temp sandbox without touching repo', () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const beforeDumps = snapshotDirState(REPO_DUMPS_DIR);
            const sandbox = createTempSandbox('f1-t1-05-');
            const dgds = buildSyntheticDgds();
            const mapBuf = toArrayBuffer(dgds.resourceMap);
            const arcBuf = toArrayBuffer(dgds.resource001);
            const sndBuf = toArrayBuffer(dgds.scranticScr);

            const resindex = loadResources(mapBuf, arcBuf);
            dumpSamples(sandbox.dir, sndBuf, JOHNNY_SAMPLE_OFFSETS);
            dumpResourceIndex(sandbox.dir, resindex);
            dumpResourceEntriesCompressed(sandbox.dir, resindex);
            dumpAvailableTypes(sandbox.dir, resindex);
            dumpImages(sandbox.dir, resindex);
            dumpMovieScripts(sandbox.dir, resindex);
            dumpADSScripts(sandbox.dir, resindex);

            expect(sandbox.exists('dump/resindex.json')).toBe(true);
            const restypes = JSON.parse(fs.readFileSync(sandbox.path('dump/restypes.json'), 'utf8')) as {
                types: string[];
            };
            expect(restypes.types).toEqual(expect.arrayContaining(['SCR', 'PAL', 'BMP', 'TTM', 'ADS']));
            expect(sandbox.exists('dump/compressed/INTRO.SCR')).toBe(true);
            expect(sandbox.exists('dump/images/BACKGRND.BMP_img_0.json')).toBe(true);
            expect(sandbox.exists('dump/images/BACKGRND.BMP_img_0.raw')).toBe(true);
            expect(sandbox.exists('dump/scripts/MIN.TTM_script.txt')).toBe(true);
            expect(sandbox.exists('dump/scripts/ACTIVITY.ADS_script.txt')).toBe(true);
            expect(sandbox.exists('dump/riffs/sample1.wav')).toBe(true);
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
            expect(snapshotDirState(REPO_DUMPS_DIR)).toEqual(beforeDumps);
        });

        it('[cli] F1-T1-06: extract enforces output hashes for unverified .ima without --force and succeeds into JOHNNY_DATA_DIR with --force', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const sandbox = createTempSandbox('f1-t1-06-');
            const bundle = buildSyntheticArchiveBundle();
            const zipPath = sandbox.writeFile('synthetic.zip', bundle.zipBytes);
            const imaPath = sandbox.writeFile('JOHNNY.IMA', bundle.imaBytes);
            const outZipDir = sandbox.path('out-zip');
            const outImaDir = sandbox.path('out-ima');
            const outStrictDir = sandbox.path('out-strict');

            // Without --force, unverified direct .ima must reject output hash mismatch before writing
            const strictImaRes = await runNode(['src/extract.ts', imaPath], {
                env: { JOHNNY_DATA_DIR: outStrictDir },
            });
            expect(strictImaRes.exitCode).toBe(1);
            expect(strictImaRes.stderr).toMatch(/Unverified or corrupted extracted file|SHA-256/i);
            expect(fs.existsSync(outStrictDir)).toBe(false);

            // With --force, ZIP succeeds into JOHNNY_DATA_DIR
            const forceZipRes = await runNode(['src/extract.ts', '--force', zipPath], {
                env: { JOHNNY_DATA_DIR: outZipDir },
            });
            expect(forceZipRes.exitCode).toBe(0);
            expect(new Uint8Array(fs.readFileSync(path.join(outZipDir, 'RESOURCE.MAP')))).toEqual(
                bundle.dgds.resourceMap,
            );
            expect(new Uint8Array(fs.readFileSync(path.join(outZipDir, 'RESOURCE.001')))).toEqual(
                bundle.dgds.resource001,
            );
            expect(new Uint8Array(fs.readFileSync(path.join(outZipDir, 'SCRANTIC.SCR')))).toEqual(
                bundle.dgds.scranticScr,
            );

            // With --force, direct .ima succeeds into JOHNNY_DATA_DIR and logs unverified warning
            const forceImaRes = await runNode(['src/extract.ts', '--force', imaPath], {
                env: { JOHNNY_DATA_DIR: outImaDir },
            });
            expect(forceImaRes.exitCode).toBe(0);
            expect(forceImaRes.stderr).toMatch(/Unverified .* SHA-256/i);
            expect(new Uint8Array(fs.readFileSync(path.join(outImaDir, 'RESOURCE.MAP')))).toEqual(
                bundle.dgds.resourceMap,
            );
            expect(new Uint8Array(fs.readFileSync(path.join(outImaDir, 'RESOURCE.001')))).toEqual(
                bundle.dgds.resource001,
            );
            expect(new Uint8Array(fs.readFileSync(path.join(outImaDir, 'SCRANTIC.SCR')))).toEqual(
                bundle.dgds.scranticScr,
            );

            // With --force, a corrupt package (missing INTRO.SCR) still fails validation before writing
            const invalidBundle = buildSyntheticArchiveBundle({ dgds: { omitIntro: true } });
            const invalidImaPath = sandbox.writeFile('INVALID.IMA', invalidBundle.imaBytes);
            const outInvalidDir = sandbox.path('out-invalid');
            const invalidRes = await runNode(['src/extract.ts', '--force', invalidImaPath], {
                env: { JOHNNY_DATA_DIR: outInvalidDir },
            });
            expect(invalidRes.exitCode).toBe(1);
            expect(invalidRes.stderr).toMatch(/Invalid game data.*INTRO\.SCR/i);
            expect(fs.existsSync(outInvalidDir)).toBe(false);

            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[cli] F1-T2-01: extract exits 1 on non-existent archive path without writing files', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const res = await runNode(['src/extract.ts', '/nonexistent/johnny-missing-archive.zip']);
            expect(res.exitCode).toBe(1);
            expect(res.stderr).toMatch(/File not found/i);
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });

        it('[cli] F1-T2-02: extract & tscomp reject truncated/corrupt ZIP without hanging', async () => {
            const sandbox = createTempSandbox('f1-t2-02-');
            const corruptZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
            const zipPath = sandbox.writeFile('corrupt.zip', corruptZip);

            const cliRes = await runNode(['src/extract.ts', zipPath]);
            expect(cliRes.exitCode).toBe(1);
            expect(cliRes.stderr.length).toBeGreaterThan(0);

            await expect(extractTscompArchive(corruptZip, 'corrupt.zip', ARCHIVE_SPEC)).rejects.toThrow();
        });

        it('[cli] F1-T2-03: extract & tscomp reject ZIP without .ima/.img entry', async () => {
            const sandbox = createTempSandbox('f1-t2-03-');
            const noImaZip = fflate.zipSync({ 'README.TXT': new TextEncoder().encode('hello') });
            const zipPath = sandbox.writeFile('no-ima.zip', noImaZip);

            const cliRes = await runNode(['src/extract.ts', zipPath]);
            expect(cliRes.exitCode).toBe(1);
            expect(cliRes.stderr).toMatch(/Unsupported or corrupted ZIP|No \.ima\/\.img/i);

            await expect(extractTscompArchive(noImaZip, 'no-ima.zip', ARCHIVE_SPEC)).rejects.toThrow(
                /No \.ima\/\.img floppy image found inside ZIP/,
            );
        });

        it('[cli] F1-T2-04: tscomp rejects corrupt magic or truncated PKWARE stream deterministically', async () => {
            const dgds = buildSyntheticDgds();
            const valid = buildTscompFile('RESOURCE.001', dgds.resource001);

            const badMagic = new Uint8Array(valid);
            badMagic[0] = 0x00;
            expect(() => decompressTscomp(badMagic)).toThrow(/invalid magic/i);

            const truncated = valid.slice(0, Math.max(43, Math.floor(valid.length / 2)));
            expect(() => decompressTscomp(truncated)).toThrow();

            const bundleBadMagic = buildSyntheticArchiveBundle({ corruptTscompMagic: 'RESOURCE.00$' });
            await expect(extractTscompArchive(bundleBadMagic.imaBytes, 'JOHNNY.IMA', ARCHIVE_SPEC)).rejects.toThrow(
                /invalid magic/i,
            );
        });

        it('[cli] F1-T2-05: dump CLI exits 1 with ENOENT when data dir is absent', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const beforeDumps = snapshotDirState(REPO_DUMPS_DIR);
            const sandbox = createTempSandbox('f1-t2-05-');
            const emptyDataDir = sandbox.path('empty-data');
            const emptyDumpDir = sandbox.path('empty-dumps');
            fs.mkdirSync(emptyDataDir, { recursive: true });

            const res = await runNode(['src/dump.ts'], {
                env: { JOHNNY_DATA_DIR: emptyDataDir, JOHNNY_DUMP_DIR: emptyDumpDir },
            });
            expect(res.exitCode).toBe(1);
            expect(res.stderr).toMatch(/ENOENT/i);
            expect(fs.existsSync(emptyDumpDir)).toBe(false);
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
            expect(snapshotDirState(REPO_DUMPS_DIR)).toEqual(beforeDumps);
        });

        it('[cli] F1-T2-06: extract rejects extra positional arguments, rejects unknown flags, and honors -- terminator', async () => {
            const extra = await runNode(['src/extract.ts', 'first.zip', 'second.zip']);
            expect(extra.exitCode).toBe(1);
            expect(extra.stderr).toContain('Unexpected extra argument: second.zip');
            expect(extra.stderr).toContain('Usage:');

            const extraAfterDash = await runNode(['src/extract.ts', '--', 'first.zip', 'second.zip']);
            expect(extraAfterDash.exitCode).toBe(1);
            expect(extraAfterDash.stderr).toContain('Unexpected extra argument: second.zip');
            expect(extraAfterDash.stderr).toContain('Usage:');

            const bogus = await runNode(['src/extract.ts', '--bogus']);
            expect(bogus.exitCode).toBe(1);
            expect(bogus.stderr).toContain('Unknown option: --bogus');
            expect(bogus.stderr).toContain('Usage:');

            const dashFile = await runNode(['src/extract.ts', '--', '-backup.zip']);
            expect(dashFile.exitCode).toBe(1);
            expect(dashFile.stderr).toContain('File not found: -backup.zip');
        });

        it('[cli] F1-T2-07: extract preflights non-file destinations so a blocked output never leaves mixed files', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const sandbox = createTempSandbox('f1-t2-07-');
            const bundle = buildSyntheticArchiveBundle();
            const zipPath = sandbox.writeFile('synthetic.zip', bundle.zipBytes);
            const targetDir = sandbox.path('mixed-guard-out');

            const mapSentinel = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
            const sndSentinel = new Uint8Array([0xca, 0xfe, 0xba, 0xbe]);
            fs.mkdirSync(path.join(targetDir, 'RESOURCE.001'), { recursive: true });
            fs.writeFileSync(path.join(targetDir, 'RESOURCE.MAP'), mapSentinel);
            fs.writeFileSync(path.join(targetDir, 'SCRANTIC.SCR'), sndSentinel);

            const res = await runNode(['src/extract.ts', '--force', zipPath], {
                env: { JOHNNY_DATA_DIR: targetDir },
            });

            expect(res.exitCode).toBe(1);
            expect(res.stderr).toMatch(/Cannot overwrite non-file destination|RESOURCE\.001/i);
            expect(new Uint8Array(fs.readFileSync(path.join(targetDir, 'RESOURCE.MAP')))).toEqual(mapSentinel);
            expect(new Uint8Array(fs.readFileSync(path.join(targetDir, 'SCRANTIC.SCR')))).toEqual(sndSentinel);
            expect(fs.lstatSync(path.join(targetDir, 'RESOURCE.001')).isDirectory()).toBe(true);
            expect(fs.readdirSync(targetDir).sort()).toEqual(['RESOURCE.001', 'RESOURCE.MAP', 'SCRANTIC.SCR']);
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });
    });
});

describe('F2: Production build (vite build) & static output', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[cli] F2-T1-01: clean vite build exits 0 and excludes public/data/ from dist/', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const res = await runPnpm(['run', 'build'], { timeoutMs: 60_000 });
            expect(res.exitCode).toBe(0);
            distReady = true;
            expect(fs.existsSync(path.join(REPO_ROOT, 'dist', 'index.html'))).toBe(true);
            expect(fs.existsSync(path.join(REPO_ROOT, 'dist', 'data'))).toBe(false);
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });

        it('[cli] F2-T1-02: dist/ entry HTML & static asset manifest resolve to existing files', async () => {
            await ensureDistBuiltOnce();
            const distDir = path.join(REPO_ROOT, 'dist');
            const indexPath = path.join(distDir, 'index.html');
            expect(fs.existsSync(indexPath)).toBe(true);
            expect(fs.existsSync(path.join(distDir, 'manifest.json'))).toBe(true);
            expect(fs.existsSync(path.join(distDir, 'favicon.ico'))).toBe(true);
            const noticePath = path.join(distDir, 'NOTICE');
            expect(fs.existsSync(noticePath)).toBe(true);
            const notice = fs.readFileSync(noticePath, 'utf8');
            expect(notice).toContain('Lajos Mészáros');
            expect(notice).toContain('Ladislav Zezula');
            expect(notice).toContain('Permission is hereby granted');

            const html = fs.readFileSync(indexPath, 'utf8');
            const scriptMatches = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]!);
            const styleMatches = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((m) => m[1]!);

            expect(scriptMatches.length).toBeGreaterThanOrEqual(1);
            expect(styleMatches.length).toBeGreaterThanOrEqual(1);
            for (const assetRef of [...scriptMatches, ...styleMatches]) {
                const rel = assetRef.replace(/^\/+/, '');
                expect(fs.existsSync(path.join(distDir, rel))).toBe(true);
            }
        });

        it('[cli] F2-T1-03: dist/assets/ bundle and chunk integrity without public/data/ leakage', async () => {
            await ensureDistBuiltOnce();
            const assetsDir = path.join(REPO_ROOT, 'dist', 'assets');
            const files = fs.readdirSync(assetsDir);
            const indexJs = files.filter((f) => /^index-.*\.js$/.test(f));
            const indexCss = files.filter((f) => /^index-.*\.css$/.test(f));
            const previewChunk = files.filter((f) => /^scene-flow-preview-.*\.js$/.test(f));
            const fontAssets = files.filter((f) => /\.(woff2?|ttf|otf)$/.test(f));

            expect(indexJs.length).toBeGreaterThanOrEqual(1);
            expect(indexCss.length).toBeGreaterThanOrEqual(1);
            expect(previewChunk.length).toBeGreaterThanOrEqual(1);
            expect(fontAssets.length).toBeGreaterThanOrEqual(1);

            for (const f of [...indexJs, ...indexCss, ...previewChunk]) {
                expect(fs.statSync(path.join(assetsDir, f)).size).toBeGreaterThan(0);
            }

            const bundleText = fs.readFileSync(path.join(assetsDir, indexJs[0]!), 'utf8');
            expect(bundleText).toContain('manual-download');
            expect(bundleText).not.toContain('vite-localhost');
        });

        it('[cli] F2-T1-04: vite preview serves dist/ over HTTP with 200 and valid MIME types', async () => {
            const server = await startPreviewServer();
            try {
                const rootRes = await fetch(`${server.url}/`);
                expect(rootRes.status).toBe(200);
                expect(rootRes.headers.get('content-type')).toMatch(/text\/html/i);
                const html = await rootRes.text();

                const scriptRefs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]!);
                const cssRefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((m) => m[1]!);

                for (const ref of scriptRefs) {
                    const res = await fetch(`${server.url}${ref}`);
                    expect(res.status).toBe(200);
                    expect(res.headers.get('content-type')).toMatch(/javascript/i);
                }
                for (const ref of cssRefs) {
                    const res = await fetch(`${server.url}${ref}`);
                    expect(res.status).toBe(200);
                    expect(res.headers.get('content-type')).toMatch(/text\/css/i);
                }

                const manifestRes = await fetch(`${server.url}/manifest.json`);
                expect(manifestRes.status).toBe(200);
            } finally {
                await server.close();
            }
        });

        it('[browser] F2-T1-05: built app missing-data boot renders #data-error.visible without uncaught errors', async () => {
            const server = await startPreviewServer();
            const browser = await openBrowserSession({ prefix: 'f2-t1-05' });
            try {
                await browser.open(`${server.url}/`);
                await browser.waitForSelector('#data-error.visible');
                await browser.waitForFn("!document.querySelector('#jc-loading')");

                const state = await browser.eval<{
                    dataErrorVisible: boolean;
                    instructionText: string;
                    loadingDone: boolean;
                }>(`(() => {
                    const loading = document.querySelector('#jc-loading');
                    return {
                        dataErrorVisible: Boolean(document.querySelector('#data-error.visible')),
                        instructionText: document.querySelector('#upload-instruction')?.textContent?.trim() ?? '',
                        loadingDone: !loading || loading.classList.contains('is-done'),
                    };
                })()`);

                expect(state.dataErrorVisible).toBe(true);
                expect(state.instructionText.length).toBeGreaterThan(0);
                expect(state.loadingDone).toBe(true);
                expect(await browser.errors()).toEqual([]);
            } finally {
                await browser.close();
                await server.close();
            }
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[browser] F2-T2-01: built app handles SPA text/html fallback on /data/* cleanly', async () => {
            const server = await startStaticDistServer({ spaFallbackForData: true });
            const browser = await openBrowserSession({ prefix: 'f2-t2-01' });
            try {
                await browser.open(`${server.url}/`);
                await browser.waitForSelector('#data-error.visible');
                await browser.waitForFn("!document.querySelector('#jc-loading')");

                const visible = await browser.eval<boolean>(`Boolean(document.querySelector('#data-error.visible'))`);
                expect(visible).toBe(true);
                expect(await browser.errors()).toEqual([]);
            } finally {
                await browser.close();
                await server.close();
            }
        });

        it('[cli] F2-T2-02: vite preview serves built app with ?saver and #stage= cleanly', async () => {
            const server = await startPreviewServer();
            try {
                const res = await fetch(`${server.url}/index.html?saver`);
                expect(res.status).toBe(200);
                expect(res.headers.get('content-type')).toMatch(/text\/html/i);
                const html = await res.text();
                expect(html).toContain('<div id="root"');
            } finally {
                await server.close();
            }
        });

        it('[cli] F2-T2-03: zero public/data/ proprietary files leak anywhere in dist/', async () => {
            await ensureDistBuiltOnce();
            const distDir = path.join(REPO_ROOT, 'dist');
            const allFiles = walkFiles(distDir).map((f) => path.relative(distDir, f));
            const forbidden = allFiles.filter(
                (rel) =>
                    /(?:^|\/)(?:RESOURCE\.(?:MAP|001)|SCRANTIC\.SCR)$/i.test(rel) ||
                    /\.(?:ADS|TTM|BMP|SCR|PAL)$/i.test(rel),
            );
            expect(forbidden).toEqual([]);
        });

        it('[cli] F2-T2-04: dist/assets/ JS and CSS filenames carry content hashes', async () => {
            await ensureDistBuiltOnce();
            const assetsDir = path.join(REPO_ROOT, 'dist', 'assets');
            const bundles = fs.readdirSync(assetsDir).filter((f) => /\.(js|css)$/.test(f));
            expect(bundles.length).toBeGreaterThanOrEqual(2);
            for (const file of bundles) {
                expect(file).toMatch(/-[A-Za-z0-9_-]{6,}\.(js|css)$/);
            }
        });

        it('[browser] F2-T2-05: built app catches corrupt BottleDGDS record and reveals #data-error.visible', async () => {
            const server = await startPreviewServer();
            const browser = await openBrowserSession({ prefix: 'f2-t2-05' });
            try {
                await browser.open(`${server.url}/`);
                await browser.waitForSelector('#data-error.visible');
                await browser.waitForFn("!document.querySelector('#jc-loading')");

                await browser.eval(`(async () => {
                    const db = await new Promise((resolve, reject) => {
                        const req = indexedDB.open('BottleDGDS', 1);
                        req.onupgradeneeded = (e) => {
                            const d = e.target.result;
                            if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
                        };
                        req.onsuccess = () => resolve(req.result);
                        req.onerror = () => reject(req.error);
                    });
                    await new Promise((resolve, reject) => {
                        const tx = db.transaction('files', 'readwrite');
                        const store = tx.objectStore('files');
                        store.put(new ArrayBuffer(2), 'RESOURCE.MAP');
                        store.put(new ArrayBuffer(16), 'RESOURCE.001');
                        store.put(new ArrayBuffer(16), 'SCRANTIC.SCR');
                        tx.oncomplete = () => resolve(true);
                        tx.onerror = () => reject(tx.error);
                    });
                    db.close();
                    return true;
                })()`);

                await browser.open(`${server.url}/`);
                await browser.waitForSelector('#data-error.visible');
                await browser.waitForFn("!document.querySelector('#jc-loading')");

                const state = await browser.eval<{ detail: string; hasPicker: boolean }>(`({
                    detail: document.querySelector('#data-error .detail')?.textContent ?? '',
                    hasPicker: Boolean(document.querySelector('#file-picker')),
                })`);
                expect(state.detail).toContain('Could not parse game data');
                expect(state.hasPicker).toBe(true);
                expect(await browser.errors()).toEqual([]);
            } finally {
                await browser.close();
                await server.close();
            }
        });

        it('[cli] F2-T2-06: production asset plugin excludes synthetic public/data across one-shot, watch, redirected outDir, and write:false builds', async () => {
            const sandbox = createTempSandbox('f2-t2-06-');
            const manifestJson = JSON.stringify({ name: 'Sentinel App' });
            const faviconBytes = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0xde, 0xad, 0xbe, 0xef]);
            const sentinelBytes = new TextEncoder().encode('PROPRIETARY-SENTINEL');

            sandbox.writeFile(
                'index.html',
                '<!doctype html><html><head><link rel="manifest" href="manifest.json" /></head><body><script type="module" src="./main.js"></script></body></html>\n',
            );
            sandbox.writeFile('main.js', 'console.log("synthetic-app");\n');
            sandbox.writeFile('public/manifest.json', manifestJson);
            sandbox.writeFile('public/favicon.ico', faviconBytes);
            sandbox.writeFile('public/.DS_Store', sentinelBytes);
            sandbox.writeFile('public/data/sentinel.bin', sentinelBytes);
            sandbox.writeFile('public/data/nested/secret.bin', sentinelBytes);

            const configFile = path.join(REPO_ROOT, 'vite.config.ts');

            // 1. One-shot production build emits manifest & favicon while excluding data/** and dotfiles
            await build({ configFile, root: sandbox.dir, logLevel: 'silent' });
            expect(fs.readFileSync(sandbox.path('dist/manifest.json'), 'utf8')).toBe(manifestJson);
            expect(new Uint8Array(fs.readFileSync(sandbox.path('dist/favicon.ico')))).toEqual(faviconBytes);
            expect(fs.existsSync(sandbox.path('dist/.DS_Store'))).toBe(false);
            expect(fs.existsSync(sandbox.path('dist/data'))).toBe(false);

            // 2. Watched production build must never materialize data/** even before watcher.close()
            fs.rmSync(sandbox.path('dist'), { recursive: true, force: true });
            const watchResult = await build({
                configFile,
                root: sandbox.dir,
                logLevel: 'silent',
                build: { watch: {} },
            });
            if (!('on' in watchResult)) {
                throw new Error('Expected Vite watch build to return a watcher');
            }
            try {
                await new Promise<void>((resolve, reject) => {
                    watchResult.on('event', (event) => {
                        if (event.code === 'END') resolve();
                        else if (event.code === 'ERROR') reject(event.error);
                    });
                });
                // Assert BEFORE closing watcher: watched output must never contain proprietary data/
                expect(fs.existsSync(sandbox.path('dist/manifest.json'))).toBe(true);
                expect(fs.existsSync(sandbox.path('dist/favicon.ico'))).toBe(true);
                expect(fs.existsSync(sandbox.path('dist/data'))).toBe(false);
            } finally {
                await watchResult.close();
            }

            // 3. Redirected output dir via rolldownOptions.output.dir still excludes data/** and emits public assets
            const altOutDir = sandbox.path('custom-out');
            await build({
                configFile,
                root: sandbox.dir,
                logLevel: 'silent',
                build: {
                    rolldownOptions: {
                        output: { dir: altOutDir },
                    },
                },
            });
            expect(fs.readFileSync(path.join(altOutDir, 'manifest.json'), 'utf8')).toBe(manifestJson);
            expect(fs.existsSync(path.join(altOutDir, 'favicon.ico'))).toBe(true);
            expect(fs.existsSync(path.join(altOutDir, 'data'))).toBe(false);

            // 4. In-memory build (write: false) preserves pre-existing dist/data/ on disk
            const preservedBytes = new TextEncoder().encode('KEEP-ON-DISK');
            sandbox.writeFile('dist/data/existing.bin', preservedBytes);
            const memoryResult = await build({
                configFile,
                root: sandbox.dir,
                logLevel: 'silent',
                build: { write: false },
            });
            const outputs = Array.isArray(memoryResult) ? memoryResult : 'output' in memoryResult ? [memoryResult] : [];
            const emittedFiles = outputs.flatMap((bundle) => bundle.output.map((chunk) => chunk.fileName));
            expect(emittedFiles).toContain('manifest.json');
            expect(emittedFiles).toContain('favicon.ico');
            expect(emittedFiles.some((name) => name === 'data' || name.startsWith('data/'))).toBe(false);
            expect(new Uint8Array(fs.readFileSync(sandbox.path('dist/data/existing.bin')))).toEqual(preservedBytes);
        });

        it('[cli] F2-T2-07: dev /__dgds_trace returns 413 JSON for chunked >16 MiB uploads and vite preview never serves public/data/', async () => {
            // 1. vite preview with local public/data/ intact must not serve /data/RESOURCE.MAP
            const previewServer = await startPreviewServer();
            try {
                const probe = await fetch(`${previewServer.url}/data/RESOURCE.MAP`);
                const contentType = probe.headers.get('content-type') ?? '';
                expect(probe.status !== 200 || contentType.includes('text/html')).toBe(true);
            } finally {
                await previewServer.close();
            }

            // 2. Chunked >16 MiB upload to /__dgds_trace receives HTTP 413 JSON cleanly (no ECONNRESET before response)
            const devServer = await createServer({
                configFile: path.join(REPO_ROOT, 'vite.config.ts'),
                server: { port: 0, host: '127.0.0.1' },
                logLevel: 'silent',
            });
            await devServer.listen();
            try {
                const addr = devServer.httpServer?.address();
                if (!addr || typeof addr === 'string') {
                    throw new Error('Expected ephemeral TCP port from Vite dev server');
                }
                const result = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
                    let responseStarted = false;
                    let settled = false;
                    const req = http.request({
                        hostname: '127.0.0.1',
                        port: addr.port,
                        path: '/__dgds_trace',
                        method: 'POST',
                        headers: {
                            'content-type': 'application/x-ndjson',
                            'transfer-encoding': 'chunked',
                        },
                    });
                    req.on('response', (res) => {
                        responseStarted = true;
                        let body = '';
                        res.setEncoding('utf8');
                        res.on('data', (chunk: string) => {
                            body += chunk;
                        });
                        res.on('end', () => {
                            if (!settled) {
                                settled = true;
                                resolve({ statusCode: res.statusCode ?? 0, body });
                            }
                            req.destroy();
                        });
                        res.on('error', (err) => {
                            if (!settled) {
                                settled = true;
                                reject(err);
                            }
                        });
                    });
                    req.on('error', (err) => {
                        if (!settled) {
                            settled = true;
                            reject(err);
                        }
                    });
                    const oneMiB = Buffer.alloc(1024 * 1024, 0x7b);
                    let sentMiB = 0;
                    const writeNext = () => {
                        if (responseStarted) return;
                        if (sentMiB >= 18) {
                            req.end();
                            return;
                        }
                        sentMiB += 1;
                        if (!req.write(oneMiB)) {
                            req.once('drain', writeNext);
                        } else {
                            setImmediate(writeNext);
                        }
                    };
                    writeNext();
                });

                expect(result.statusCode).toBe(413);
                expect(JSON.parse(result.body)).toEqual({ error: 'Trace payload exceeds maximum size.' });
            } finally {
                await devServer.close();
            }
        });

        it('[cli] F2-T2-08: dev /__dgds_trace ignores out-of-order stale revisions and serializes atomic writes', async () => {
            const sandbox = createTempSandbox('vite-trace-order-');
            const devServer = await createServer({
                configFile: path.join(REPO_ROOT, 'vite.config.ts'),
                root: sandbox.dir,
                server: { port: 0, host: '127.0.0.1' },
                logLevel: 'silent',
            });
            await devServer.listen();
            try {
                const addr = devServer.httpServer?.address();
                if (!addr || typeof addr === 'string') {
                    throw new Error('Expected ephemeral TCP port from Vite dev server');
                }
                const endpoint = `http://127.0.0.1:${addr.port}/__dgds_trace`;
                const traceId = 'ordered-session-1';
                const newerBody = '{"sequence":0,"type":"runtime-stop"}\n{"sequence":1,"type":"session-stop"}\n';
                const staleBody = '{"sequence":0,"type":"runtime-stop"}\n';

                const newerRes = await fetch(endpoint, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/x-ndjson',
                        'x-dgds-trace-id': traceId,
                        'x-dgds-trace-seq': '2',
                    },
                    body: newerBody,
                });
                expect(newerRes.status).toBe(200);
                expect(await newerRes.json()).toEqual({ path: `traces/${traceId}.jsonl` });

                const staleRes = await fetch(endpoint, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/x-ndjson',
                        'x-dgds-trace-id': traceId,
                        'x-dgds-trace-seq': '1',
                    },
                    body: staleBody,
                });
                expect(staleRes.status).toBe(200);
                expect(await staleRes.json()).toEqual({ path: `traces/${traceId}.jsonl`, skipped: true });

                const destPath = sandbox.path(`traces/${traceId}.jsonl`);
                expect(fs.readFileSync(destPath, 'utf8')).toBe(newerBody);

                // Concurrent unsequenced or sequenced writes for the same recording leave valid JSONL and zero .tmp files.
                const concurrentId = 'concurrent-session-2';
                const payloads = Array.from(
                    { length: 8 },
                    (_, idx) =>
                        Array.from({ length: 250 }, (__, line) =>
                            JSON.stringify({ sequence: line, batch: idx, padding: 'x'.repeat(64) }),
                        ).join('\n') + '\n',
                );
                const responses = await Promise.all(
                    payloads.map((body) =>
                        fetch(endpoint, {
                            method: 'POST',
                            headers: {
                                'content-type': 'application/x-ndjson',
                                'x-dgds-trace-id': concurrentId,
                            },
                            body,
                        }),
                    ),
                );
                for (const res of responses) {
                    expect(res.status).toBe(200);
                }

                const concurrentPath = sandbox.path(`traces/${concurrentId}.jsonl`);
                const written = fs.readFileSync(concurrentPath, 'utf8');
                expect(payloads).toContain(written);
                for (const line of written.trimEnd().split('\n')) {
                    expect(() => JSON.parse(line)).not.toThrow();
                }
                const traceEntries = fs.readdirSync(sandbox.path('traces'));
                expect(traceEntries.some((entry) => entry.endsWith('.tmp'))).toBe(false);
            } finally {
                await devServer.close();
            }
        });
    });
});
