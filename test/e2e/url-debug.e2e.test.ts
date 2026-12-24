import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildSyntheticDgds, SYNTHETIC_ADS_TAGS } from './fixtures/synthetic-dgds.ts';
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

describe('F8: Share Link (#stage=...) & Saver Mode (?saver)', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[browser] F8-T1-01: boots deep link #stage=ACTIVITY.ADS:1&day=4&mode=preview on Day 4', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f8-t1-01');
            await browser.seedSyntheticArchive(dgds, {
                serverUrl: server.url,
                targetUrl: `${server.url}/#stage=ACTIVITY.ADS:1&day=4&mode=preview`,
            });

            // Start playback and read the deep-linked Day 4 state in a single in-page poll
            // so multiple CLI round-trips do not outlast the short single-gag preview.
            const state = await browser.eval<{ logDay: string; stage: string; hash: string }>(`(async () => {
                document.querySelector('#start-play-btn')?.click();
                const deadline = Date.now() + 5000;
                while (Date.now() < deadline) {
                    const hud = document.querySelector('#enhanced-hud');
                    const overlayVisible = document.querySelector('#start-overlay')?.classList.contains('visible');
                    const logDay = document.querySelector('#jc-log-day')?.textContent ?? '';
                    const stage = document.querySelector('#enhanced-hud-stage')?.textContent ?? '';
                    const hash = window.location.hash;
                    if (hud && !overlayVisible && logDay === 'Day 4 of 11' && stage.includes('Day 4') && hash.includes('day=4')) {
                        return { logDay, stage, hash };
                    }
                    await new Promise((r) => setTimeout(r, 15));
                }
                return {
                    logDay: document.querySelector('#jc-log-day')?.textContent ?? '',
                    stage: document.querySelector('#enhanced-hud-stage')?.textContent ?? '',
                    hash: window.location.hash,
                };
            })()`);

            expect(state.logDay).toBe('Day 4 of 11');
            expect(state.stage).toContain('Day 4');
            expect(state.hash).toContain('day=4');
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F8-T1-02: applies &time=night band from #stage=ACTIVITY.ADS:1&day=2&mode=sequence&time=night', async () => {
            const browser = await trackSession('f8-t1-02');
            await bootToLivePlayback(browser, {
                targetUrl: `${server.url}/#stage=ACTIVITY.ADS:1&day=2&mode=sequence&time=night`,
            });

            const state = await browser.eval<{ band: string; noticeText: string }>(`(async () => {
                const deadline = Date.now() + 5000;
                while (Date.now() < deadline) {
                    const band = document.querySelector('#enhanced-hud-name')?.textContent ?? '';
                    const noticeText = document.querySelector('#timeline-clock-notice')?.textContent ?? '';
                    if (band === 'Night' && noticeText.includes('Night')) {
                        return { band, noticeText };
                    }
                    await new Promise((r) => setTimeout(r, 15));
                }
                return {
                    band: document.querySelector('#enhanced-hud-name')?.textContent ?? '',
                    noticeText: document.querySelector('#timeline-clock-notice')?.textContent ?? '',
                };
            })()`);

            expect(state.band).toBe('Night');
            expect(state.noticeText).toContain('Night');
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F8-T1-03: handles live hashchange navigation without reloading the page', async () => {
            const browser = await trackSession('f8-t1-03');
            await bootToLivePlayback(browser);

            // Trigger hashchange and capture { marker, logDay } in a single in-page poll
            // so multiple CLI round-trips do not outlast the short single-gag preview.
            const state = await browser.eval<{ marker: string; logDay: string; notice: boolean }>(`(async () => {
                window.__e2eNoReloadMarker = 'alive';
                window.location.hash = '#stage=FISHING.ADS:1&day=6&mode=preview';
                // Playback can update the address before the queued hashchange is delivered.
                history.replaceState(history.state, '', '#stage=ACTIVITY.ADS:1&day=1&mode=preview');
                const deadline = Date.now() + 5000;
                while (Date.now() < deadline) {
                    const marker = window.__e2eNoReloadMarker ?? '';
                    const logDay = document.querySelector('#jc-log-day')?.textContent ?? '';
                    if (marker === 'alive' && logDay === 'Day 6 of 11') {
                        return { marker, logDay, notice: !!document.querySelector('#timeline-clock-notice:not([hidden])') };
                    }
                    await new Promise((r) => setTimeout(r, 15));
                }
                return {
                    notice: false,
                    marker: window.__e2eNoReloadMarker ?? '',
                    logDay: document.querySelector('#jc-log-day')?.textContent ?? '',
                };
            })()`);

            expect(state.marker).toBe('alive');
            expect(state.logDay).toBe('Day 6 of 11');
            expect(state.notice).toBe(true);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F8-T1-04: verifies saver link href and ?saver auto-start skipping #start-overlay', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f8-t1-04');

            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url });
            await browser.click('#start-settings-btn');
            await browser.waitForSelector('a.settings-saver-link');
            const saverHref = await browser.eval<string>(
                `document.querySelector('a.settings-saver-link')?.getAttribute('href') ?? ''`,
            );
            expect(saverHref.endsWith('?saver')).toBe(true);

            // Navigate directly to /?saver
            await browser.open(`${server.url}/?saver`);
            await browser.waitForFn("document.body.classList.contains('jc-saver')");
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            const saverState = await browser.eval<{
                startVisible: boolean;
                fullView: boolean;
                saver: boolean;
            }>(`({
                startVisible: Boolean(document.querySelector('#start-overlay.visible')),
                fullView: document.body.classList.contains('jc-full-view'),
                saver: document.body.classList.contains('jc-saver'),
            })`);

            expect(saverState).toEqual({ startVisible: false, fullView: true, saver: true });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F8-T1-05: automatically syncs location.hash via history.replaceState during playback', async () => {
            const browser = await trackSession('f8-t1-05');
            await bootToLivePlayback(browser, { targetUrl: `${server.url}/?faithfulRng=on` });

            await browser.waitForFn('/^#stage=[A-Z0-9_]+\\.ADS:\\d+&day=\\d+/.test(window.location.hash)');
            const hash = await browser.eval<string>(`window.location.hash`);
            expect(hash).toMatch(/^#stage=[A-Z0-9_]+\.ADS:\d+&day=\d+/);
            expect(await browser.errors()).toEqual([]);
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[browser] F8-T2-01: ignores malformed #stage= script, tagId, and mode without throwing', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f8-t2-01');
            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url, waitForSelector: null });

            for (const badHash of [
                '#stage=FOO.TXT:1&day=1&mode=preview',
                '#stage=ACTIVITY.ADS:0',
                '#stage=ACTIVITY.ADS:1&mode=bogus',
            ]) {
                await browser.open('about:blank');
                await browser.open(`${server.url}/${badHash}`);
                await browser.waitForSelector('#start-overlay.visible');
                await browser.waitForFn("!document.querySelector('#jc-loading')");
                await browser.click('#start-play-btn');
                await browser.waitForSelector('#enhanced-hud');
                expect(await browser.eval<boolean>(`document.body.classList.contains('jc-deck-visible')`)).toBe(true);
            }
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F8-T2-02: rejects out-of-bounds #stage= day and time without corrupting jc-story-day', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f8-t2-02');
            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url, waitForSelector: null });

            for (const badHash of [
                '#stage=ACTIVITY.ADS:1&day=0',
                '#stage=ACTIVITY.ADS:1&day=12',
                '#stage=ACTIVITY.ADS:1&day=abc',
                '#stage=ACTIVITY.ADS:1&day=2&time=night123',
            ]) {
                await browser.open('about:blank');
                await browser.open(`${server.url}/${badHash}`);
                await browser.waitForSelector('#start-overlay.visible');
                await browser.waitForFn("!document.querySelector('#jc-loading')");
                await browser.click('#start-play-btn');
                await browser.waitForSelector('#enhanced-hud');
                const storedDay = await browser.eval<string | null>(`localStorage.getItem('jc-story-day')`);
                if (storedDay !== null) {
                    expect(Number(storedDay)).toBeGreaterThanOrEqual(1);
                    expect(Number(storedDay)).toBeLessThanOrEqual(11);
                }
            }
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F8-T2-03: treats ?saver=0, ?saver=off, and ?saver=false as non-saver normal boots', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f8-t2-03');
            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url, waitForSelector: null });

            for (const query of ['?saver=0', '?saver=off', '?saver=false']) {
                await browser.open(`${server.url}/${query}`);
                await browser.waitForSelector('#start-overlay.visible');
                await browser.waitForFn("!document.querySelector('#jc-loading')");
                expect(await browser.eval<boolean>(`document.body.classList.contains('jc-saver')`)).toBe(false);
            }
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F8-T2-04: ?saver hides cursor after 3000ms idle and clears jc-saver-idle on pointermove', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f8-t2-04');

            await browser.seedSyntheticArchive(dgds, {
                serverUrl: server.url,
                targetUrl: `${server.url}/?saver`,
                waitForSelector: null,
            });
            await browser.waitForFn("document.body.classList.contains('jc-saver')");

            await browser.waitForFn("document.body.classList.contains('jc-saver-idle')");
            expect(await browser.eval<string>(`getComputedStyle(document.body).cursor`)).toBe('none');

            await browser.eval(
                `window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 120, clientY: 120 }))`,
            );
            await browser.waitForFn("!document.body.classList.contains('jc-saver-idle')");
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F8-T2-05: Esc exits ?saver while preserving sibling query (?faithfulRng=on) and #stage= hash', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f8-t2-05');

            await browser.seedSyntheticArchive(dgds, {
                serverUrl: server.url,
                targetUrl: `${server.url}/?saver&faithfulRng=on#stage=ACTIVITY.ADS:1&day=2&mode=preview`,
                waitForSelector: null,
            });
            await browser.waitForFn("document.body.classList.contains('jc-saver')");
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            // Freeze timeline progression before reading the active #stage= hash so the
            // short synthetic preview cannot auto-advance between before/after Escape reads.
            await browser.eval(
                "window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }))",
            );
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
            const hashBefore = await browser.eval<string>('window.location.hash');
            expect(hashBefore).toMatch(/^#stage=[A-Z0-9_.]+\.ADS:\d+&day=\d+/);

            await browser.press('Escape');
            await browser.waitForFn("!document.body.classList.contains('jc-full-view')");

            const urlAfter = await browser.eval<{
                saverClass: boolean;
                search: string;
                hash: string;
            }>(`({
                saverClass: document.body.classList.contains('jc-saver'),
                search: window.location.search,
                hash: window.location.hash,
            })`);

            expect(urlAfter.saverClass).toBe(false);
            expect(urlAfter.search).toBe('?faithfulRng=on');
            expect(urlAfter.hash).toBe(hashBefore);
            expect(await browser.errors()).toEqual([]);
        });
    });
});

