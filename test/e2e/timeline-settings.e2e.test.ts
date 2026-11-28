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
    cleanupAllSandboxes();
});

afterAll(async () => {
    await server.close();
});

describe('F6: Timeline, Island Map, Stepper & Offscreen Preview', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[browser] F6-T1-01: opens and closes Timeline modal via T, #jc-deck-timeline, and .scene-flow-close', async () => {
            const browser = await trackSession('f6-t1-01');
            await bootToLivePlayback(browser);

            await browser.press('t');
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'false'",
            );

            const modalAttrs = await browser.eval<{ role: string | null; modal: string | null }>(`({
                role: document.querySelector('#scene-flow-modal')?.getAttribute('role') ?? null,
                modal: document.querySelector('#scene-flow-modal')?.getAttribute('aria-modal') ?? null,
            })`);
            expect(modalAttrs).toEqual({ role: 'dialog', modal: 'true' });

            await browser.click('.scene-flow-close');
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'true'",
            );

            await browser.click('#jc-deck-timeline');
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'false'",
            );
            await browser.click('.scene-flow-close');
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'true'",
            );
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F6-T1-02: renders 16 Island Map places, opens multi-gag panel, and plays single-gag place', async () => {
            const browser = await trackSession('f6-t1-02');
            await bootToLivePlayback(browser);

            await browser.press('Space'); // Pause so short synthetic 1-gag preview stays visible for clock-notice check
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
            await browser.press('t');
            await browser.waitForFn("document.querySelectorAll('button.island-map-place[data-place]').length === 16");

            await browser.click('button.island-map-place[data-place="fishing"]');
            await browser.waitForSelector('aside.island-map-panel ul.island-diary-list.island-diary-picks');

            const multiState = await browser.eval<{ pressed: string | null; pickCount: number }>(`({
                pressed: document.querySelector('button.island-map-place[data-place="fishing"]')?.getAttribute('aria-pressed') ?? null,
                pickCount: document.querySelectorAll('aside.island-map-panel ul.island-diary-picks li').length,
            })`);
            expect(multiState).toEqual({ pressed: 'true', pickCount: 8 });

            await browser.click('button.island-map-place[data-place="sandcastle"]');
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'true'",
            );
            await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === false");
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F6-T1-03: renders 11 day flags and starts Day 3 playback via Start day 3', async () => {
            const browser = await trackSession('f6-t1-03');
            await bootToLivePlayback(browser);

            await browser.press('Space'); // Pause so 2-tick synthetic MIN.TTM preview stays visible for clock-notice check
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
            await browser.press('t');
            await browser.waitForFn("document.querySelectorAll('button.island-map-day').length === 11");

            await browser.click('button.island-map-day[data-focus="day:3"]');
            await browser.waitForSelector('button[data-focus="start-day"]');

            expect(
                await browser.eval<{ picked: boolean; pressed: string | null }>(`({
                    picked: Boolean(document.querySelector('button.island-map-day[data-focus="day:3"]')?.classList.contains('is-picked')),
                    pressed: document.querySelector('button.island-map-day[data-focus="day:3"]')?.getAttribute('aria-pressed') ?? null,
                })`),
            ).toEqual({ picked: true, pressed: 'true' });

            await browser.eval(`document.querySelector('button[data-focus="start-day"]').click()`);
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'true'",
            );
            await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === false");
            expect(await browser.eval<string>(`document.querySelector('#jc-log-day')?.textContent ?? ''`)).toBe(
                'Day 3 of 11',
            );
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F6-T1-04: Night filter chip adds .is-night to .island-map and marks non-night places .is-away', async () => {
            const browser = await trackSession('f6-t1-04');
            await bootToLivePlayback(browser);

            await browser.press('t');
            await browser.waitForSelector('.story-steps-filter [data-band="night"]');
            await browser.click('.story-steps-filter [data-band="night"]');
            await browser.waitForSelector('.island-map.is-night');

            const nightState = await browser.eval<{ isNight: boolean; awayCount: number }>(`({
                isNight: Boolean(document.querySelector('.island-map.is-night')),
                awayCount: document.querySelectorAll('.island-map-place.is-away').length,
            })`);
            expect(nightState.isNight).toBe(true);
            expect(nightState.awayCount).toBeGreaterThan(0);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F6-T1-05: opens Stepper detail, mounts 3 preview canvases in .scene-flow-preview-stage, and plays gag', async () => {
            const browser = await trackSession('f6-t1-05');
            await bootToLivePlayback(browser);

            await browser.press('Space');
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
            await browser.press('t');
            await browser.waitForSelector('button.island-map-day[data-focus="day:2"]');
            await browser.click('button.island-map-day[data-focus="day:2"]');
            await browser.waitForSelector('button[data-focus="day-detail"]');
            await browser.click('button[data-focus="day-detail"]');

            await browser.waitForSelector('ol.scene-flow-outline');
            await browser.waitForFn("document.querySelectorAll('.scene-flow-preview-stage canvas').length === 3");

            const previewState = await browser.eval<{ canvasCount: number; nonBlank: boolean }>(`(() => {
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
                return { canvasCount: canvases.length, nonBlank };
            })()`);

            expect(previewState.canvasCount).toBe(3);
            expect(previewState.nonBlank).toBe(true);

            await browser.click('.story-steps-play[data-focus="play"]');
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'true'",
            );
            await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === false");
            expect(await browser.errors()).toEqual([]);
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[browser] F6-T2-01: Timeline and Stepper render cleanly when jc-card-faces indexedDB.open fails', async () => {
            const sandbox = createTempSandbox('f6-t2-01-');
            const blockFacesInit = sandbox.writeFile(
                'block-faces-idb.js',
                `const origOpen = window.indexedDB.open.bind(window.indexedDB);
                Object.defineProperty(window.indexedDB, 'open', {
                    configurable: true,
                    value: function (name, version) {
                        if (name === 'jc-card-faces') {
                            throw new DOMException('jc-card-faces blocked', 'SecurityError');
                        }
                        return origOpen(name, version);
                    },
                });`,
            );
            const browser = await trackSession('f6-t2-01');
            await browser.open(undefined, { initScripts: [blockFacesInit] });
            await bootToLivePlayback(browser);

            await browser.press('t');
            await browser.waitForSelector('button.island-map-day[data-focus="day:2"]');
            await browser.click('button.island-map-day[data-focus="day:2"]');
            await browser.waitForSelector('button[data-focus="day-detail"]');
            await browser.click('button[data-focus="day-detail"]');
            await browser.waitForSelector('ol.scene-flow-outline');

            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F6-T2-02: disables ineligible time-of-day chips for Night-only gags and omits group for off-island gags', async () => {
            const browser = await trackSession('f6-t2-02');
            await bootToLivePlayback(browser);

            // Day 5 (MARY.ADS#1) only plays at night
            await browser.press('t');
            await browser.click('button.island-map-day[data-focus="day:5"]');
            await browser.click('button[data-focus="day-detail"]');
            await browser.waitForSelector('[role="group"][aria-label="Time of day"]');

            const nightChipStates = await browser.eval<{
                earlyDisabled: boolean;
                lateDisabled: boolean;
                nightDisabled: boolean;
            }>(`({
                earlyDisabled: Boolean(document.querySelector('[role="group"][aria-label="Time of day"] [data-band="early"]')?.disabled),
                lateDisabled: Boolean(document.querySelector('[role="group"][aria-label="Time of day"] [data-band="late"]')?.disabled),
                nightDisabled: Boolean(document.querySelector('[role="group"][aria-label="Time of day"] [data-band="night"]')?.disabled),
            })`);
            expect(nightChipStates).toEqual({ earlyDisabled: true, lateDisabled: true, nightDisabled: false });

            // Day 3 (SUZY.ADS#1) is offIsland: time-of-day group omitted
            await browser.click('button[data-focus="back"]');
            await browser.click('button.island-map-day[data-focus="day:3"]');
            await browser.click('button[data-focus="day-detail"]');
            await browser.waitForSelector('ol.scene-flow-outline');

            const offIslandState = await browser.eval<{ hasTimeGroup: boolean; hint: string }>(`({
                hasTimeGroup: Boolean(document.querySelector('[role="group"][aria-label="Time of day"]')),
                hint: document.querySelector('.story-steps-hint')?.textContent ?? '',
            })`);
            expect(offIslandState.hasTimeGroup).toBe(false);
            expect(offIslandState.hint).toContain('away from the island');
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F6-T2-03: Clock notice Stay here persists day/jc-time=original and Go back restores interrupted queue', async () => {
            const browser = await trackSession('f6-t2-03');
            await bootToLivePlayback(browser);

            await browser.press('Space');
            await browser.waitForFn("document.querySelector('#jc-tv-pause')?.getAttribute('aria-pressed') === 'true'");
            await browser.press('t');
            await browser.click('button.island-map-day[data-focus="day:4"]');
            await browser.waitForSelector('button[data-focus="start-day"]');
            await browser.eval(`document.querySelector('button[data-focus="start-day"]').click()`);
            await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === false");

            await browser.click('#timeline-save-clock');
            await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === true");
            expect(
                await browser.eval<{ time: string | null; day: string | null }>(`({
                    time: localStorage.getItem('jc-time'),
                    day: localStorage.getItem('jc-story-day'),
                })`),
            ).toEqual({ time: 'original', day: '4' });

            // Start temporary Day 6 visit, then Go back to Day 4
            await browser.press('t');
            await browser.click('button.island-map-day[data-focus="day:6"]');
            await browser.waitForSelector('button[data-focus="start-day"]');
            await browser.eval(`document.querySelector('button[data-focus="start-day"]').click()`);
            await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === false");
            expect(await browser.eval<string>(`document.querySelector('#jc-log-day')?.textContent ?? ''`)).toBe(
                'Day 6 of 11',
            );

            await browser.click('#timeline-go-back');
            await browser.waitForFn("document.querySelector('#timeline-clock-notice')?.hidden === true");
            expect(await browser.eval<string>(`document.querySelector('#jc-log-day')?.textContent ?? ''`)).toBe(
                'Day 4 of 11',
            );
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F6-T2-04: Esc closes #scene-flow-about details first, then closes #scene-flow-overlay', async () => {
            const browser = await trackSession('f6-t2-04');
            await bootToLivePlayback(browser);

            await browser.press('t');
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'false'",
            );
            await browser.click('#scene-flow-about summary');
            await browser.waitForFn("document.querySelector('#scene-flow-about')?.open === true");

            await browser.press('Escape');
            await browser.waitForFn("document.querySelector('#scene-flow-about')?.open === false");
            expect(
                await browser.eval<string | null>(
                    `document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') ?? null`,
                ),
            ).toBe('false');

            await browser.press('Escape');
            await browser.waitForFn(
                "document.querySelector('#scene-flow-overlay')?.getAttribute('aria-hidden') === 'true'",
            );
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F6-T2-05: rapid place switching in Timeline resolves cleanly to latest selection with zero errors', async () => {
            const browser = await trackSession('f6-t2-05');
            await bootToLivePlayback(browser);

            await browser.press('t');
            await browser.waitForSelector('button.island-map-place[data-place="fishing"]');

            await browser.eval(`(() => {
                for (const place of ['canoe', 'diving', 'lilliput', 'coconuts', 'campfire', 'fishing']) {
                    document.querySelector('button.island-map-place[data-place="' + place + '"]')?.click();
                }
            })()`);
            await browser.waitForSelector('aside.island-map-panel ul.island-diary-picks');

            expect(
                await browser.eval<{ pressed: string | null; count: number }>(`({
                    pressed: document.querySelector('button.island-map-place[data-place="fishing"]')?.getAttribute('aria-pressed') ?? null,
                    count: document.querySelectorAll('aside.island-map-panel ul.island-diary-picks li').length,
                })`),
            ).toEqual({ pressed: 'true', count: 8 });
            expect(await browser.errors()).toEqual([]);
        });
    });
});

