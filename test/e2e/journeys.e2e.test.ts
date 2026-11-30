import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
    dumpADSScripts,
    dumpAvailableTypes,
    dumpImages,
    dumpMovieScripts,
    dumpResourceEntriesCompressed,
    dumpResourceIndex,
    dumpSamples,
} from '../../src/cli/dump-writer.ts';
import { extractTscompArchive, toArrayBuffer } from '../../src/dgds/archive/tscomp.ts';
import { loadResources } from '../../src/dgds/resource.ts';
import { buildSyntheticArchiveBundle } from './fixtures/synthetic-archive.ts';
import { buildSyntheticDgds, JOHNNY_SAMPLE_OFFSETS } from './fixtures/synthetic-dgds.ts';
import {
    openBrowserSession,
    startDevServer,
    startPreviewServer,
    type BrowserSession,
    type EphemeralServer,
} from './support/browser-harness.ts';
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

let server: EphemeralServer;
const activeSessions = new Set<BrowserSession>();
const activeServers = new Set<EphemeralServer>();

const trackSession = async (prefix: string): Promise<BrowserSession> => {
    const session = await openBrowserSession({ prefix });
    activeSessions.add(session);
    return session;
};

const trackServer = async (srv: EphemeralServer): Promise<EphemeralServer> => {
    activeServers.add(srv);
    return srv;
};

beforeAll(async () => {
    server = await startPreviewServer();
});

afterEach(async () => {
    for (const session of activeSessions) {
        await session.close();
    }
    activeSessions.clear();
    for (const srv of activeServers) {
        await srv.close();
    }
    activeServers.clear();
    cleanupAllSandboxes();
});

afterAll(async () => {
    await server.close();
});