describe('F9: Developer Panel (D) & Diagnostics', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[browser] F9-T1-01: toggles #debug-menu via D key and Settings Panel (D) button', async () => {
            const browser = await trackSession('f9-t1-01');
            await bootToLivePlayback(browser);

            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForFn(
                "document.querySelector('#debug-menu')?.classList.contains('is-open') && getComputedStyle(document.querySelector('#debug-menu')).display === 'flex'",
            );
            expect(await browser.eval<string>(`getComputedStyle(document.querySelector('#debug-menu')).display`)).toBe(
                'flex',
            );

            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForFn("!document.querySelector('#debug-menu')?.classList.contains('is-open')");
            expect(await browser.eval<string>(`getComputedStyle(document.querySelector('#debug-menu')).display`)).toBe(
                'none',
            );

            await browser.press('s');
            await browser.click('#settings-diagnostics summary');
            await browser.eval(`(() => {
                const btns = [...document.querySelectorAll('#settings-diagnostics button')];
                btns.find((b) => b.textContent?.includes('Panel'))?.click();
            })()`);
            await browser.waitForFn("document.querySelector('#debug-menu')?.classList.contains('is-open')");
            const panelState = await browser.eval<{ settingsHidden: string | null; debugInert: boolean }>(`({
                settingsHidden: document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') ?? null,
                debugInert: Boolean(document.querySelector('#debug-menu')?.inert),
            })`);
            expect(panelState).toEqual({ settingsHidden: 'true', debugInert: false });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F9-T1-02: populates all synthetic .ADS scripts dynamically and runs Start Debug Run', async () => {
            const browser = await trackSession('f9-t1-02');
            await bootToLivePlayback(browser);

            await browser.press('Space');
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");

            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForSelector('#debug-menu.is-open');

            const scripts = await browser.eval<string[]>(
                `[...document.querySelectorAll('#debug-menu select')[0].options].map((o) => o.value)`,
            );
            expect(scripts).toEqual(Object.keys(SYNTHETIC_ADS_TAGS).sort());

            await browser.eval(`(() => {
                const selects = document.querySelectorAll('#debug-menu select');
                const scriptSel = selects[0];
                scriptSel.value = 'FISHING.ADS';
                scriptSel.dispatchEvent(new Event('change', { bubbles: true }));
                const btns = [...document.querySelectorAll('#debug-menu button')];
                btns.find((b) => b.textContent === 'Start Debug Run')?.click();
            })()`);

            await browser.waitForFn(
                "document.querySelector('[data-debug-status=\"sequence\"]')?.textContent?.includes('FISHING.ADS')",
            );
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F9-T1-03: controls story-day override, Set/+1/Use saved day, and Holiday Theme persistence', async () => {
            const browser = await trackSession('f9-t1-03');
            await bootToLivePlayback(browser);

            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForSelector('#debug-menu.is-open');

            await browser.select('[data-debug-control="story-day"]', '5');
            expect(await browser.eval<string | null>(`localStorage.getItem('jc-debug-story-day')`)).toBe('5');

            await browser.fill('[data-debug-control="story-day-value"]', '5');
            await browser.eval(`(() => {
                const row = document.querySelector('[data-debug-row="story-day-control"]');
                const btns = [...row.querySelectorAll('button')];
                btns.find((b) => b.textContent === 'Set')?.click();
            })()`);
            expect(await browser.eval<string | null>(`localStorage.getItem('jc-story-day')`)).toBe('5');

            await browser.eval(`(() => {
                const row = document.querySelector('[data-debug-row="story-day-control"]');
                const btns = [...row.querySelectorAll('button')];
                btns.find((b) => b.textContent === '+1 day')?.click();
            })()`);
            expect(await browser.eval<string | null>(`localStorage.getItem('jc-story-day')`)).toBe('6');

            // Enable "Use saved day" by ensuring story-day-value (6) differs from preferredStoryDay (5)
            await browser.waitForFn(
                'document.querySelector(\'[data-debug-control="use-saved-story-day"]\')?.disabled === false',
            );
            await browser.eval(`(() => {
                const btn = document.querySelector('[data-debug-control="use-saved-story-day"]');
                btn.scrollIntoView({ block: 'center' });
                btn.click();
            })()`);
            expect(await browser.eval<string | null>(`localStorage.getItem('jc-debug-story-day')`)).toBeNull();

            await browser.eval(`(() => {
                const selects = [...document.querySelectorAll('#debug-menu select')];
                const themeSel = selects.find((s) => [...s.options].some((o) => o.value === 'christmas'));
                if (themeSel) {
                    themeSel.value = 'christmas';
                    themeSel.dispatchEvent(new Event('change', { bubbles: true }));
                }
            })()`);
            expect(await browser.eval<string | null>(`localStorage.getItem('jc-holiday-theme')`)).toBe('christmas');
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F9-T1-04: toggles Night mode and updates stage hash via Copy Stage Link', async () => {
            const sandbox = createTempSandbox('f9-t1-04-');
            const clipInit = sandbox.writeFile(
                'clipboard-stub.js',
                `Object.defineProperty(navigator, 'clipboard', {
                    configurable: true,
                    value: {
                        writeText: async (txt) => {
                            window.__e2eCopiedLink = txt;
                        },
                    },
                });`,
            );
            const browser = await trackSession('f9-t1-04');
            await browser.open(undefined, { initScripts: [clipInit] });
            await bootToLivePlayback(browser);

            await browser.press('Space');
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");

            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForSelector('#debug-menu.is-open');
            await browser.click('[data-debug-control="night-mode"]');

            await browser.eval(`(() => {
                const selects = document.querySelectorAll('#debug-menu select');
                selects[0].value = 'BUILDING.ADS';
                selects[0].dispatchEvent(new Event('change', { bubbles: true }));
                const btns = [...document.querySelectorAll('#debug-menu button')];
                btns.find((b) => b.textContent === 'Copy Stage Link')?.click();
            })()`);

            await browser.waitForFn("window.location.hash.includes('BUILDING.ADS')");
            const linkInfo = await browser.eval<{ hash: string; copied: string }>(`({
                hash: window.location.hash,
                copied: window.__e2eCopiedLink ?? '',
            })`);
            expect(linkInfo.hash).toMatch(/^#stage=BUILDING\.ADS:\d+&day=\d+/);
            expect(linkInfo.copied).toContain(linkInfo.hash);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F9-T1-05: boots ?debug and exports valid JSONL trace lines via Download JSONL Trace', async () => {
            const browser = await trackSession('f9-t1-05');

            await bootToLivePlayback(browser, { targetUrl: `${server.url}/?debug` });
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
                        download: this.download,
                        mime: blob?.type ?? '',
                        textPromise: blob ? blob.text() : Promise.resolve(''),
                    };
                    // Skip native Playwright download trigger for synthetic blob anchors to avoid 30s browser download stalls.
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
            const lines = exported.text
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean);
            expect(lines.length).toBeGreaterThan(0);
            for (const line of lines) {
                expect(() => JSON.parse(line)).not.toThrow();
            }
            expect(await browser.errors()).toEqual([]);
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[browser] F9-T2-01: handles empty/invalid Scene selection in #debug-menu without wedging playback', async () => {
            const browser = await trackSession('f9-t2-01');
            await bootToLivePlayback(browser);

            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForSelector('#debug-menu.is-open');
            await browser.eval(`(() => {
                const selects = document.querySelectorAll('#debug-menu select');
                const sceneSel = selects[1];
                sceneSel.replaceChildren(new Option('Invalid', '99999'));
                sceneSel.value = '99999';
                const btns = [...document.querySelectorAll('#debug-menu button')];
                btns.find((b) => b.textContent === 'Start Debug Run')?.click();
            })()`);
            await browser.waitMs(300);

            expect(await browser.eval<boolean>(`document.body.classList.contains('jc-deck-visible')`)).toBe(true);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F9-T2-02: clamps out-of-bounds story-day-value inputs (0, 99, -5, abc) within 1..11', async () => {
            const browser = await trackSession('f9-t2-02');
            await bootToLivePlayback(browser);

            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForSelector('#debug-menu.is-open');

            for (const [raw, expected] of [
                ['0', '1'],
                ['99', '11'],
                ['-5', '1'],
                ['abc', '1'],
            ] as const) {
                await browser.eval(`(() => {
                    const input = document.querySelector('[data-debug-control="story-day-value"]');
                    input.value = ${JSON.stringify(raw)};
                    const row = document.querySelector('[data-debug-row="story-day-control"]');
                    const btns = [...row.querySelectorAll('button')];
                    btns.find((b) => b.textContent === 'Set')?.click();
                })()`);
                expect(await browser.eval<string | null>(`localStorage.getItem('jc-story-day')`)).toBe(expected);
            }
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F9-T2-03: handles diagnostics URL query edge values (?debug=verbose, ?trace=1, ?debug=0, ?debug=bogus)', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f9-t2-03');
            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url, waitForSelector: null });

            // Note: diagnostics.ts intentionally maps ?debug=verbose -> 'verbose', and ?trace=1 / ?debug=0 / ?debug=bogus -> 'on'.
            for (const [query, expectedMode] of [
                ['?debug=verbose', 'verbose'],
                ['?trace=1', 'on'],
                ['?debug=0', 'on'],
                ['?debug=bogus', 'on'],
            ] as const) {
                await browser.open(`${server.url}/${query}`);
                await browser.waitForSelector('#start-overlay.visible');
                await browser.waitForFn("!document.querySelector('#jc-loading')");
                await browser.click('#start-play-btn');
                await browser.waitForSelector('#enhanced-hud');
                await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
                await browser.waitForSelector('#debug-menu.is-open');
                expect(
                    await browser.eval<string>(
                        `document.querySelector('[data-debug-control="diagnostics-mode"]')?.value ?? ''`,
                    ),
                ).toBe(expectedMode);
            }
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F9-T2-04: rapid 10x D key toggling leaves #debug-menu coherent without leaked listeners', async () => {
            const browser = await trackSession('f9-t2-04');
            await bootToLivePlayback(browser);

            await browser.eval(`(() => {
                for (let i = 0; i < 10; i += 1) {
                    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
                }
            })()`);
            expect(
                await browser.eval<{ open: boolean; hidden: string | null }>(`({
                    open: Boolean(document.querySelector('#debug-menu')?.classList.contains('is-open')),
                    hidden: document.querySelector('#debug-menu')?.getAttribute('aria-hidden') ?? null,
                })`),
            ).toEqual({ open: false, hidden: 'true' });

            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForFn("document.querySelector('#debug-menu')?.classList.contains('is-open')");
            expect(
                await browser.eval<{ open: boolean; hidden: string | null }>(`({
                    open: Boolean(document.querySelector('#debug-menu')?.classList.contains('is-open')),
                    hidden: document.querySelector('#debug-menu')?.getAttribute('aria-hidden') ?? null,
                })`),
            ).toEqual({ open: true, hidden: 'false' });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F9-T2-05: typing inside #debug-menu input does not toggle panel or pause playback', async () => {
            const browser = await trackSession('f9-t2-05');
            await bootToLivePlayback(browser);

            await browser.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))");
            await browser.waitForSelector('#debug-menu.is-open');
            await browser.click('[data-debug-control="story-day-value"]');
            await browser.keyboardType('d ');

            expect(
                await browser.eval<{ open: boolean; paused: string | null }>(`({
                    open: Boolean(document.querySelector('#debug-menu')?.classList.contains('is-open')),
                    paused: document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') ?? null,
                })`),
            ).toEqual({ open: true, paused: 'false' });
            expect(await browser.errors()).toEqual([]);
        });
    });
});
