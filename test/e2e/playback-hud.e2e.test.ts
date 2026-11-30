import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildSyntheticDgds } from './fixtures/synthetic-dgds.ts';
import {
    openBrowserSession,
    startPreviewServer,
    type BrowserSession,
    type EphemeralServer,
} from './support/browser-harness.ts';
import { cleanupAllSandboxes, createTempSandbox } from './support/cli-sandbox.ts';

let server: EphemeralServer;
const activeSessions = new Set<BrowserSession>();

const trackSession = async (prefix: string): Promise<BrowserSession> => {
    const session = await openBrowserSession({ prefix });
    activeSessions.add(session);
    return session;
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
    cleanupAllSandboxes();
});

afterAll(async () => {
    await server.close();
});

describe('F4: Playback, Speed, Sound & Story Progression', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[browser] F4-T1-01: pauses and resumes via Space, #jc-pause-overlay, and #jc-tv-pause', async () => {
            const browser = await trackSession('f4-t1-01');
            await bootToLivePlayback(browser);

            await browser.press('Space');
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");

            const pausedState = await browser.eval<{
                pressed: string | null;
                overlayHidden: boolean;
                overlayText: string;
            }>(`({
                pressed: document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') ?? null,
                overlayHidden: Boolean(document.querySelector('#jc-pause-overlay')?.hasAttribute('hidden')),
                overlayText: document.querySelector('#jc-pause-overlay')?.textContent ?? '',
            })`);
            expect(pausedState.pressed).toBe('true');
            expect(pausedState.overlayHidden).toBe(false);
            expect(pausedState.overlayText).toContain('Paused');

            await browser.click('#jc-pause-overlay button');
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'false'");

            await browser.click('#jc-tv-pause');
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
            await browser.press('Space');
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'false'");

            expect(
                await browser.eval<boolean>(
                    `Boolean(document.querySelector('#jc-pause-overlay')?.hasAttribute('hidden'))`,
                ),
            ).toBe(true);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F4-T1-02: cycles playback speed via #jc-deck-speed and ArrowUp/ArrowDown across [0.5, 1, 2, 4]', async () => {
            const browser = await trackSession('f4-t1-02');
            await bootToLivePlayback(browser);

            const readSpeed = () =>
                browser.eval<{ deck: string; live: string; osd: string }>(`({
                    deck: document.querySelector('#jc-deck-speed .jc-control-state')?.textContent ?? '',
                    live: document.querySelector('#jc-live-speed')?.textContent ?? '',
                    osd: document.querySelector('#jc-tv-osd')?.textContent ?? '',
                })`);

            expect((await readSpeed()).deck).toBe('1×');

            await browser.click('#jc-tv-speed');
            expect((await readSpeed()).deck).toBe('2×');
            expect((await readSpeed()).osd).toContain('2×');

            await browser.click('#jc-deck-speed');
            expect((await readSpeed()).deck).toBe('4×');

            await browser.click('#jc-deck-speed');
            expect((await readSpeed()).deck).toBe('0.5×');

            await browser.click('#jc-deck-speed');
            expect((await readSpeed()).deck).toBe('1×');

            await browser.eval(`document.activeElement?.blur?.()`);
            await browser.press('ArrowUp');
            expect((await readSpeed()).deck).toBe('2×');
            await browser.press('ArrowDown');
            expect((await readSpeed()).deck).toBe('1×');
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F4-T1-03: steps gags forward and backward via ArrowRight and ArrowLeft', async () => {
            const browser = await trackSession('f4-t1-03');
            const dgds = buildSyntheticDgds();
            await browser.seedSyntheticArchive(dgds, {
                serverUrl: server.url,
                targetUrl: `${server.url}/?trace#stage=ACTIVITY.ADS:4&day=1&mode=sequence`,
            });

            // Start playback, capture ACTIVITY.ADS:4, and pause atomically in one eval
            // so multiple CLI round-trips cannot outlast the 9-tick synthetic MIN.TTM.
            const initial = await browser.eval<{
                hash: string;
                gag: string;
                visitCount: string;
                paused: string | null;
            }>(`(async () => {
                document.querySelector('#start-play-btn')?.click();
                const deadline = Date.now() + 6000;
                while (Date.now() < deadline) {
                    const hud = document.querySelector('#enhanced-hud');
                    const overlayVisible = document.querySelector('#start-overlay')?.classList.contains('visible');
                    const gag = document.querySelector('#jc-current-gag')?.textContent ?? '';
                    if (hud && !overlayVisible && window.location.hash.includes('ACTIVITY.ADS:4') && gag === 'tag4') {
                        const pauseBtn = document.querySelector('#jc-tv-pause');
                        if (pauseBtn && pauseBtn.getAttribute('aria-pressed') !== 'true') {
                            pauseBtn.click();
                        }
                        document.activeElement?.blur?.();
                        return {
                            hash: window.location.hash,
                            gag,
                            visitCount: document.querySelector('#jc-visit-count')?.textContent ?? '',
                            paused: pauseBtn?.getAttribute('aria-pressed') ?? null,
                        };
                    }
                    await new Promise((r) => setTimeout(r, 15));
                }
                return {
                    hash: window.location.hash,
                    gag: document.querySelector('#jc-current-gag')?.textContent ?? '',
                    visitCount: document.querySelector('#jc-visit-count')?.textContent ?? '',
                    paused: document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') ?? null,
                };
            })()`);

            expect(initial.hash).toContain('ACTIVITY.ADS:4');
            expect(initial.paused).toBe('true');
            expect(initial.gag).toBe('tag4');
            expect(initial.visitCount).toMatch(/^1 \/ \d+$/);

            await browser.press('ArrowRight');
            await browser.press('ArrowLeft');

            // Verify ArrowRight/ArrowLeft stepped the active runtime scene (4 -> 5 -> 4) via JSONL trace export.
            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForSelector('#debug-menu.is-open');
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
                        textPromise: blob ? blob.text() : Promise.resolve(''),
                    };
                    if (this.download && blob) return;
                    return origClick.apply(this, arguments);
                };
            })()`);
            await browser.eval(`document.querySelector('#debug-menu > button.debug-control').click()`);
            await browser.waitForFn('Boolean(window.__e2eDownload)');

            const traceText = await browser.eval<string>(`window.__e2eDownload.textPromise`);
            const jumpTags = traceText
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean)
                .map((line) => JSON.parse(line) as Record<string, unknown>)
                .filter((ev) => ev.type === 'runtime-control' && ev.action === 'jump-to-scene')
                .map((ev) => ev.tagId);
            expect(jumpTags).toEqual([5, 4]);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F4-T1-04: toggles sound via #jc-deck-sound and updates aria-pressed, state text, and jc-sound', async () => {
            const browser = await trackSession('f4-t1-04');
            await bootToLivePlayback(browser);

            const readSound = () =>
                browser.eval<{ pressed: string | null; label: string; stored: string | null }>(`({
                    pressed: document.querySelector('#jc-deck-sound')?.getAttribute('aria-pressed') ?? null,
                    label: document.querySelector('#jc-deck-sound .jc-control-state')?.textContent ?? '',
                    stored: localStorage.getItem('jc-sound'),
                })`);

            expect((await readSound()).label).toBe('ON');
            await browser.click('#jc-deck-sound');
            expect(await readSound()).toEqual({ pressed: 'false', label: 'OFF', stored: 'off' });

            await browser.click('#jc-deck-sound');
            expect(await readSound()).toEqual({ pressed: 'true', label: 'ON', stored: 'on' });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F4-T1-05: runs multi-frame story execution with non-zero canvas pixels and zero errors', async () => {
            const browser = await trackSession('f4-t1-05');
            await bootToLivePlayback(browser);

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

            await browser.waitMs(500);
            const canvasInfo = await browser.eval<{ mainHasPixels: boolean; fgWidth: number }>(`(() => {
                const main = document.querySelector('#mainCanvas');
                const fg = document.querySelector('#canvas');
                const ctx = main?.getContext('2d');
                let mainHasPixels = false;
                if (ctx && main) {
                    const d = ctx.getImageData(0, 0, main.width, main.height).data;
                    for (let i = 0; i < d.length; i += 4) {
                        if (d[i] || d[i + 1] || d[i + 2]) {
                            mainHasPixels = true;
                            break;
                        }
                    }
                }
                return { mainHasPixels, fgWidth: fg?.width ?? 0 };
            })()`);

            expect(canvasInfo.mainHasPixels).toBe(true);
            expect(canvasInfo.fgWidth).toBe(640);
            expect(await browser.errors()).toEqual([]);
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[browser] F4-T2-01: continues muted playback smoothly when AudioContext is missing or decodeAudioData rejects', async () => {
            const sandbox = createTempSandbox('f4-t2-01-');
            const noAudioInit = sandbox.writeFile(
                'no-audio.js',
                `Object.defineProperty(window, 'AudioContext', { value: undefined, configurable: true, writable: true });
                 Object.defineProperty(window, 'webkitAudioContext', { value: undefined, configurable: true, writable: true });`,
            );
            const browserNoCtx = await trackSession('f4-t2-01-noctx');
            await browserNoCtx.open(undefined, { initScripts: [noAudioInit] });
            await bootToLivePlayback(browserNoCtx);
            await browserNoCtx.waitMs(450);
            expect(await browserNoCtx.eval<boolean>(`document.body.classList.contains('jc-deck-visible')`)).toBe(true);
            expect(await browserNoCtx.errors()).toEqual([]);

            const rejectDecodeInit = sandbox.writeFile(
                'reject-decode.js',
                `if (window.AudioContext && window.AudioContext.prototype) {
                    window.AudioContext.prototype.decodeAudioData = function () {
                        return Promise.reject(new Error('stubbed decode failure'));
                    };
                }`,
            );
            const browserReject = await trackSession('f4-t2-01-reject');
            await browserReject.open(undefined, { initScripts: [rejectDecodeInit] });
            await bootToLivePlayback(browserReject);
            await browserReject.waitMs(450);
            expect(await browserReject.eval<boolean>(`document.body.classList.contains('jc-deck-visible')`)).toBe(true);
            expect(await browserReject.errors()).toEqual([]);
        });

        it('[browser] F4-T2-02: clamps playback speed cleanly at 0.5x min and 4x max', async () => {
            const browser = await trackSession('f4-t2-02');
            await bootToLivePlayback(browser);

            for (let i = 0; i < 5; i += 1) {
                await browser.press('ArrowDown');
            }
            expect(
                await browser.eval<string>(
                    `document.querySelector('#jc-deck-speed .jc-control-state')?.textContent ?? ''`,
                ),
            ).toBe('0.5×');

            for (let i = 0; i < 10; i += 1) {
                await browser.press('ArrowUp');
            }
            expect(
                await browser.eval<string>(
                    `document.querySelector('#jc-deck-speed .jc-control-state')?.textContent ?? ''`,
                ),
            ).toBe('4×');
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F4-T2-03: truncated SCRANTIC.SCR below 0x1945A throws deterministic TypeError on walk decode', async () => {
            const dgds = buildSyntheticDgds({ truncateWalkTable: true });
            const browser = await trackSession('f4-t2-03');
            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url });
            await browser.click('#start-play-btn');

            // Initial Day 1 selection may immediately trigger walk/pose decode (tearing down #enhanced-hud
            // via finally) or play a non-walk scene first; advance while #enhanced-hud is mounted until
            // decodeJohnnyWalkData throws its deterministic SCRANTIC.SCR TypeError.
            let errs = await browser.errors();
            const deadline = Date.now() + 10_000;
            while (!errs.some((e) => e.includes('SCRANTIC.SCR')) && Date.now() < deadline) {
                const hudMounted = await browser.eval<boolean>(`Boolean(document.querySelector('#enhanced-hud'))`);
                if (hudMounted) {
                    await browser.eval(`document.activeElement?.blur?.()`);
                    await browser.press('ArrowUp');
                    await browser.press('ArrowRight');
                }
                await browser.waitMs(250);
                errs = await browser.errors();
            }
            expect(errs.some((e) => e.includes('SCRANTIC.SCR'))).toBe(true);
        });

        it('[browser] F4-T2-04: ?faithfulRng=on with unpadded short RNG seed warns and falls back to Math.random', async () => {
            const dgds = buildSyntheticDgds({ padResourceForRng: false, omitScranticSeed: true });
            const browser = await trackSession('f4-t2-04');

            await bootToLivePlayback(browser, {
                dgds,
                targetUrl: `${server.url}/?faithfulRng=on`,
            });
            // The warning is logged while resources load; poll the console instead of sleeping.
            let logs = await browser.console();
            const deadline = Date.now() + 5_000;
            while (!logs.some((msg) => msg.includes('Faithful RNG unavailable')) && Date.now() < deadline) {
                await browser.waitMs(100);
                logs = await browser.console();
            }
            expect(logs.some((msg) => msg.includes('Faithful RNG unavailable'))).toBe(true);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F4-T2-05: blocked localStorage allows in-memory #jc-deck-sound toggle without throwing', async () => {
            const sandbox = createTempSandbox('f4-t2-05-');
            const blockLsInit = sandbox.writeFile(
                'block-ls.js',
                `const blockIfFlagged = (orig) => function (...args) {
                    if (window.name === '__e2e_block_ls') {
                        throw new DOMException('localStorage blocked', 'SecurityError');
                    }
                    return orig.apply(this, args);
                };
                Storage.prototype.getItem = blockIfFlagged(Storage.prototype.getItem);
                Storage.prototype.setItem = blockIfFlagged(Storage.prototype.setItem);
                Storage.prototype.removeItem = blockIfFlagged(Storage.prototype.removeItem);`,
            );
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f4-t2-05');

            await browser.open(undefined, { initScripts: [blockLsInit] });
            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url, waitForSelector: null });
            await browser.eval(`window.name = '__e2e_block_ls'`);
            await browser.open(server.url);
            await browser.waitForSelector('#start-overlay.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");
            await browser.click('#start-play-btn');
            await browser.waitForSelector('#enhanced-hud');

            await browser.click('#jc-deck-sound');
            expect(
                await browser.eval<string>(
                    `document.querySelector('#jc-deck-sound .jc-control-state')?.textContent ?? ''`,
                ),
            ).toBe('OFF');
            await browser.click('#jc-deck-sound');
            expect(
                await browser.eval<string>(
                    `document.querySelector('#jc-deck-sound .jc-control-state')?.textContent ?? ''`,
                ),
            ).toBe('ON');
            expect(await browser.errors()).toEqual([]);
        });
    });
});

describe('F5: Island TV, Shelf & Log Drawer', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[browser] F5-T1-01: #jc-tv-picture cycles picture presets, updates #jc-tv-osd, and syncs jc-crt-v1', async () => {
            const browser = await trackSession('f5-t1-01');
            await bootToLivePlayback(browser);

            const before = await browser.eval<string>(`localStorage.getItem('jc-crt-v1') ?? ''`);
            await browser.click('#jc-tv-picture');
            await browser.waitForFn("document.querySelector('#jc-tv-osd')?.classList.contains('is-visible')");

            const after = await browser.eval<{ osd: string; stored: string }>(`({
                osd: document.querySelector('#jc-tv-osd')?.textContent ?? '',
                stored: localStorage.getItem('jc-crt-v1') ?? '',
            })`);

            expect(after.osd.length).toBeGreaterThan(0);
            expect(after.stored).not.toBe(before);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F5-T1-02: hides and restores TV via H, #enhanced-hud-dismiss, and #jc-deck-restore', async () => {
            const browser = await trackSession('f5-t1-02');
            await bootToLivePlayback(browser);

            await browser.press('h');
            await browser.waitForFn("document.querySelector('#enhanced-hud')?.classList.contains('is-hidden')");

            const hiddenState = await browser.eval<{
                ariaHidden: string | null;
                bodyDeck: boolean;
                restoreVisible: boolean;
            }>(`({
                ariaHidden: document.querySelector('#enhanced-hud')?.getAttribute('aria-hidden') ?? null,
                bodyDeck: document.body.classList.contains('jc-deck-visible'),
                restoreVisible: !document.querySelector('#jc-deck-restore-bar')?.hasAttribute('hidden'),
            })`);
            expect(hiddenState).toEqual({ ariaHidden: 'true', bodyDeck: false, restoreVisible: true });

            await browser.click('#jc-deck-restore');
            await browser.waitForFn("!document.querySelector('#enhanced-hud')?.classList.contains('is-hidden')");
            expect(await browser.eval<boolean>(`document.body.classList.contains('jc-deck-visible')`)).toBe(true);

            await browser.click('#enhanced-hud-dismiss');
            await browser.waitForFn("document.querySelector('#enhanced-hud')?.classList.contains('is-hidden')");
            await browser.press('h');
            await browser.waitForFn("!document.querySelector('#enhanced-hud')?.classList.contains('is-hidden')");
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F5-T1-03: recedes shelf via B / #jc-deck-recede, persists jc-shelf, and peeks on focus/hover', async () => {
            const browser = await trackSession('f5-t1-03');
            await bootToLivePlayback(browser);

            await browser.press('b');
            await browser.waitForFn("document.body.classList.contains('jc-shelf-receded')");
            expect(await browser.eval<string | null>(`localStorage.getItem('jc-shelf')`)).toBe('receded');

            await browser.focus('#jc-deck-sound');
            await browser.waitForFn("document.querySelector('#enhanced-hud')?.classList.contains('is-shelf-peeking')");

            await browser.click('#jc-deck-recede');
            await browser.waitForFn("!document.body.classList.contains('jc-shelf-receded')");
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F5-T1-04: opens #jc-log drawer, renders day track and stats, and restores focus on close', async () => {
            const browser = await trackSession('f5-t1-04');
            await bootToLivePlayback(browser);

            await browser.click('#jc-deck-log');
            await browser.waitForFn("document.querySelector('#jc-log')?.hidden === false");

            const logState = await browser.eval<{
                expanded: string | null;
                logDay: string;
                trackDays: number;
                hasProgress: boolean;
                gagsSeen: string;
            }>(`({
                expanded: document.querySelector('#jc-deck-log')?.getAttribute('aria-expanded') ?? null,
                logDay: document.querySelector('#jc-log-day')?.textContent ?? '',
                trackDays: document.querySelectorAll('.jc-day-track [data-day]').length,
                hasProgress: Boolean(document.querySelector('#jc-visit-progress')),
                gagsSeen: document.querySelector('#jc-gags-seen')?.textContent ?? '',
            })`);

            expect(logState.expanded).toBe('true');
            expect(logState.logDay).toMatch(/^Day \d+ of 11$/);
            expect(logState.trackDays).toBe(11);
            expect(logState.hasProgress).toBe(true);
            expect(logState.gagsSeen).toMatch(/\d+ \/ \d+/);

            await browser.click('.jc-log-close');
            await browser.waitForFn("document.querySelector('#jc-log')?.hidden === true");
            expect(await browser.eval<string>(`document.activeElement?.id ?? ''`)).toBe('jc-deck-log');
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F5-T1-05: jumps to day and gag from #jc-log and restores live sequence via #jc-return-live', async () => {
            const browser = await trackSession('f5-t1-05');
            await bootToLivePlayback(browser);
            await browser.setViewport(1280, 960, 1);

            // Pause so short synthetic Day 4 / single-gag visits stay active across CLI IPC round-trips.
            await browser.press('Space');
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");

            await browser.click('#jc-deck-log');
            await browser.waitForFn("document.querySelector('#jc-log')?.hidden === false");

            await browser.select('#jc-jump-day', '4');
            await browser.click('#jc-play-day');
            await browser.waitForFn("document.querySelector('#jc-return-live')?.disabled === false");
            expect(await browser.eval<string>(`document.querySelector('#jc-log-day')?.textContent ?? ''`)).toBe(
                'Day 4 of 11',
            );

            // Open specific-gag <details>, scroll #jc-play-gag into view inside .jc-log-navigation, and play a gag preview
            await browser.eval(`(() => {
                const det = document.querySelector('#jc-jump-gag')?.closest('details');
                if (det) det.open = true;
                document.querySelector('#jc-play-gag')?.scrollIntoView({ block: 'center' });
            })()`);
            await browser.click('#jc-play-gag');
            await browser.waitForFn(
                "document.querySelector('#jc-visit-label')?.textContent === 'Gag preview' && document.querySelector('#jc-return-live')?.disabled === false",
            );

            // Collapse details so #jc-return-live sits above #jc-deck before clicking
            await browser.eval(`(() => {
                const det = document.querySelector('#jc-jump-gag')?.closest('details');
                if (det) det.open = false;
            })()`);
            await browser.click('#jc-return-live');
            await browser.waitForFn("document.querySelector('#jc-return-live')?.disabled === true");
            expect(await browser.eval<string>(`document.querySelector('#jc-log-day')?.textContent ?? ''`)).toBe(
                'Day 1 of 11',
            );
            expect(await browser.errors()).toEqual([]);
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[browser] F5-T2-01: isTyping guard blocks shortcuts while focused in <select> and <input>', async () => {
            const browser = await trackSession('f5-t2-01');
            await bootToLivePlayback(browser);

            // 1. Focus <select id="jc-jump-day"> inside #jc-log while activeDialog === 'none'
            await browser.click('#jc-deck-log');
            await browser.waitForFn("document.querySelector('#jc-log')?.hidden === false");
            await browser.focus('#jc-jump-day');

            for (const key of ['Space', 'ArrowLeft', 'ArrowUp', 'h', 'b', 't', 's', 'r']) {
                await browser.press(key);
            }

            const afterSelect = await browser.eval<{
                paused: string | null;
                hudHidden: boolean;
                receded: boolean;
                timelineHidden: string | null;
                settingsHidden: string | null;
                startVisible: boolean;
            }>(`({
                paused: document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') ?? null,
                hudHidden: Boolean(document.querySelector('#enhanced-hud')?.classList.contains('is-hidden')),
                receded: document.body.classList.contains('jc-shelf-receded'),
                timelineHidden: document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') ?? null,
                settingsHidden: document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') ?? null,
                startVisible: Boolean(document.querySelector('#start-overlay.visible')),
            })`);
            expect(afterSelect).toEqual({
                paused: 'false',
                hudHidden: false,
                receded: false,
                timelineHidden: 'true',
                settingsHidden: 'true',
                startVisible: false,
            });

            // 2. Focus <input aria-label="CRT preset name"> in Settings (.johnny-crt)
            await browser.click('.jc-log-close');
            await browser.eval(`document.activeElement?.blur?.()`);
            await browser.press('s');
            await browser.waitForFn(
                "document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'",
            );
            await browser.eval(`(() => {
                const det = document.querySelector('.johnny-crt');
                if (det) det.open = true;
            })()`);
            await browser.focus('input[aria-label="CRT preset name"]');
            await browser.keyboardType('hbtsr ');

            expect(
                await browser.eval<{ presetVal: string; settingsOpen: boolean; startVisible: boolean }>(`({
                    presetVal: document.querySelector('input[aria-label="CRT preset name"]')?.value ?? '',
                    settingsOpen: document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false',
                    startVisible: Boolean(document.querySelector('#start-overlay.visible')),
                })`),
            ).toEqual({ presetVal: 'hbtsr ', settingsOpen: true, startVisible: false });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F5-T2-02: button focus guard prevents Space/ArrowRight/S/R from hijacking focused buttons', async () => {
            const browser = await trackSession('f5-t2-02');
            await bootToLivePlayback(browser);

            await browser.focus('#jc-deck-sound');
            await browser.press('Space');
            // Space activates the focused #jc-deck-sound button, NOT #jc-tv-pause
            await browser.press('ArrowRight');
            await browser.press('s');
            await browser.press('r');

            const state = await browser.eval<{
                soundLabel: string;
                paused: string | null;
                settingsHidden: string | null;
                startVisible: boolean;
            }>(`({
                soundLabel: document.querySelector('#jc-deck-sound .jc-control-state')?.textContent ?? '',
                paused: document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') ?? null,
                settingsHidden: document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') ?? null,
                startVisible: Boolean(document.querySelector('#start-overlay.visible')),
            })`);
            expect(state).toEqual({
                soundLabel: 'OFF',
                paused: 'false',
                settingsHidden: 'true',
                startVisible: false,
            });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F5-T2-03: modal-open shortcut isolation (#settings-overlay suppresses HUD keys; #scene-flow-overlay suppresses all including R)', async () => {
            const browser = await trackSession('f5-t2-03');
            await bootToLivePlayback(browser);

            // 1. Open #settings-overlay (blur .close-btn so Space does not click .close-btn): Space, Arrow*, H, B must not affect background HUD
            await browser.press('s');
            await browser.waitForFn(
                "document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'",
            );
            await browser.eval(`(() => {
                document.activeElement?.blur?.();
                for (const key of [' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'h', 'b']) {
                    window.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true }));
                }
            })()`);
            expect(
                await browser.eval<{ paused: string | null; speed: string; hudHidden: boolean; receded: boolean }>(`({
                    paused: document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') ?? null,
                    speed: document.querySelector('#jc-deck-speed .jc-control-state')?.textContent ?? '',
                    hudHidden: Boolean(document.querySelector('#enhanced-hud')?.classList.contains('is-hidden')),
                    receded: document.body.classList.contains('jc-shelf-receded'),
                })`),
            ).toEqual({ paused: 'false', speed: '1×', hudHidden: false, receded: false });

            // Close settings via Esc
            await browser.press('Escape');
            await browser.waitForFn(
                "document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'true'",
            );

            // 2. Open #scene-flow-overlay: ALL background keys (Space, Arrow*, H, B, R) suppressed
            await browser.press('t');
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'false'",
            );
            await browser.eval(`(() => {
                document.activeElement?.blur?.();
                for (const key of [' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'h', 'b', 'r']) {
                    window.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true }));
                }
            })()`);
            expect(
                await browser.eval<{
                    timelineOpen: boolean;
                    paused: string | null;
                    speed: string;
                    hudHidden: boolean;
                    receded: boolean;
                    startVisible: boolean;
                }>(`({
                    timelineOpen: document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'false',
                    paused: document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') ?? null,
                    speed: document.querySelector('#jc-deck-speed .jc-control-state')?.textContent ?? '',
                    hudHidden: Boolean(document.querySelector('#enhanced-hud')?.classList.contains('is-hidden')),
                    receded: document.body.classList.contains('jc-shelf-receded'),
                    startVisible: Boolean(document.querySelector('#start-overlay.visible')),
                })`),
            ).toEqual({
                timelineOpen: true,
                paused: 'false',
                speed: '1×',
                hudHidden: false,
                receded: false,
                startVisible: false,
            });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F5-T2-04: Esc exits full-view first, then tucks peeking shelf, then closes #jc-log', async () => {
            const browser = await trackSession('f5-t2-04');
            await bootToLivePlayback(browser);

            // 1. Esc exits full-view while #jc-log remains open
            await browser.click('#jc-deck-log');
            await browser.waitForFn("document.querySelector('#jc-log')?.hidden === false");
            await browser.press('f');
            await browser.waitForFn("document.body.classList.contains('jc-full-view')");

            await browser.press('Escape');
            await browser.waitForFn("!document.body.classList.contains('jc-full-view')");
            expect(await browser.eval<boolean>(`Boolean(document.querySelector('#jc-log')?.hidden)`)).toBe(false);

            // 2. With shelf peeking and #jc-log open, Esc tucks peeking shelf first, then closes #jc-log
            await browser.press('b');
            await browser.waitForFn("document.body.classList.contains('jc-shelf-receded')");
            await browser.focus('#jc-deck-log');
            await browser.waitForFn("document.querySelector('#enhanced-hud')?.classList.contains('is-shelf-peeking')");

            await browser.press('Escape');
            await browser.waitForFn("!document.querySelector('#enhanced-hud')?.classList.contains('is-shelf-peeking')");
            expect(await browser.eval<boolean>(`Boolean(document.querySelector('#jc-log')?.hidden)`)).toBe(false);

            await browser.press('Escape');
            await browser.waitForFn("document.querySelector('#jc-log')?.hidden === true");
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F5-T2-05: clamps #jc-log Day 1/11 bounds and tucks peeking shelf immediately on upward wheel', async () => {
            const browser = await trackSession('f5-t2-05');
            await bootToLivePlayback(browser);

            await browser.click('#jc-deck-log');
            await browser.waitForFn("document.querySelector('#jc-log')?.hidden === false");

            await browser.select('#jc-jump-day', '1');
            expect(await browser.eval<boolean>(`Boolean(document.querySelector('#jc-day-prev')?.disabled)`)).toBe(true);

            await browser.select('#jc-jump-day', '11');
            expect(await browser.eval<boolean>(`Boolean(document.querySelector('#jc-day-next')?.disabled)`)).toBe(true);

            await browser.click('.jc-log-close');
            await browser.waitForFn("document.querySelector('#jc-log')?.hidden === true");

            // Recede shelf, peek via focus, then dispatch upward wheel outside shelf
            await browser.press('b');
            await browser.waitForFn("document.body.classList.contains('jc-shelf-receded')");
            await browser.focus('#jc-deck-sound');
            await browser.waitForFn("document.querySelector('#enhanced-hud')?.classList.contains('is-shelf-peeking')");

            await browser.eval(`(() => {
                document.body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -24 }));
            })()`);
            await browser.waitForFn("!document.querySelector('#enhanced-hud')?.classList.contains('is-shelf-peeking')");
            expect(await browser.errors()).toEqual([]);
        });
    });
});
