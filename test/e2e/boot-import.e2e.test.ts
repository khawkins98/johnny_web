import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildSyntheticArchiveBundle } from './fixtures/synthetic-archive.ts';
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

describe('F3: Synthetic Archive Import, Boot & IDB Persistence', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[browser] F3-T1-01: uploads synthetic .zip via #file-picker, stores in BottleDGDS, and boots to #start-overlay.visible', async () => {
            const sandbox = createTempSandbox('f3-t1-01-');
            const bundle = buildSyntheticArchiveBundle();
            const zipPath = sandbox.writeFile('johnny-synthetic.zip', bundle.zipBytes);
            const browser = await trackSession('f3-t1-01');

            await browser.open(server.url);
            await browser.waitForSelector('#data-error.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            await browser.upload('#file-picker', zipPath);
            await browser.waitForFn(
                "document.querySelector('#upload-instruction')?.textContent?.includes('Reloading') || document.querySelector('#start-overlay.visible')",
            );
            await browser.waitForSelector('#start-overlay.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            const idbKeys = await browser.eval<string[]>(`(async () => {
                const db = await new Promise((resolve, reject) => {
                    const req = indexedDB.open('BottleDGDS', 1);
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
                const keys = await new Promise((resolve, reject) => {
                    const tx = db.transaction('files', 'readonly');
                    const req = tx.objectStore('files').getAllKeys();
                    req.onsuccess = () => resolve(req.result.map(String).sort());
                    req.onerror = () => reject(req.error);
                });
                db.close();
                return keys;
            })()`);

            expect(idbKeys).toEqual(['RESOURCE.001', 'RESOURCE.MAP', 'SCRANTIC.SCR']);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F3-T1-02: drops raw synthetic .ima onto window, extracts FAT12+TSComp, and boots to #start-overlay.visible', async () => {
            const bundle = buildSyntheticArchiveBundle();
            const browser = await trackSession('f3-t1-02');

            await browser.open(server.url);
            await browser.waitForSelector('#data-error.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            await browser.dropFile(bundle.imaBytes, 'JOHNNY.IMA');
            await browser.waitForSelector('#start-overlay.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            const hasDataError = await browser.eval<boolean>(`Boolean(document.querySelector('#data-error.visible'))`);
            expect(hasDataError).toBe(false);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F3-T1-03: warm boots directly from BottleDGDS on reload with non-blank #start-title-picture', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f3-t1-03');

            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url });
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            // Reload and confirm warm boot without #data-error
            await browser.open(server.url);
            await browser.waitForSelector('#start-overlay.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            const titleState = await browser.eval<{
                dataErrorVisible: boolean;
                width: number;
                height: number;
                hasNonZeroPixel: boolean;
            }>(`(() => {
                const canvas = document.querySelector('#start-title-picture');
                const ctx = canvas?.getContext('2d');
                let hasNonZeroPixel = false;
                if (ctx && canvas.width > 0 && canvas.height > 0) {
                    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                    for (let i = 0; i < data.length; i += 4) {
                        if (data[i] || data[i + 1] || data[i + 2]) {
                            hasNonZeroPixel = true;
                            break;
                        }
                    }
                }
                return {
                    dataErrorVisible: Boolean(document.querySelector('#data-error.visible')),
                    width: canvas?.width ?? 0,
                    height: canvas?.height ?? 0,
                    hasNonZeroPixel,
                };
            })()`);

            expect(titleState.dataErrorVisible).toBe(false);
            expect(titleState.width).toBeGreaterThan(0);
            expect(titleState.height).toBeGreaterThan(0);
            expect(titleState.hasNonZeroPixel).toBe(true);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F3-T1-04: title screen About, Options, and Play controls open/close and start playback', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f3-t1-04');

            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url });
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            await browser.click('#start-help-btn');
            const helpOpen = await browser.eval<{ visible: boolean; expanded: string | null }>(`({
                visible: Boolean(document.querySelector('#start-help.visible')),
                expanded: document.querySelector('#start-help-btn')?.getAttribute('aria-expanded') ?? null,
            })`);
            expect(helpOpen).toEqual({ visible: true, expanded: 'true' });

            await browser.click('#start-settings-btn');
            await browser.waitForFn(
                "document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false'",
            );
            await browser.click('.settings-done');
            await browser.waitForFn(
                "document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'true'",
            );

            await browser.click('#start-play-btn');
            await browser.waitForSelector('#enhanced-hud');
            await browser.waitForFn("!document.querySelector('#start-overlay.visible')");

            const playing = await browser.eval<{ hudVisible: boolean; hasDeck: boolean }>(`({
                hudVisible: document.body.classList.contains('jc-deck-visible'),
                hasDeck: Boolean(document.querySelector('#jc-deck')),
            })`);
            expect(playing.hudVisible).toBe(true);
            expect(playing.hasDeck).toBe(true);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F3-T1-05: ?reset deletes BottleDGDS, strips ?reset from URL, and shows #data-error.visible', async () => {
            const dgds = buildSyntheticDgds();
            const browser = await trackSession('f3-t1-05');

            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url });
            await browser.open(`${server.url}/?reset`);
            await browser.waitForSelector('#data-error.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            const resetState = await browser.eval<{ search: string; keyCount: number }>(`(async () => {
                const db = await new Promise((resolve, reject) => {
                    const req = indexedDB.open('BottleDGDS', 1);
                    req.onupgradeneeded = (e) => {
                        const d = e.target.result;
                        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
                const keys = await new Promise((resolve, reject) => {
                    const tx = db.transaction('files', 'readonly');
                    const req = tx.objectStore('files').getAllKeys();
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
                db.close();
                return { search: window.location.search, keyCount: keys.length };
            })()`);

            expect(resetState.search).toBe('');
            expect(resetState.keyCount).toBe(0);
            expect(await browser.errors()).toEqual([]);
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[browser] F3-T2-01: corrupt ZIP upload displays Error, clears extracting lock, and allows immediate retry', async () => {
            const sandbox = createTempSandbox('f3-t2-01-');
            const corruptPath = sandbox.writeFile('corrupt.zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]));
            const validBundle = buildSyntheticArchiveBundle();
            const validPath = sandbox.writeFile('valid.zip', validBundle.zipBytes);
            const browser = await trackSession('f3-t2-01');

            await browser.open(server.url);
            await browser.waitForSelector('#data-error.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            await browser.upload('#file-picker', corruptPath);
            await browser.waitForFn(
                "document.querySelector('#upload-instruction')?.textContent?.startsWith('Error:') && !document.querySelector('#data-error-card')?.dataset.isExtracting",
            );

            const errText = await browser.eval<string>(
                `document.querySelector('#upload-instruction')?.textContent ?? ''`,
            );
            expect(errText).toMatch(/^Error:/);

            // Immediate retry succeeds
            await browser.upload('#file-picker', validPath);
            await browser.waitForSelector('#start-overlay.visible');
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F3-T2-02: FAT12 archive missing SCRANTIC.SC$ rejects cleanly without overwriting partial BottleDGDS files', async () => {
            const sandbox = createTempSandbox('f3-t2-02-');
            const dgds = buildSyntheticDgds();
            const badBundle = buildSyntheticArchiveBundle({ omitEntries: ['SCRANTIC.SC$'] });
            const badZipPath = sandbox.writeFile('missing-scrantic.zip', badBundle.zipBytes);
            const browser = await trackSession('f3-t2-02');

            await browser.open(server.url);
            await browser.waitForSelector('#data-error.visible');

            // Pre-seed two existing records (leaving SCRANTIC.SCR absent so #data-error stays visible)
            const mapB64 = Buffer.from(dgds.resourceMap).toString('base64');
            const arcB64 = Buffer.from(dgds.resource001).toString('base64');
            await browser.eval(`(async () => {
                const decode = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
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
                    tx.objectStore('files').put(decode(${JSON.stringify(mapB64)}), 'RESOURCE.MAP');
                    tx.objectStore('files').put(decode(${JSON.stringify(arcB64)}), 'RESOURCE.001');
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => reject(tx.error);
                });
                db.close();
                return true;
            })()`);

            await browser.upload('#file-picker', badZipPath);
            await browser.waitForFn("document.querySelector('#upload-instruction')?.textContent?.startsWith('Error:')");

            const storedInfo = await browser.eval<{ keys: string[]; mapLen: number }>(`(async () => {
                const db = await new Promise((resolve, reject) => {
                    const req = indexedDB.open('BottleDGDS', 1);
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
                const info = await new Promise((resolve, reject) => {
                    const tx = db.transaction('files', 'readonly');
                    const store = tx.objectStore('files');
                    const keysReq = store.getAllKeys();
                    const mapReq = store.get('RESOURCE.MAP');
                    tx.oncomplete = () =>
                        resolve({
                            keys: keysReq.result.map(String).sort(),
                            mapLen: mapReq.result ? mapReq.result.byteLength : 0,
                        });
                    tx.onerror = () => reject(tx.error);
                });
                db.close();
                return info;
            })()`);

            expect(storedInfo.keys).toEqual(['RESOURCE.001', 'RESOURCE.MAP']);
            expect(storedInfo.mapLen).toBe(dgds.resourceMap.byteLength);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F3-T2-03: unsupported file extension drop (notes.txt) is rejected cleanly without error', async () => {
            const browser = await trackSession('f3-t2-03');

            await browser.open(server.url);
            await browser.waitForSelector('#data-error.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            await browser.dropFile(new TextEncoder().encode('hello world'), 'notes.txt', 'text/plain');
            await browser.waitMs(250);

            const state = await browser.eval<{ visible: boolean; extracting: string; inst: string }>(`({
                visible: Boolean(document.querySelector('#data-error.visible')),
                extracting: document.querySelector('#data-error-card')?.dataset.isExtracting ?? '',
                inst: document.querySelector('#upload-instruction')?.textContent ?? '',
            })`);

            expect(state.visible).toBe(true);
            expect(state.extracting).toBe('');
            expect(state.inst).not.toMatch(/Error:|Extracting/i);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F3-T2-04: blocked indexedDB.open degrades gracefully to #data-error.visible with zero uncaught errors', async () => {
            const sandbox = createTempSandbox('f3-t2-04-');
            const initScript = sandbox.writeFile(
                'block-idb.js',
                `Object.defineProperty(window.indexedDB, 'open', {
                    configurable: true,
                    value: () => { throw new DOMException('IndexedDB blocked', 'SecurityError'); },
                });`,
            );
            const browser = await trackSession('f3-t2-04');

            await browser.open(server.url, { initScripts: [initScript] });
            await browser.waitForSelector('#data-error.visible');
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            expect(await browser.eval<boolean>(`Boolean(document.querySelector('#data-error.visible'))`)).toBe(true);
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F3-T2-05: missing INTRO.SCR surfaces #data-error.visible recovery screen with zero uncaught errors', async () => {
            const dgds = buildSyntheticDgds({ omitIntro: true });
            const browser = await trackSession('f3-t2-05');

            await browser.seedSyntheticArchive(dgds, {
                serverUrl: server.url,
                waitForSelector: '#data-error.visible',
            });
            await browser.waitForFn("!document.querySelector('#jc-loading')");

            const state = await browser.eval<{ visible: boolean; detail: string }>(`({
                visible: Boolean(document.querySelector('#data-error.visible')),
                detail: document.querySelector('#data-error .detail')?.textContent ?? '',
            })`);

            expect(state.visible).toBe(true);
            expect(state.detail).toContain('INTRO.SCR');
            expect(await browser.errors()).toEqual([]);
        });

        it('[browser] F3-T2-06: blocked ?reset disables archive import, preserves ?reset until unblocked reload, and clears BottleDGDS on retry', async () => {
            const dgds = buildSyntheticDgds();
            const bundle = buildSyntheticArchiveBundle();
            const browser = await trackSession('f3-t2-06');

            await browser.seedSyntheticArchive(dgds, { serverUrl: server.url });

            // Hold an unclosable IDB handle on the outer window, then mount an iframe to /?reset
            await browser.eval(`(async () => {
                const db = await new Promise((resolve, reject) => {
                    const req = indexedDB.open('BottleDGDS', 1);
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
                db.onversionchange = null;
                window.__blockingDb = db;
                const frame = document.createElement('iframe');
                frame.id = 'reset-probe-frame';
                frame.src = ${JSON.stringify(`${server.url}/?reset`)};
                document.body.appendChild(frame);
            })()`);

            await browser.waitForFn(
                "Boolean(document.getElementById('reset-probe-frame')?.contentDocument?.querySelector('#data-error.visible')) && !document.getElementById('reset-probe-frame')?.contentDocument?.querySelector('#jc-loading')",
            );

            const blockedState = await browser.eval<{
                search: string;
                detail: string;
                uploadHidden: boolean;
                pickerDisabled: boolean;
            }>(`(() => {
                const frame = document.getElementById('reset-probe-frame');
                const doc = frame.contentDocument;
                return {
                    search: frame.contentWindow.location.search,
                    detail: doc.querySelector('#data-error .detail')?.textContent ?? '',
                    uploadHidden: Boolean(doc.querySelector('#upload-instruction')?.hidden),
                    pickerDisabled: Boolean(doc.querySelector('#file-picker')?.disabled),
                };
            })()`);

            expect(blockedState.search).toBe('?reset');
            expect(blockedState.detail).toContain('blocked by another open tab');
            expect(blockedState.uploadHidden).toBe(true);
            expect(blockedState.pickerDisabled).toBe(true);

            // Dropping a ZIP while blocked must not start extraction
            await browser.eval(`(() => {
                const frame = document.getElementById('reset-probe-frame');
                const win = frame.contentWindow;
                const dt = new win.DataTransfer();
                dt.items.add(new win.File([new Uint8Array(${JSON.stringify(Array.from(bundle.zipBytes))})], 'blocked.zip', { type: 'application/zip' }));
                const dropEvent = new win.Event('drop', { cancelable: true });
                Object.defineProperty(dropEvent, 'dataTransfer', { value: dt });
                win.dispatchEvent(dropEvent);
            })()`);
            await browser.waitMs(200);

            const afterDropState = await browser.eval<{ visible: boolean; extracting: string; inst: string }>(`(() => {
                const doc = document.getElementById('reset-probe-frame').contentDocument;
                return {
                    visible: Boolean(doc.querySelector('#data-error.visible')),
                    extracting: doc.querySelector('#data-error-card')?.dataset.isExtracting ?? '',
                    inst: doc.querySelector('#upload-instruction')?.textContent ?? '',
                };
            })()`);
            expect(afterDropState.visible).toBe(true);
            expect(afterDropState.extracting).toBe('');
            expect(afterDropState.inst).not.toMatch(/Extracting|Reloading/i);

            // Release blocking handle and reload the iframe to finish ?reset cleanly
            await browser.eval(`(() => {
                const frame = document.getElementById('reset-probe-frame');
                frame.contentWindow.__probeBeforeReload = true;
                window.__blockingDb?.close();
                window.__blockingDb = null;
                frame.contentWindow.location.reload();
            })()`);

            await browser.waitForFn(
                "(() => { const f = document.getElementById('reset-probe-frame'); return Boolean(f?.contentWindow) && !f.contentWindow.__probeBeforeReload && Boolean(f.contentDocument?.querySelector('#data-error.visible')) && !f.contentDocument?.querySelector('#jc-loading') && f.contentWindow.location.search === ''; })()",
            );

            const recoveredState = await browser.eval<{
                search: string;
                uploadHidden: boolean;
                pickerDisabled: boolean;
                keyCount: number;
            }>(`(async () => {
                const frame = document.getElementById('reset-probe-frame');
                const doc = frame.contentDocument;
                const db = await new Promise((resolve, reject) => {
                    const req = indexedDB.open('BottleDGDS', 1);
                    req.onupgradeneeded = (e) => {
                        const d = e.target.result;
                        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
                const keys = await new Promise((resolve, reject) => {
                    const tx = db.transaction('files', 'readonly');
                    const req = tx.objectStore('files').getAllKeys();
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
                db.close();
                return {
                    search: frame.contentWindow.location.search,
                    uploadHidden: Boolean(doc.querySelector('#upload-instruction')?.hidden),
                    pickerDisabled: Boolean(doc.querySelector('#file-picker')?.disabled),
                    keyCount: keys.length,
                };
            })()`);

            expect(recoveredState.search).toBe('');
            expect(recoveredState.uploadHidden).toBe(false);
            expect(recoveredState.pickerDisabled).toBe(false);
            expect(recoveredState.keyCount).toBe(0);
            expect(await browser.errors()).toEqual([]);
        });
    });
});