describe('Tier 4 — Real-World Application Journeys', () => {
    it('[browser] T4-01: first-time floppy upload -> IDB reload -> playback -> Timeline visit -> Settings/CRT -> Share URL restore', async () => {
        const sandbox = createTempSandbox('t4-01-');
        const bundle = buildSyntheticArchiveBundle();
        const zipPath = sandbox.writeFile('johnny-synthetic.zip', bundle.zipBytes);
        const browser = await trackSession('t4-01');

        // 1. Clean checkout boot -> #data-error.visible
        await browser.open(server.url);
        await browser.waitForSelector('#data-error.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");

        // 2. Upload synthetic .zip -> reloads to #start-overlay.visible
        await browser.upload('#file-picker', zipPath);
        await browser.waitForSelector('#start-overlay.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");

        // 3. Start playback & verify non-blank frames
        await browser.setViewport(1280, 800, 1);
        await browser.click('#start-play-btn');
        await browser.waitForSelector('#enhanced-hud');
        await browser.waitForFn(`(() => {
            const c = document.querySelector('#mainCanvas');
            const ctx = c?.getContext('2d');
            if (!ctx) return false;
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < d.length; i += 4) {
                if (d[i] || d[i + 1] || d[i + 2]) return true;
            }
            return false;
        })()`);

        // 4. Reload persists boot straight from BottleDGDS without re-upload
        await browser.open(server.url);
        await browser.waitForSelector('#start-overlay.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");
        expect(await browser.eval<boolean>(`Boolean(document.querySelector('#data-error.visible'))`)).toBe(false);
        await browser.click('#start-play-btn');
        await browser.waitForSelector('#enhanced-hud');

        // 5. Open Timeline, pick a place & day, observe #timeline-clock-notice, and Go back
        await browser.press('Space');
        await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
        await browser.press('t');
        await browser.waitForSelector('button.island-map-place[data-place="fishing"]');
        await browser.click('button.island-map-place[data-place="fishing"]');
        await browser.waitForSelector('aside.island-map-panel ul.island-diary-picks');
        await browser.click('button.island-map-day[data-focus="day:3"]');
        await browser.waitForSelector('button[data-focus="start-day"]');
        await browser.eval(`document.querySelector('button[data-focus="start-day"]').click()`);
        await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === false");
        await browser.click('#timeline-go-back');
        await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === true");
        // Going back from a Timeline-initiated visit returns to the Timeline map; close it before opening Settings.
        await browser.waitForFn(
            "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'false'",
        );
        await browser.click('.scene-flow-close');
        await browser.waitForFn(
            "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'true'",
        );

        // 6. Open Settings, switch CRT look to vga, mute sound, set scaling integer, reload & confirm persistence
        await browser.eval(
            `document.activeElement?.blur?.(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));`,
        );
        await browser.waitForFn("document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'");
        await browser.select('#jc-crt-look', 'vga');
        await browser.select('#jc-setting-sound', 'off');
        await browser.click('#settings-fine-tuning summary');
        await browser.waitForFn("document.querySelector('#settings-fine-tuning')?.open === true");
        await browser.select('#jc-setting-scale', 'integer');
        await browser.click('.settings-done');
        await browser.waitForFn("document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'true'");

        await browser.open(server.url);
        await browser.waitForSelector('#start-overlay.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");

        // 7. Navigate to share URL and confirm target scene + persisted settings restore end-to-end
        await browser.open('about:blank');
        await browser.open(`${server.url}/#stage=ACTIVITY.ADS:1&day=3&mode=preview`);
        await browser.waitForSelector('#start-overlay.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");

        const restored = await browser.eval<{
            logDay: string;
            sound: string;
            crtActive: boolean;
            crtPref: string | null;
            scalePref: string | null;
        }>(`(async () => {
            document.querySelector('#start-play-btn')?.click();
            const deadline = Date.now() + 6000;
            while (Date.now() < deadline) {
                const hud = document.querySelector('#enhanced-hud');
                const overlayVisible = document.querySelector('#start-overlay')?.classList.contains('visible');
                const logDay = document.querySelector('#jc-log-day')?.textContent ?? '';
                const crtActive = Boolean(document.querySelector('#root')?.classList.contains('jc-crt-active'));
                if (hud && !overlayVisible && logDay === 'Day 3 of 11' && crtActive) {
                    return {
                        logDay,
                        sound: document.querySelector('#jc-deck-sound .jc-control-state')?.textContent ?? '',
                        crtActive,
                        crtPref: localStorage.getItem('jc-crt-v1'),
                        scalePref: localStorage.getItem('jc-scale-mode'),
                    };
                }
                await new Promise((r) => setTimeout(r, 20));
            }
            return {
                logDay: document.querySelector('#jc-log-day')?.textContent ?? '',
                sound: document.querySelector('#jc-deck-sound .jc-control-state')?.textContent ?? '',
                crtActive: Boolean(document.querySelector('#root')?.classList.contains('jc-crt-active')),
                crtPref: localStorage.getItem('jc-crt-v1'),
                scalePref: localStorage.getItem('jc-scale-mode'),
            };
        })()`);

        expect(restored.logDay).toBe('Day 3 of 11');
        expect(restored.sound).toBe('OFF');
        expect(restored.crtActive).toBe(true);
        expect(JSON.parse(restored.crtPref ?? '{}')).toMatchObject({ model: 'vga', enabled: true });
        expect(restored.scalePref).toBe('integer');
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T4-02: end-to-end CLI & build delivery pipeline (extract -> dump-writer -> vite build -> vite preview)', async () => {
        const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
        const beforeDumps = snapshotDirState(REPO_DUMPS_DIR);
        const sandbox = createTempSandbox('t4-02-');
        const emptyDataDir = sandbox.path('empty-data');
        const emptyDumpDir = sandbox.path('empty-dumps');
        fs.mkdirSync(emptyDataDir, { recursive: true });
        const bundle = buildSyntheticArchiveBundle();
        const zipPath = sandbox.writeFile('synthetic-johnny.zip', bundle.zipBytes);

        // 1. CLI extract enforces strict SHA-256 on synthetic ZIP
        const extractRes = await runNode(['src/extract.ts', zipPath]);
        expect(extractRes.exitCode).toBe(1);
        expect(extractRes.stderr).toMatch(/Unsupported or corrupted ZIP|SHA-256/i);

        // 2. Shared tscomp unpacker (strictHash: false) recovers exact bytes
        const extracted = await extractTscompArchive(bundle.zipBytes, 'synthetic-johnny.zip', ARCHIVE_SPEC);
        expect(new Uint8Array(extracted['RESOURCE.MAP']!)).toEqual(bundle.dgds.resourceMap);
        expect(new Uint8Array(extracted['RESOURCE.001']!)).toEqual(bundle.dgds.resource001);
        expect(new Uint8Array(extracted['SCRANTIC.SCR']!)).toEqual(bundle.dgds.scranticScr);

        // 3. dump-writer outputs expected artifacts in os.tmpdir() without touching repo public/data/ or dumps/
        const resindex = loadResources(
            toArrayBuffer(new Uint8Array(extracted['RESOURCE.MAP']!)),
            toArrayBuffer(new Uint8Array(extracted['RESOURCE.001']!)),
        );
        dumpSamples(sandbox.dir, extracted['SCRANTIC.SCR']!, JOHNNY_SAMPLE_OFFSETS);
        dumpResourceIndex(sandbox.dir, resindex);
        dumpResourceEntriesCompressed(sandbox.dir, resindex);
        dumpAvailableTypes(sandbox.dir, resindex);
        dumpImages(sandbox.dir, resindex);
        dumpMovieScripts(sandbox.dir, resindex);
        dumpADSScripts(sandbox.dir, resindex);

        expect(sandbox.exists('dump/resindex.json')).toBe(true);
        expect(sandbox.exists('dump/restypes.json')).toBe(true);
        expect(sandbox.exists('dump/images/BACKGRND.BMP_img_0.json')).toBe(true);
        expect(sandbox.exists('dump/scripts/MIN.TTM_script.txt')).toBe(true);
        expect(sandbox.exists('dump/riffs/sample1.wav')).toBe(true);

        const dumpCliRes = await runNode(['src/dump.ts'], {
            env: { JOHNNY_DATA_DIR: emptyDataDir, JOHNNY_DUMP_DIR: emptyDumpDir },
        });
        expect(dumpCliRes.exitCode).toBe(1);
        expect(dumpCliRes.stderr).toMatch(/ENOENT/i);
        expect(fs.existsSync(emptyDumpDir)).toBe(false);

        // 4. Production build -> vite preview -> synthetic ZIP import on built dist/
        const buildRes = await runPnpm(['run', 'build'], { timeoutMs: 60_000 });
        expect(buildRes.exitCode).toBe(0);
        expect(fs.existsSync(path.join(REPO_ROOT, 'dist', 'data'))).toBe(false);

        const preview = await trackServer(await startPreviewServer());
        const browser = await trackSession('t4-02');
        await browser.open(preview.url);
        await browser.waitForSelector('#data-error.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");

        await browser.upload('#file-picker', zipPath);
        await browser.waitForSelector('#start-overlay.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");
        await browser.click('#start-play-btn');
        await browser.waitForSelector('#enhanced-hud');

        expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        expect(snapshotDirState(REPO_DUMPS_DIR)).toEqual(beforeDumps);
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T4-03: screensaver kiosk (?saver&faithfulRng=on) auto-starts, idles after 3s, wakes on pointermove, and exits on Esc', async () => {
        const dgds = buildSyntheticDgds();
        const browser = await trackSession('t4-03');

        await browser.seedSyntheticArchive(dgds, {
            serverUrl: server.url,
            targetUrl: `${server.url}/?saver&faithfulRng=on`,
            waitForSelector: null,
        });
        await browser.waitForFn("document.body.classList.contains('jc-saver')");
        await browser.waitForFn("!document.querySelector('#jc-loading')");

        await browser.waitForFn(`(() => {
            const c = document.querySelector('#mainCanvas');
            const ctx = c?.getContext('2d');
            if (!ctx) return false;
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < d.length; i += 4) {
                if (d[i] || d[i + 1] || d[i + 2]) return true;
            }
            return false;
        })()`);

        const initial = await browser.eval<{
            startVisible: boolean;
            fullView: boolean;
            saver: boolean;
        }>(`({
            startVisible: Boolean(document.querySelector('#start-overlay.visible')),
            fullView: document.body.classList.contains('jc-full-view'),
            saver: document.body.classList.contains('jc-saver'),
        })`);
        expect(initial).toEqual({ startVisible: false, fullView: true, saver: true });

        // Wait >= 3100ms for jc-saver-idle
        await browser.waitMs(3200);
        await browser.waitForFn("document.body.classList.contains('jc-saver-idle')");
        const idleState = await browser.eval<{
            cursor: string;
            settingsCogVisible: boolean;
            timelineCogVisible: boolean;
        }>(`({
            cursor: getComputedStyle(document.body).cursor,
            settingsCogVisible: Boolean(document.querySelector('#settings-cog')?.classList.contains('is-visible')),
            timelineCogVisible: Boolean(document.querySelector('#scene-flow-cog')?.classList.contains('is-visible')),
        })`);
        expect(idleState.cursor).toBe('none');
        expect(idleState.settingsCogVisible).toBe(false);
        expect(idleState.timelineCogVisible).toBe(false);

        // Pointer wake clears jc-saver-idle
        await browser.eval(
            `window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 160, clientY: 160 }))`,
        );
        await browser.waitForFn("!document.body.classList.contains('jc-saver-idle')");

        // Esc exits saver cleanly while preserving ?faithfulRng=on
        await browser.press('Escape');
        await browser.waitForFn("!document.body.classList.contains('jc-full-view')");

        const afterExit = await browser.eval<{
            saver: boolean;
            deckVisible: boolean;
            search: string;
        }>(`({
            saver: document.body.classList.contains('jc-saver'),
            deckVisible: document.body.classList.contains('jc-deck-visible'),
            search: window.location.search,
        })`);
        expect(afterExit).toEqual({
            saver: false,
            deckVisible: true,
            search: '?faithfulRng=on',
        });

        const logs = await browser.console();
        expect(logs.some((m) => m.includes('Faithful RNG unavailable'))).toBe(false);
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T4-04: authoring & debugging workflow (Timeline stepper preview + D panel + JSONL trace export + Go back)', async () => {
        const dgds = buildSyntheticDgds();
        const browser = await trackSession('t4-04');

        await browser.seedSyntheticArchive(dgds, {
            serverUrl: server.url,
            targetUrl: `${server.url}/?debug`,
        });
        await browser.waitForFn("!document.querySelector('#jc-loading')");
        await browser.click('#start-play-btn');
        await browser.waitForSelector('#enhanced-hud');
        await browser.press('Space');
        await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");

        // 1. Open Timeline -> open Stepper detail -> confirm ol.scene-flow-outline and 3-canvas preview
        await browser.press('t');
        await browser.waitForSelector('button.island-map-day[data-focus="day:2"]');
        await browser.click('button.island-map-day[data-focus="day:2"]');
        await browser.waitForSelector('button[data-focus="day-detail"]');
        await browser.click('button[data-focus="day-detail"]');
        await browser.waitForSelector('ol.scene-flow-outline');
        await browser.waitForFn("document.querySelectorAll('.scene-flow-preview-stage canvas').length === 3");

        const previewState = await browser.eval<{ count: number; nonBlank: boolean }>(`(() => {
            const canvases = [...document.querySelectorAll('.scene-flow-preview-stage canvas')];
            let nonBlank = false;
            for (const c of canvases) {
                const ctx = c.getContext('2d');
                if (ctx && c.width > 0 && c.height > 0) {
                    const d = ctx.getImageData(0, 0, c.width, c.height).data;
                    for (let i = 0; i < d.length; i += 4) {
                        if (d[i] || d[i + 1] || d[i + 2] || d[i + 3]) {
                            nonBlank = true;
                            break;
                        }
                    }
                }
                if (nonBlank) break;
            }
            return { count: canvases.length, nonBlank };
        })()`);
        expect(previewState).toEqual({ count: 3, nonBlank: true });

        await browser.click('.scene-flow-close');
        await browser.waitForFn(
            "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'true'",
        );

        // 2. Open Developer Panel (D), pick FISHING.ADS & tagId, run Start Debug Run
        await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
        await browser.waitForSelector('#debug-menu.is-open');

        await browser.eval(`(() => {
            const selects = document.querySelectorAll('#debug-menu select');
            selects[0].value = 'FISHING.ADS';
            selects[0].dispatchEvent(new Event('change', { bubbles: true }));
            const btns = [...document.querySelectorAll('#debug-menu button')];
            btns.find((b) => b.textContent === 'Start Debug Run')?.click();
        })()`);
        await browser.waitForFn(
            "document.querySelector('[data-debug-status=\"sequence\"]')?.textContent?.includes('FISHING.ADS')",
        );

        // Also start a band-pinned visit via hashchange so #timeline-clock-notice reflects the temporary visit
        await browser.eval(`window.location.hash = '#stage=FISHING.ADS:1&day=4&mode=preview&time=early'`);
        await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === false");

        // 3. Intercept blob download and verify JSONL trace export
        await browser.eval(`(() => {
            const origCreate = URL.createObjectURL.bind(URL);
            const origClick = HTMLAnchorElement.prototype.click;
            window.__e2eBlobMap = new Map();
            window.__e2eDownload = null;
            URL.createObjectURL = (blob) => {
                const url = origCreate(blob);
                window.__e2eBlobMap.set(url, blob);
                return url;
            };
            HTMLAnchorElement.prototype.click = function () {
                const blob = window.__e2eBlobMap.get(this.href);
                window.__e2eDownload = {
                    download: this.download,
                    mime: blob?.type ?? '',
                    textPromise: blob ? blob.text() : Promise.resolve(''),
                };
                if (this.download && blob) {
                    return;
                }
                return origClick.apply(this, arguments);
            };
        })()`);

        await browser.eval(`document.querySelector('#debug-menu > button.debug-control').click()`);
        await browser.waitForFn('Boolean(window.__e2eDownload)');

        const exported = await browser.eval<{ download: string; mime: string; text: string }>(`(async () => ({
            download: window.__e2eDownload.download,
            mime: window.__e2eDownload.mime,
            text: await window.__e2eDownload.textPromise,
        }))()`);
        expect(exported.download).toMatch(/^dgds-.*\.jsonl$/);
        expect(exported.mime).toBe('application/x-ndjson');

        const parsedEvents = exported.text
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(parsedEvents.length).toBeGreaterThan(0);

        // 4. Click #timeline-go-back and confirm return to live progression
        await browser.click('#timeline-go-back');
        await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === true");
        expect(await browser.eval<boolean>(`document.body.classList.contains('jc-deck-visible')`)).toBe(true);
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T4-05: hardware, viewport & storage resilience (blocked localStorage + no AudioContext + VGA floor + WebGL loss + 4096 DPR clamp)', async () => {
        const sandbox = createTempSandbox('t4-05-');
        const resilienceInit = sandbox.writeFile(
            'resilience-init.js',
            `const blockIfFlagged = (orig) => function (...args) {
                if (window.name === '__e2e_block_ls') {
                    throw new DOMException('localStorage blocked', 'SecurityError');
                }
                return orig.apply(this, args);
            };
            Storage.prototype.getItem = blockIfFlagged(Storage.prototype.getItem);
            Storage.prototype.setItem = blockIfFlagged(Storage.prototype.setItem);
            Storage.prototype.removeItem = blockIfFlagged(Storage.prototype.removeItem);

            Object.defineProperty(window, 'AudioContext', { value: undefined, configurable: true, writable: true });
            Object.defineProperty(window, 'webkitAudioContext', { value: undefined, configurable: true, writable: true });

            const origGetContext = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function (type, attrs) {
                const ctx = origGetContext.call(this, type, attrs);
                if (ctx && (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl')) {
                    const ext = ctx.getExtension('WEBGL_lose_context');
                    if (ext) window.__e2eLoseExt = ext;
                }
                return ctx;
            };`,
        );

        const dgds = buildSyntheticDgds();
        const browser = await trackSession('t4-05');

        await browser.open(undefined, { initScripts: [resilienceInit] });
        await browser.seedSyntheticArchive(dgds, { serverUrl: server.url, waitForSelector: null });
        await browser.eval(`window.name = '__e2e_block_ls'`);
        await browser.open(server.url);
        await browser.waitForSelector('#start-overlay.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");
        await browser.setViewport(1280, 800, 1);

        await browser.click('#start-play-btn');
        await browser.waitForSelector('#enhanced-hud');

        // Enable VGA CRT under blocked localStorage
        await browser.press('s');
        await browser.waitForFn("document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'");
        await browser.select('#jc-crt-look', 'vga');

        const saveWarn = await browser.eval<{ hidden: boolean; text: string }>(`({
            hidden: Boolean(document.querySelector('[data-crt-save-status]')?.hidden),
            text: document.querySelector('[data-crt-save-status]')?.textContent ?? '',
        })`);
        expect(saveWarn).toEqual({
            hidden: false,
            text: 'Changes could not be saved in this browser.',
        });

        await browser.click('.settings-done');
        await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");

        // 1. Shrink viewport below 160x120 -> VGA floor notice, then recover at 1280x800
        await browser.setViewport(120, 90, 1);
        await browser.waitForFn("!document.querySelector('#root')?.classList.contains('jc-crt-active')");
        expect(
            await browser.eval<string>(`document.querySelector('.johnny-picture [role="status"]')?.textContent ?? ''`),
        ).toBe('VGA needs at least 160×120 output pixels. Showing the normal picture.');

        await browser.setViewport(1280, 800, 1);
        await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");

        // 2. WebGL context loss -> fallback -> restore -> recovery
        await browser.waitForFn('Boolean(window.__e2eLoseExt)');
        await browser.eval(`window.__e2eLoseExt.loseContext()`);
        await browser.waitForFn("!document.querySelector('#root')?.classList.contains('jc-crt-active')");

        await browser.eval(`window.__e2eLoseExt.restoreContext()`);
        await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");

        // 3. 4096x2160 dpr=3 -> backing buffer clamps <= 4096
        await browser.setViewport(4096, 2160, 3);
        await browser.waitMs(250);
        const clampedDims = await browser.eval<{ w: number; h: number }>(`(() => {
            const c = document.querySelector('#johnny-crt-output');
            return { w: c?.width ?? 0, h: c?.height ?? 0 };
        })()`);
        expect(clampedDims.w).toBeGreaterThan(0);
        expect(clampedDims.w).toBeLessThanOrEqual(4096);
        expect(clampedDims.h).toBeLessThanOrEqual(4096);

        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T4-06: Presentation Lab, Story-Mix & Oracle ecosystem verification (isolated empty-data)', async () => {
        const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
        const sandbox = createTempSandbox('t4-06-');
        const emptyDataDir = sandbox.path('empty-data');
        fs.mkdirSync(emptyDataDir, { recursive: true });

        const labTests = fs
            .readdirSync(path.join(REPO_ROOT, 'tools', 'presentation-lab'))
            .filter((f) => f.endsWith('.test.mjs'))
            .map((f) => path.join('tools', 'presentation-lab', f));
        const labRes = await runNode(['--test', ...labTests]);
        expect(labRes.exitCode).toBe(0);

        const oracleRes = await runNode(['tools/faithfulness-oracle/compare-lifespans.selftest.mjs']);
        expect(oracleRes.exitCode).toBe(0);

        const simRes = await runNode([
            'tools/story-mix/simulate.mjs',
            '--archive',
            sandbox.path('empty-data', 'SCRANTIC.SCR'),
            '--batches',
            '2',
        ]);
        expect(simRes.exitCode).toBe(0);
        expect(simRes.stdout).toContain('== math: 352 batches');

        const faithfulRes = await runPnpm(['run', 'test:faithful'], {
            env: { JOHNNY_DATA_DIR: emptyDataDir },
        });
        expect(faithfulRes.exitCode).toBe(0);
        expect(faithfulRes.stdout).toMatch(/1 passed/);
        expect(faithfulRes.stdout).toMatch(/65 skipped/);

        const goldenRes = await runPnpm(['run', 'test:golden'], {
            env: { JOHNNY_DATA_DIR: emptyDataDir },
        });
        expect(goldenRes.exitCode).toBe(0);
        expect(goldenRes.stdout).toMatch(/skipped/i);
        expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);

        const devServer = await trackServer(await startDevServer({ emptyPublic: true }));
        const integrationRes = await runNode(['tools/presentation-lab/check-integration.mjs'], {
            env: { LAB_URL: devServer.url },
            timeoutMs: 60_000,
        });
        expect(integrationRes.exitCode).toBe(0);
        const parsed = JSON.parse(integrationRes.stdout) as {
            modelChecks: string[];
            checks: string[];
        };
        expect(parsed.modelChecks).toEqual(['vga', 'lottes']);
        expect(parsed.checks.length).toBeGreaterThanOrEqual(10);
    });
});
