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
import { cleanupAllSandboxes, createTempSandbox, REPO_ROOT, runPnpm, snapshotDirState } from './support/cli-sandbox.ts';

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

const bootToLivePlayback = async (
    browser: BrowserSession,
    options: {
        targetUrl?: string;
        localStorage?: Record<string, string>;
        dgds?: ReturnType<typeof buildSyntheticDgds>;
    } = {},
): Promise<void> => {
    const dgds = options.dgds ?? buildSyntheticDgds();
    await browser.seedSyntheticArchive(dgds, {
        serverUrl: server.url,
        targetUrl: options.targetUrl,
        localStorage: options.localStorage,
    });
    await browser.waitForFn("!document.querySelector('#jc-loading')");
    await browser.click('#start-play-btn');
    await browser.waitForSelector('#enhanced-hud');
    await browser.waitForFn("!document.querySelector('#start-overlay.visible')");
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

describe('Tier 3 — Cross-Feature Pairwise Combinations', () => {
    it('[browser] T3-01: F8 #stage= deep link preserves F7 persisted VGA CRT, mute, and integer scale settings', async () => {
        const dgds = buildSyntheticDgds();
        const browser = await trackSession('t3-01');

        await browser.seedSyntheticArchive(dgds, { serverUrl: server.url });
        await browser.waitForFn("!document.querySelector('#jc-loading')");
        await browser.click('#start-settings-btn');
        await browser.waitForFn("document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'");

        await browser.select('#jc-crt-look', 'vga');
        await browser.select('#jc-setting-sound', 'off');
        await browser.click('#settings-fine-tuning summary');
        await browser.waitForFn("document.querySelector('#settings-fine-tuning')?.open === true");
        await browser.select('#jc-setting-scale', 'integer');
        await browser.click('.settings-done');
        await browser.waitForFn("document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'true'");

        // Navigate directly to deep link via full document load
        await browser.open('about:blank');
        await browser.open(`${server.url}/#stage=FISHING.ADS:1&day=7&mode=preview`);
        await browser.waitForSelector('#start-overlay.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");
        await browser.setViewport(1280, 800, 1);

        // Start playback and sample Day 7 FISHING.ADS + persisted settings in one in-page poll
        const result = await browser.eval<{
            logDay: string;
            stage: string;
            hash: string;
            soundState: string;
            soundPressed: string | null;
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
                const stage = document.querySelector('#enhanced-hud-stage')?.textContent ?? '';
                const hash = window.location.hash;
                const crtActive = Boolean(document.querySelector('#root')?.classList.contains('jc-crt-active'));
                if (hud && !overlayVisible && logDay === 'Day 7 of 11' && stage.includes('Day 7') && crtActive) {
                    return {
                        logDay,
                        stage,
                        hash,
                        soundState: document.querySelector('#jc-deck-sound .jc-control-state')?.textContent ?? '',
                        soundPressed: document.querySelector('#jc-deck-sound')?.getAttribute('aria-pressed') ?? null,
                        crtActive,
                        crtPref: localStorage.getItem('jc-crt-v1'),
                        scalePref: localStorage.getItem('jc-scale-mode'),
                    };
                }
                await new Promise((r) => setTimeout(r, 20));
            }
            return {
                logDay: document.querySelector('#jc-log-day')?.textContent ?? '',
                stage: document.querySelector('#enhanced-hud-stage')?.textContent ?? '',
                hash: window.location.hash,
                soundState: document.querySelector('#jc-deck-sound .jc-control-state')?.textContent ?? '',
                soundPressed: document.querySelector('#jc-deck-sound')?.getAttribute('aria-pressed') ?? null,
                crtActive: Boolean(document.querySelector('#root')?.classList.contains('jc-crt-active')),
                crtPref: localStorage.getItem('jc-crt-v1'),
                scalePref: localStorage.getItem('jc-scale-mode'),
            };
        })()`);

        expect(result.logDay).toBe('Day 7 of 11');
        expect(result.stage).toContain('Day 7');
        expect(result.hash).toContain('day=7');
        expect(result.soundState).toBe('OFF');
        expect(result.soundPressed).toBe('false');
        expect(result.crtActive).toBe(true);
        expect(JSON.parse(result.crtPref ?? '{}')).toMatchObject({ model: 'vga', enabled: true });
        expect(result.scalePref).toBe('integer');
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T3-02: F8 ?saver + F5 full-view/idle + F9 ?faithfulRng=on auto-starts, idles, and exits cleanly on Esc', async () => {
        const dgds = buildSyntheticDgds();
        const browser = await trackSession('t3-02');

        await browser.seedSyntheticArchive(dgds, {
            serverUrl: server.url,
            targetUrl: `${server.url}/?saver&faithfulRng=on`,
            waitForSelector: null,
        });
        await browser.waitForFn("document.body.classList.contains('jc-saver')");
        await browser.waitForFn("!document.querySelector('#jc-loading')");

        const activeState = await browser.eval<{
            startVisible: boolean;
            fullView: boolean;
            saver: boolean;
        }>(`({
            startVisible: Boolean(document.querySelector('#start-overlay.visible')),
            fullView: document.body.classList.contains('jc-full-view'),
            saver: document.body.classList.contains('jc-saver'),
        })`);
        expect(activeState).toEqual({ startVisible: false, fullView: true, saver: true });

        await browser.waitMs(3200);
        await browser.waitForFn("document.body.classList.contains('jc-saver-idle')");
        expect(await browser.eval<string>(`getComputedStyle(document.body).cursor`)).toBe('none');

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

    it('[browser] T3-03: F9 Debug Panel (D) + F6 Clock Notice (#timeline-clock-notice) + Return-to-Live restore prior day/queue', async () => {
        const browser = await trackSession('t3-03');
        await bootToLivePlayback(browser);

        // Pause so short synthetic gags stay on the initial Day 1 queue while testing visits
        await browser.press('Space');
        await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
        const initialDay = await browser.eval<string>(`document.querySelector('#jc-log-day')?.textContent ?? ''`);
        expect(initialDay).toBe('Day 1 of 11');

        // 1. Open Debug Panel (D), select FISHING.ADS + Day 9 + Start Debug Run
        await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
        await browser.waitForSelector('#debug-menu.is-open');

        await browser.eval(`(() => {
            const selects = document.querySelectorAll('#debug-menu select');
            const scriptSel = selects[0];
            scriptSel.value = 'FISHING.ADS';
            scriptSel.dispatchEvent(new Event('change', { bubbles: true }));
            const daySel = document.querySelector('[data-debug-control="story-day"]');
            daySel.value = '9';
            daySel.dispatchEvent(new Event('change', { bubbles: true }));
            const btns = [...document.querySelectorAll('#debug-menu button')];
            btns.find((b) => b.textContent === 'Start Debug Run')?.click();
        })()`);

        await browser.waitForFn(
            "document.querySelector('[data-debug-status=\"sequence\"]')?.textContent?.includes('Chapter 9')",
        );
        expect(await browser.eval<string>(`document.querySelector('#jc-log-day')?.textContent ?? ''`)).toBe(
            'Day 9 of 11',
        );

        // Close debug panel and open Timeline Day 9 (with band) to engage #timeline-clock-notice while Day 1 remains held
        await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
        await browser.waitForFn("!document.querySelector('#debug-menu')?.classList.contains('is-open')");

        await browser.press('t');
        await browser.waitForSelector('button.island-map-day[data-focus="day:9"]');
        await browser.click('button.island-map-day[data-focus="day:9"]');
        await browser.waitForSelector('button[data-focus="start-day"]');
        await browser.eval(`document.querySelector('button[data-focus="start-day"]').click()`);

        await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === false");
        const noticeText = await browser.eval<string>(
            `document.querySelector('#timeline-clock-notice')?.textContent ?? ''`,
        );
        expect(noticeText).toContain('Visiting Day 9');

        await browser.click('#timeline-go-back');
        await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === true");
        expect(await browser.eval<string>(`document.querySelector('#jc-log-day')?.textContent ?? ''`)).toBe(initialDay);
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T3-04: F3 FAT12 .ima drop import + F4 live playback + F7 CRT Creative/VGA/Lottes/Off shader switching', async () => {
        const bundle = buildSyntheticArchiveBundle();
        const browser = await trackSession('t3-04');

        await browser.open(server.url);
        await browser.waitForSelector('#data-error.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");

        await browser.dropFile(bundle.imaBytes, 'JOHNNY.IMA');
        await browser.waitForSelector('#start-overlay.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");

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

        await browser.press('s');
        await browser.waitForFn("document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'");
        await browser.eval(`document.querySelector('.johnny-crt').open = true`);

        const readCrt = () =>
            browser.eval<{ active: boolean; hasOutput: boolean }>(`({
                active: Boolean(document.querySelector('#root')?.classList.contains('jc-crt-active')),
                hasOutput: Boolean(document.querySelector('#johnny-crt-output')),
            })`);

        // Creative -> VGA -> Lottes -> Off
        await browser.select('#jc-crt-look', 'balanced');
        await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");
        expect(await readCrt()).toEqual({ active: true, hasOutput: true });

        await browser.select('#jc-crt-look', 'vga');
        await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");
        expect(await readCrt()).toEqual({ active: true, hasOutput: true });

        await browser.select('#jc-crt-look', 'lottes');
        await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");
        expect(await readCrt()).toEqual({ active: true, hasOutput: true });

        await browser.select('#jc-crt-look', 'original');
        await browser.waitForFn("!document.querySelector('#root')?.classList.contains('jc-crt-active')");
        expect(await readCrt()).toEqual({ active: false, hasOutput: false });

        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T3-05: F5 receding shelf (B) + peek + Island Log (#jc-log) + Esc restores focus to #jc-shelf-handle', async () => {
        const browser = await trackSession('t3-05');
        await bootToLivePlayback(browser);

        await browser.press('b');
        await browser.waitForFn("document.body.classList.contains('jc-shelf-receded')");

        await browser.focus('#jc-deck-log');
        await browser.waitForFn("document.querySelector('#enhanced-hud')?.classList.contains('is-shelf-peeking')");

        await browser.click('#jc-deck-log');
        await browser.waitForFn("document.querySelector('#jc-log')?.hidden === false");

        // First Esc tucks peeking shelf (and focuses #jc-shelf-handle); second Esc closes #jc-log and keeps focus on #jc-shelf-handle
        await browser.press('Escape');
        await browser.waitForFn("!document.querySelector('#enhanced-hud')?.classList.contains('is-shelf-peeking')");
        await browser.press('Escape');
        await browser.waitForFn("document.querySelector('#jc-log')?.hidden === true");

        const focusState = await browser.eval<{ activeId: string; receded: boolean }>(`({
            activeId: document.activeElement?.id ?? '',
            receded: document.body.classList.contains('jc-shelf-receded'),
        })`);
        expect(focusState).toEqual({ activeId: 'jc-shelf-handle', receded: true });
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T3-06: F4 speed/pause + F5 TV cabinet dials + sound mute sync with Settings', async () => {
        const browser = await trackSession('t3-06');
        await bootToLivePlayback(browser);

        await browser.click('#jc-tv-speed');
        const speedState = await browser.eval<{ deck: string; live: string; osd: string }>(`({
            deck: document.querySelector('#jc-deck-speed .jc-control-state')?.textContent ?? '',
            live: document.querySelector('#jc-live-speed')?.textContent ?? '',
            osd: document.querySelector('#jc-tv-osd')?.textContent ?? '',
        })`);
        expect(speedState.deck).toBe('2×');
        expect(speedState.live).toBe('2×');
        expect(speedState.osd).toContain('2×');

        await browser.click('#jc-tv-pause');
        await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
        expect(
            await browser.eval<boolean>(`Boolean(document.querySelector('#jc-pause-overlay')?.hasAttribute('hidden'))`),
        ).toBe(false);

        await browser.click('#jc-pause-overlay button');
        await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'false'");

        await browser.click('#jc-deck-sound');
        expect(
            await browser.eval<string>(`document.querySelector('#jc-deck-sound .jc-control-state')?.textContent ?? ''`),
        ).toBe('OFF');

        await browser.eval(
            `document.activeElement?.blur?.(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));`,
        );
        await browser.waitForFn("document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'");
        expect(await browser.eval<string>(`document.querySelector('#jc-setting-sound')?.value ?? ''`)).toBe('off');
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T3-07: F6 Timeline Day 5 jump + F7 jc-time/Start Time + Stay here switches to original and persists', async () => {
        const browser = await trackSession('t3-07');
        await bootToLivePlayback(browser);

        await browser.press('s');
        await browser.waitForFn("document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'");
        await browser.select('#jc-setting-time', 'local');
        await browser.click('#settings-fine-tuning summary');
        await browser.waitForFn("document.querySelector('#settings-fine-tuning')?.open === true");
        await browser.click('button[aria-label="Start time 30 minutes earlier"]');
        expect(await browser.eval<string>(`document.querySelector('.settings-start-time output')?.value ?? ''`)).toBe(
            '08:30',
        );
        expect(await browser.eval<string | null>(`localStorage.getItem('jc-start-time-hhmm')`)).toBe('830');
        await browser.click('.settings-done');

        await browser.eval(`document.activeElement?.blur?.()`);
        await browser.press('Space');
        await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
        await browser.press('t');
        await browser.waitForSelector('button.island-map-day[data-focus="day:5"]');
        await browser.click('button.island-map-day[data-focus="day:5"]');
        await browser.waitForSelector('button[data-focus="start-day"]');
        await browser.eval(`document.querySelector('button[data-focus="start-day"]').click()`);
        await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === false");

        await browser.click('#timeline-save-clock');
        await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === true");

        const afterKeep = await browser.eval<{ time: string | null; day: string | null; hhmm: string | null }>(`({
            time: localStorage.getItem('jc-time'),
            day: localStorage.getItem('jc-story-day'),
            hhmm: localStorage.getItem('jc-start-time-hhmm'),
        })`);
        expect(afterKeep.time).toBe('original');
        expect(afterKeep.day).toBe('5');
        // `preferences-store` removes `jc-start-time-hhmm` when `startTimeForPhase` equals the 09:00 default (900),
        // and serializes 00:00 / 00:30 as '0' / '30' (1-2 digits) rather than zero-padded 4 digits.
        if (afterKeep.hhmm !== null) {
            expect(afterKeep.hhmm).toMatch(/^(?:0|30|[1-9][03]0|1\d[03]0|2[0-3][03]0)$/);
        }

        // Reload and confirm Day 5 and original clock survive
        await browser.open(server.url);
        await browser.waitForSelector('#start-overlay.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");
        await browser.click('#start-play-btn');
        await browser.waitForSelector('#enhanced-hud');

        expect(
            await browser.eval<{ logDay: string; time: string | null; hhmm: string | null }>(`({
                logDay: document.querySelector('#jc-log-day')?.textContent ?? '',
                time: localStorage.getItem('jc-time'),
                hhmm: localStorage.getItem('jc-start-time-hhmm'),
            })`),
        ).toEqual({ logDay: 'Day 5 of 11', time: 'original', hhmm: afterKeep.hhmm });
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T3-08: F7 Settings modal inert isolates HUD + Return to Title + Re-Play resumes cleanly', async () => {
        const browser = await trackSession('t3-08');
        await bootToLivePlayback(browser);

        await browser.press('s');
        await browser.waitForFn("document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'");

        await browser.eval(`(() => {
            document.activeElement?.blur?.();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
        })()`);

        const modalState = await browser.eval<{ hudInert: boolean; paused: string | null }>(`({
            hudInert: Boolean(document.querySelector('#enhanced-hud')?.inert),
            paused: document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') ?? null,
        })`);
        expect(modalState).toEqual({ hudInert: true, paused: 'false' });

        await browser.click('.settings-return');
        await browser.waitForSelector('#start-overlay.visible');

        await browser.click('#start-play-btn');
        await browser.waitForSelector('#enhanced-hud');
        await browser.waitForFn("!document.querySelector('#start-overlay.visible')");
        expect(await browser.eval<boolean>(`document.body.classList.contains('jc-deck-visible')`)).toBe(true);
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T3-09: F1 CLI tscomp/dump-writer in os.tmpdir() + F2 vite build + vite preview with zero interference', async () => {
        const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
        const beforeDumps = snapshotDirState(REPO_DUMPS_DIR);
        const sandbox = createTempSandbox('t3-09-');
        const bundle = buildSyntheticArchiveBundle();

        const extracted = await extractTscompArchive(bundle.zipBytes, 'synthetic.zip', ARCHIVE_SPEC);
        const mapBuf = extracted['RESOURCE.MAP']!;
        const arcBuf = extracted['RESOURCE.001']!;
        const sndBuf = extracted['SCRANTIC.SCR']!;

        const resindex = loadResources(toArrayBuffer(new Uint8Array(mapBuf)), toArrayBuffer(new Uint8Array(arcBuf)));
        dumpSamples(sandbox.dir, sndBuf, JOHNNY_SAMPLE_OFFSETS);
        dumpResourceIndex(sandbox.dir, resindex);
        dumpResourceEntriesCompressed(sandbox.dir, resindex);
        dumpAvailableTypes(sandbox.dir, resindex);
        dumpImages(sandbox.dir, resindex);
        dumpMovieScripts(sandbox.dir, resindex);
        dumpADSScripts(sandbox.dir, resindex);

        expect(sandbox.exists('dump/resindex.json')).toBe(true);
        expect(sandbox.exists('dump/scripts/ACTIVITY.ADS_script.txt')).toBe(true);
        expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        expect(snapshotDirState(REPO_DUMPS_DIR)).toEqual(beforeDumps);

        const buildRes = await runPnpm(['run', 'build'], { timeoutMs: 60_000 });
        expect(buildRes.exitCode).toBe(0);
        expect(fs.existsSync(path.join(REPO_ROOT, 'dist', 'data'))).toBe(false);

        const preview = await trackServer(await startPreviewServer());
        const browser = await trackSession('t3-09');
        await browser.open(preview.url);
        await browser.waitForSelector('#data-error.visible');
        await browser.waitForFn("!document.querySelector('#jc-loading')");

        expect(await browser.eval<boolean>(`Boolean(document.querySelector('#data-error.visible'))`)).toBe(true);
        expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        expect(snapshotDirState(REPO_DUMPS_DIR)).toEqual(beforeDumps);
        expect(await browser.errors()).toEqual([]);
    });

    it('[browser] T3-10: F10 production-check.html + F7 blocked storage + WebGL context loss/restore integrated session', async () => {
        const devServer = await trackServer(await startDevServer({ emptyPublic: true }));
        const browser = await trackSession('t3-10');

        await browser.open(`${devServer.url}/tools/presentation-lab/production-check.html`);
        await browser.setViewport(1280, 800, 1);
        await browser.waitForFn('Boolean(window.crtCheck && window.crtCheck.controller)');

        const outcome = await browser.eval<{
            activeAfterStart: boolean;
            lostFallback: boolean;
            restoredActive: boolean;
            saveWarningText: string;
            activeDuringBlockedSave: boolean;
            warningClearedAfterRecover: boolean;
        }>(`(async () => {
            const frames = async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); };
            const waitFor = async (cond) => {
                for (let i = 0; i < 180; i++) {
                    if (cond()) return;
                    await new Promise(requestAnimationFrame);
                }
                throw new Error('Timed out waiting for GPU condition');
            };
            const root = document.querySelector('#root');
            const active = () => root.classList.contains('jc-crt-active');

            // 1. Activate CRT and verify WebGL context loss + restore
            crtCheck.controller.update(true, crtCheck.presets.balanced);
            await frames();
            const activeAfterStart = active();

            const gl = document.querySelector('#johnny-crt-output').getContext('webgl');
            const ext = gl.getExtension('WEBGL_lose_context');
            ext.loseContext();
            await waitFor(() => !active());
            const lostFallback = !active() && Boolean(document.querySelector('#johnny-crt-output')?.hidden);

            ext.restoreContext();
            await waitFor(active);
            const restoredActive = active();

            // 2. Mount CRT settings under blocked localStorage and verify save warning + recovery
            const { setupCrtSettings } = await import('/src/games/johnny/ui/crt/settings.ts');
            const controls = document.createElement('section');
            document.body.append(controls);
            const settingsCtrl = setupCrtSettings(controls);
            const origSetItem = Storage.prototype.setItem;

            Storage.prototype.setItem = function () {
                throw new DOMException('Blocked', 'SecurityError');
            };
            const enabled = controls.querySelector('#jc-crt-enabled');
            enabled.checked = true;
            enabled.dispatchEvent(new Event('change'));
            await frames();

            const warning = controls.querySelector('[data-crt-save-status]');
            const saveWarningText = warning?.hidden ? '' : (warning?.textContent ?? '');
            const activeDuringBlockedSave = active();

            Storage.prototype.setItem = origSetItem;
            enabled.checked = false;
            enabled.dispatchEvent(new Event('change'));
            await frames();
            const warningClearedAfterRecover = Boolean(warning?.hidden);

            settingsCtrl.dispose();
            controls.remove();
            crtCheck.controller.dispose();

            return {
                activeAfterStart,
                lostFallback,
                restoredActive,
                saveWarningText,
                activeDuringBlockedSave,
                warningClearedAfterRecover,
            };
        })()`);

        expect(outcome.activeAfterStart).toBe(true);
        expect(outcome.lostFallback).toBe(true);
        expect(outcome.restoredActive).toBe(true);
        expect(outcome.saveWarningText).toContain('could not be saved');
        expect(outcome.activeDuringBlockedSave).toBe(true);
        expect(outcome.warningClearedAfterRecover).toBe(true);
        expect(await browser.errors()).toEqual([]);
    });
});