describe('F7: Settings, CRT/VGA Shaders & Viewport Scaling', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[browser] F7-T1-01: opens Settings dialog, sets background inert, traps Tab focus, and restores on close', async () => {
            const browser = await trackSession('f7-t1-01');
            await bootToLivePlayback(browser);

            await browser.press('s');
            await browser.waitForFn(
                "document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'",
            );

            const openState = await browser.eval<{
                role: string | null;
                modal: string | null;
                rootInert: boolean;
                hudInert: boolean;
            }>(`({
                role: document.querySelector('#settings-modal')?.getAttribute('role') ?? null,
                modal: document.querySelector('#settings-modal')?.getAttribute('aria-modal') ?? null,
                rootInert: Boolean(document.querySelector('#root')?.inert),
                hudInert: Boolean(document.querySelector('#enhanced-hud')?.inert),
            })`);
            expect(openState).toEqual({ role: 'dialog', modal: 'true', rootInert: true, hudInert: true });

            await browser.press('Tab');
            await browser.press('Tab');
            expect(
                await browser.eval<boolean>(
                    `Boolean(document.querySelector('#settings-modal')?.contains(document.activeElement))`,
                ),
            ).toBe(true);

            await browser.click('.settings-done');
            await browser.waitForFn(
                "document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'true'",
            );
            expect(
                await browser.eval<{ rootInert: boolean; hudInert: boolean }>(`({
                    rootInert: Boolean(document.querySelector('#root')?.inert),
                    hudInert: Boolean(document.querySelector('#enhanced-hud')?.inert),
                })`),
            ).toEqual({ rootInert: false, hudInert: false });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F7-T1-02: persists everyday options (CRT look, sound, time mode, TV tab) across reload', async () => {
            const browser = await trackSession('f7-t1-02');
            await bootToLivePlayback(browser);

            await browser.press('s');
            await browser.waitForFn(
                "document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'",
            );
            await browser.select('#jc-crt-look', 'vga');
            await browser.select('#jc-setting-sound', 'off');
            await browser.select('#jc-setting-time', 'local');
            await browser.select('#jc-setting-tv-tab', 'hidden');
            await browser.click('.settings-done');

            // Reload and start playback again
            await browser.open(server.url);
            await browser.waitForSelector('#start-overlay.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");
            await browser.click('#start-play-btn');
            await browser.waitForSelector('#enhanced-hud');
            await browser.press('s');
            await browser.waitForFn(
                "document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'",
            );

            const persisted = await browser.eval<{
                look: string;
                sound: string;
                time: string;
                tvTab: string;
                lsSound: string | null;
                lsTime: string | null;
                lsTvTab: string | null;
                lsCrt: string;
            }>(`({
                look: document.querySelector('#jc-crt-look')?.value ?? '',
                sound: document.querySelector('#jc-setting-sound')?.value ?? '',
                time: document.querySelector('#jc-setting-time')?.value ?? '',
                tvTab: document.querySelector('#jc-setting-tv-tab')?.value ?? '',
                lsSound: localStorage.getItem('jc-sound'),
                lsTime: localStorage.getItem('jc-time'),
                lsTvTab: localStorage.getItem('jc-tv-tab'),
                lsCrt: localStorage.getItem('jc-crt-v1') ?? '',
            })`);

            expect(persisted.look).toBe('vga');
            expect(persisted.sound).toBe('off');
            expect(persisted.time).toBe('local');
            expect(persisted.tvTab).toBe('hidden');
            expect(persisted.lsSound).toBe('off');
            expect(persisted.lsTime).toBe('local');
            expect(persisted.lsTvTab).toBe('hidden');
            expect(JSON.parse(persisted.lsCrt)).toMatchObject({ model: 'vga', enabled: true });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F7-T1-03: persists fine-tuning options (scale, clouds, waves) and Start Time -30/+30/Reset', async () => {
            const browser = await trackSession('f7-t1-03');
            await bootToLivePlayback(browser);

            await browser.press('s');
            await browser.click('#settings-fine-tuning summary');
            await browser.waitForFn("document.querySelector('#settings-fine-tuning')?.open === true");

            await browser.select('#jc-setting-scale', 'integer');
            await browser.select('#jc-setting-clouds', 'off');
            await browser.select('#jc-setting-waves', 'off');

            await browser.click('button[aria-label="Start time 30 minutes earlier"]');
            expect(
                await browser.eval<string>(`document.querySelector('.settings-start-time output')?.value ?? ''`),
            ).toBe('08:30');
            await browser.click('button[aria-label="Start time 30 minutes later"]');
            expect(
                await browser.eval<string>(`document.querySelector('.settings-start-time output')?.value ?? ''`),
            ).toBe('09:00');
            await browser.click('button[aria-label="Start time 30 minutes earlier"]');
            await browser.click('button[aria-label="Start time 30 minutes earlier"]');
            await browser.click('button[aria-label="Reset start time to 09:00"]');
            expect(
                await browser.eval<string>(`document.querySelector('.settings-start-time output')?.value ?? ''`),
            ).toBe('09:00');
            await browser.click('button[aria-label="Start time 30 minutes earlier"]');

            expect(
                await browser.eval<{
                    hhmm: string | null;
                    scale: string | null;
                    clouds: string | null;
                    waves: string | null;
                }>(`({
                    hhmm: localStorage.getItem('jc-start-time-hhmm'),
                    scale: localStorage.getItem('jc-scale-mode'),
                    clouds: localStorage.getItem('jc-clouds'),
                    waves: localStorage.getItem('jc-waves'),
                })`),
            ).toEqual({ hhmm: '830', scale: 'integer', clouds: 'off', waves: 'off' });
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F7-T1-04: saves named custom CRT preset across reload and deletes it cleanly', async () => {
            const browser = await trackSession('f7-t1-04');
            await bootToLivePlayback(browser);

            await browser.press('s');
            await browser.eval(`document.querySelector('.johnny-crt').open = true`);
            await browser.waitForFn("document.querySelector('.johnny-crt')?.open === true");
            await browser.select('#jc-crt-model', 'creative');
            await browser.fill('input[aria-label="CRT preset name"]', 'Test CRT');
            await browser.eval(`(() => {
                const btns = [...document.querySelectorAll('.johnny-crt .crt-saved button')];
                btns.find((b) => b.textContent === 'Save preset')?.click();
            })()`);

            const savedRaw = await browser.eval<string>(`localStorage.getItem('jc-crt-presets-v1') ?? '[]'`);
            expect(JSON.parse(savedRaw).map((p: { name: string }) => p.name)).toContain('Test CRT');

            // Reload and delete
            await browser.open(server.url);
            await browser.waitForSelector('#start-overlay.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");
            await browser.click('#start-play-btn');
            await browser.waitForSelector('#enhanced-hud');
            await browser.press('s');
            await browser.eval(`document.querySelector('.johnny-crt').open = true`);
            await browser.select('select[aria-label="Saved CRT presets"]', '0');
            await browser.eval(`(() => {
                const btns = [...document.querySelectorAll('.johnny-crt .crt-saved button')];
                btns.find((b) => b.textContent === 'Delete preset')?.click();
            })()`);

            const afterDeleteRaw = await browser.eval<string>(`localStorage.getItem('jc-crt-presets-v1') ?? '[]'`);
            expect(JSON.parse(afterDeleteRaw)).toEqual([]);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F7-T1-05: activates #johnny-crt-output on desktop and resizes canvases across all scaling modes', async () => {
            const browser = await trackSession('f7-t1-05');
            await bootToLivePlayback(browser);
            await browser.setViewport(1280, 800, 1);

            await browser.waitForSelector('#johnny-crt-output');
            await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");

            const crtDims = await browser.eval<{ width: number; height: number; active: boolean }>(`(() => {
                const out = document.querySelector('#johnny-crt-output');
                return {
                    width: out?.width ?? 0,
                    height: out?.height ?? 0,
                    active: Boolean(document.querySelector('#root')?.classList.contains('jc-crt-active')),
                };
            })()`);
            expect(crtDims.active).toBe(true);
            expect(crtDims.width).toBeGreaterThan(0);
            expect(crtDims.height).toBeGreaterThan(0);

            // Switch CRT off and exercise all 4 scaling modes
            await browser.press('s');
            await browser.select('#jc-crt-look', 'original');
            await browser.click('#settings-fine-tuning summary');
            for (const mode of ['auto', 'integer', 'freeform', 'stretch']) {
                await browser.select('#jc-setting-scale', mode);
                await browser.waitMs(120);
                const rect = await browser.eval<{ w: number; h: number }>(`(() => {
                    const r = document.querySelector('#mainCanvas').getBoundingClientRect();
                    return { w: r.width, h: r.height };
                })()`);
                expect(rect.w).toBeGreaterThan(0);
                expect(rect.h).toBeGreaterThan(0);
            }
            expect(await browser.errors()).toEqual([]);
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[browser] F7-T2-01: blocked localStorage shows CRT save warning, runs in memory, and clears when storage recovers', async () => {
            const sandbox = createTempSandbox('f7-t2-01-');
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
            const browser = await trackSession('f7-t2-01');

            await browser.open(undefined, { initScripts: [blockLsInit] });
            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url, waitForSelector: null });
            await browser.eval(`window.name = '__e2e_block_ls'`);
            await browser.open(server.url);
            await browser.waitForSelector('#start-overlay.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");
            await browser.click('#start-play-btn');
            await browser.waitForSelector('#enhanced-hud');

            await browser.press('s');
            await browser.select('#jc-crt-look', 'vga');

            const warnState = await browser.eval<{ hidden: boolean; text: string }>(`({
                hidden: Boolean(document.querySelector('[data-crt-save-status]')?.hidden),
                text: document.querySelector('[data-crt-save-status]')?.textContent ?? '',
            })`);
            expect(warnState.hidden).toBe(false);
            expect(warnState.text).toBe('Changes could not be saved in this browser.');

            // Recover storage and verify warning clears
            await browser.eval(`window.name = ''`);
            await browser.select('#jc-crt-look', 'soft');
            expect(
                await browser.eval<boolean>(`Boolean(document.querySelector('[data-crt-save-status]')?.hidden)`),
            ).toBe(true);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F7-T2-02: enforces 20-preset cap, 40-char name limit, and VGA parameter clamping', async () => {
            const twentyPresets = Array.from({ length: 20 }, (_, idx) => ({
                name: `Preset ${idx + 1}`,
                settings: {
                    bypass: false,
                    blur: 0.2,
                    bleed: 0.1,
                    bloom: 0.1,
                    scanlines: 0.2,
                    curvature: 0.1,
                    vignette: 0.1,
                },
            }));
            const browser = await trackSession('f7-t2-02');
            await bootToLivePlayback(browser, {
                localStorage: { 'jc-crt-presets-v1': JSON.stringify(twentyPresets) },
            });

            await browser.press('s');
            await browser.eval(`document.querySelector('.johnny-crt').open = true`);
            await browser.select('#jc-crt-model', 'creative');

            const maxLen = await browser.eval<number>(
                `document.querySelector('input[aria-label="CRT preset name"]')?.maxLength ?? 0`,
            );
            expect(maxLen).toBe(40);

            await browser.fill('input[aria-label="CRT preset name"]', 'Preset 21');
            await browser.eval(`(() => {
                const btns = [...document.querySelectorAll('.johnny-crt .crt-saved button')];
                btns.find((b) => b.textContent === 'Save preset')?.click();
            })()`);

            const capState = await browser.eval<{ status: string; count: number }>(`({
                status: document.querySelector('.johnny-crt .crt-saved [role="status"]')?.textContent ?? '',
                count: JSON.parse(localStorage.getItem('jc-crt-presets-v1') ?? '[]').length,
            })`);
            expect(capState.status).toBe('Delete a preset before saving more (limit 20).');
            expect(capState.count).toBe(20);

            // Switch to VGA and feed out-of-bounds values
            await browser.select('#jc-crt-model', 'vga');
            await browser.eval(`(() => {
                const gamma = document.querySelector('#vga-gamma');
                const triads = document.querySelector('#vga-triads');
                gamma.max = '20';
                gamma.value = '9.9';
                gamma.dispatchEvent(new Event('input', { bubbles: true }));
                triads.min = '1';
                triads.value = '50';
                triads.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);

            const clampedVga = await browser.eval<{ gamma: number; triads: number }>(
                `JSON.parse(localStorage.getItem('jc-game-vga-v1') ?? '{}')`,
            );
            expect(clampedVga.gamma).toBeLessThanOrEqual(2.6);
            expect(clampedVga.triads).toBeGreaterThanOrEqual(320);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F7-T2-03: handles extreme 320x240 viewport and clamps #johnny-crt-output backing buffer <= 4096 at 4096x2160 dpr=3', async () => {
            const browser = await trackSession('f7-t2-03');
            await bootToLivePlayback(browser);

            await browser.setViewport(320, 240, 1);
            await browser.waitMs(200);
            const smallRect = await browser.eval<{ w: number; h: number }>(`(() => {
                const r = document.querySelector('#mainCanvas').getBoundingClientRect();
                return { w: r.width, h: r.height };
            })()`);
            expect(smallRect.w).toBeGreaterThanOrEqual(1);
            expect(smallRect.h).toBeGreaterThanOrEqual(1);

            await browser.setViewport(4096, 2160, 3);
            await browser.waitForFn("Boolean(document.querySelector('#johnny-crt-output'))");
            await browser.waitMs(250);
            const bigDims = await browser.eval<{ w: number; h: number }>(`(() => {
                const c = document.querySelector('#johnny-crt-output');
                return { w: c?.width ?? 0, h: c?.height ?? 0 };
            })()`);
            expect(bigDims.w).toBeGreaterThan(0);
            expect(bigDims.w).toBeLessThanOrEqual(4096);
            expect(bigDims.h).toBeLessThanOrEqual(4096);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F7-T2-04: suppresses VGA CRT below 160x120 output pixels and auto-recovers when enlarged', async () => {
            const browser = await trackSession('f7-t2-04');
            await bootToLivePlayback(browser);
            await browser.setViewport(1280, 800, 1);

            await browser.press('s');
            await browser.select('#jc-crt-look', 'vga');
            await browser.click('.settings-done');
            await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");

            // Shrink viewport so output canvas < 160x120
            await browser.setViewport(120, 90, 1);
            await browser.waitForFn("!document.querySelector('#root')?.classList.contains('jc-crt-active')");

            const vgaNotice = await browser.eval<string>(
                `document.querySelector('.johnny-picture [role="status"]')?.textContent ?? ''`,
            );
            expect(vgaNotice).toBe('VGA needs at least 160×120 output pixels. Showing the normal picture.');

            // Enlarge back -> auto-recovers
            await browser.setViewport(1280, 800, 1);
            await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F7-T2-05: handles transient WebGL context loss/restore and permanent null getContext fallback cleanly', async () => {
            const sandbox = createTempSandbox('f7-t2-05-');
            const hookGlInit = sandbox.writeFile(
                'hook-gl.js',
                `const origGetContext = HTMLCanvasElement.prototype.getContext;
                HTMLCanvasElement.prototype.getContext = function (type, attrs) {
                    if (window.sessionStorage.getItem('__e2e_null_gl') === '1' && (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl')) {
                        return null;
                    }
                    const ctx = origGetContext.call(this, type, attrs);
                    if (ctx && (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl')) {
                        const ext = ctx.getExtension('WEBGL_lose_context');
                        if (ext) window.__e2eLoseExt = ext;
                    }
                    return ctx;
                };`,
            );

            // 1. Transient context loss & recovery
            const browser = await trackSession('f7-t2-05-loss');
            await browser.open(undefined, { initScripts: [hookGlInit] });
            await bootToLivePlayback(browser);
            await browser.setViewport(1280, 800, 1);
            await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");
            await browser.waitForFn('Boolean(window.__e2eLoseExt)');

            await browser.eval(`window.__e2eLoseExt.loseContext()`);
            await browser.waitForFn("!document.querySelector('#root')?.classList.contains('jc-crt-active')");
            expect(
                await browser.eval<string>(
                    `document.querySelector('.johnny-picture [role="status"]')?.textContent ?? ''`,
                ),
            ).toContain('WebGL context lost');

            await browser.eval(`window.__e2eLoseExt.restoreContext()`);
            await browser.waitForFn("document.querySelector('#root')?.classList.contains('jc-crt-active')");
            expect(await browser.errors()).toEqual([]);

            // 2. Permanent null WebGL fallback
            const browserNull = await trackSession('f7-t2-05-null');
            const dgds = buildSyntheticDgds();
            await browserNull.open(undefined, { initScripts: [hookGlInit] });
            await browserNull.seedSyntheticArchive(dgds, { serverUrl: server.url, waitForSelector: null });
            await browserNull.eval(`window.sessionStorage.setItem('__e2e_null_gl', '1')`);
            await browserNull.open(server.url);
            await browserNull.waitForSelector('#start-overlay.visible');
            await browserNull.waitForFn("!document.querySelector('#jc-loading')");
            await browserNull.click('#start-play-btn');
            await browserNull.waitForSelector('#enhanced-hud');
            await browserNull.setViewport(1280, 800, 1);
            await browserNull.waitMs(250);

            expect(
                await browserNull.eval<{ active: boolean; status: string }>(`({
                    active: Boolean(document.querySelector('#root')?.classList.contains('jc-crt-active')),
                    status: document.querySelector('.johnny-picture [role="status"]')?.textContent ?? '',
                })`),
            ).toMatchObject({ active: false });
            expect(await browserNull.errors()).toEqual([]);
        });
    });
});
