// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as IdbModule from '../../../bottle/idb.ts';

const mocks = vi.hoisted(() => ({
    callOrder: [] as string[],
    getDB: vi.fn(async (options?: { reset?: boolean }) => {
        mocks.callOrder.push(`getDB:${Boolean(options?.reset)}:search=${window.location.search}`);
        return {} as IDBDatabase;
    }),
    loadFile: vi.fn<(name: string) => Promise<ArrayBuffer | undefined>>(async (name: string) => {
        mocks.callOrder.push(`loadFile:${name}`);
        return undefined;
    }),
    loadFiles: vi.fn<(names: readonly string[]) => Promise<Array<ArrayBuffer | undefined>>>(
        async (names: readonly string[]) => {
            mocks.callOrder.push(`loadFiles:${names.join(',')}:search=${window.location.search}`);
            return names.map(() => undefined);
        },
    ),
    loadResources: vi.fn(),
    startProcess: vi.fn(),
    stopProcess: vi.fn(() => true),
}));

vi.mock('../../../bottle/idb.ts', async (importOriginal) => {
    const actual = await importOriginal<typeof IdbModule>();
    return {
        ...actual,
        getDB: mocks.getDB,
        loadFile: mocks.loadFile,
        loadFiles: mocks.loadFiles,
        saveFile: vi.fn(async () => {}),
        saveFiles: vi.fn(async () => {}),
    };
});

vi.mock('../../../dgds/resource.ts', () => ({
    loadResources: mocks.loadResources,
    loadResourceEntry: vi.fn((entry: { data?: unknown }) => entry.data),
}));

vi.mock('../../../dgds/hosts/canvas-graphics.ts', () => ({
    drawScreen: vi.fn(),
    buildSpriteCanvas: vi.fn(() => null),
}));

vi.mock('../../../dgds/hosts/browser-audio-manager.ts', () => ({
    createAudioManager: vi.fn(() => ({
        context: { state: 'running', resume: vi.fn(async () => {}) },
        setEnabled: vi.fn(),
        setPaused: vi.fn(),
        stopAll: vi.fn(),
    })),
}));

vi.mock('../../../dgds/hosts/browser-process.ts', () => ({
    startProcess: mocks.startProcess,
    stopProcess: mocks.stopProcess,
    __DEBUG__: {
        getState: vi.fn(() => null),
        getPresentation: vi.fn(() => ({ scene: 1, name: 'TEST', playbackRate: 1 })),
        stepScene: vi.fn(),
        setPlaybackRate: vi.fn(),
        jumpToScene: vi.fn(),
        setNightMode: vi.fn(),
        refreshBackground: vi.fn(),
        saveTrace: vi.fn(),
    },
}));

vi.mock('../walking.ts', () => ({
    runJohnnyWalk: vi.fn(async () => {}),
    runJohnnyPose: vi.fn(async () => true),
}));

import { diagnostics } from '../../../dgds/hosts/browser-diagnostics.ts';
import { IdbResetFailedError } from '../../../bottle/idb.ts';
import { runJohnnyCastaway } from '../browser-app.ts';
import { createMemoryStorage, createPreferencesStore } from '../state/preferences-store.ts';
import { createJohnnyUIState } from '../state/ui-events.ts';
import { createUrlSyncService } from '../state/url-sync.ts';
import { runLoadingScreen } from '../ui/loading-screen.ts';
import { POINTER_IDLE_MS } from '../ui/saver-mode.ts';

const mountJohnnyDom = () => {
    document.body.innerHTML = `
        <div id="jc-loading" role="status"><div class="jc-loading-bar"></div></div>
        <canvas id="mainCanvas" width="640" height="480"></canvas>
        <canvas id="canvas" width="640" height="480"></canvas>
        <div id="data-error">
            <div id="data-error-card">
                <p class="detail"></p>
                <div class="instruction" id="upload-instruction">
                    <input type="file" id="file-picker" />
                </div>
            </div>
        </div>
        <div id="start-overlay">
            <button id="start-picture-btn"><canvas id="start-title-picture"></canvas></button>
            <button id="start-play-btn"></button>
            <button id="start-settings-btn"></button>
            <button id="start-help-btn"></button>
            <div id="start-help"></div>
        </div>
    `;
    for (const canvas of document.querySelectorAll('canvas')) {
        vi.spyOn(canvas, 'getContext').mockReturnValue({
            clearRect: vi.fn(),
            drawImage: vi.fn(),
        } as unknown as CanvasRenderingContext2D);
    }
};

describe('Johnny Castaway composition root', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.callOrder.length = 0;
        mocks.loadFile.mockReset();
        mocks.loadFile.mockImplementation(async (name: string) => {
            mocks.callOrder.push(`loadFile:${name}`);
            return undefined;
        });
        mocks.loadFiles.mockReset();
        mocks.loadFiles.mockImplementation(async (names: readonly string[]) => {
            mocks.callOrder.push(`loadFiles:${names.join(',')}:search=${window.location.search}`);
            return names.map(() => undefined);
        });
        mocks.loadResources.mockReset();
        mocks.startProcess.mockReset();
        mocks.stopProcess.mockReset();
        mocks.stopProcess.mockReturnValue(true);
        mountJohnnyDom();
    });

    afterEach(() => {
        diagnostics.setMode('off');
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        document.body.className = '';
        document.body.innerHTML = '';
    });

    it('consumes ?reset after resetting IDB while preserving other params, and sets data-error overlay immediately to lift #jc-loading', async () => {
        window.history.replaceState(null, '', '/?reset=1&faithfulRng=on#stage=ACTIVITY.ADS:1&day=2&mode=preview');
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({ ok: false, headers: new Headers() })),
        );

        const uiState = createJohnnyUIState();
        const urlSync = createUrlSyncService();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });

        const loadingPromise = runLoadingScreen({ uiState, art: [], maxWait: 10000 });
        await runJohnnyCastaway({ uiState, urlSync, preferences });

        expect(mocks.callOrder[0]).toBe('getDB:true:search=?reset=1&faithfulRng=on');
        expect(mocks.callOrder[1]).toBe('loadFiles:RESOURCE.MAP,RESOURCE.001,SCRANTIC.SCR:search=?faithfulRng=on');
        expect(mocks.getDB).toHaveBeenCalledWith({ reset: true, dbName: 'BottleDGDS' });
        expect(window.location.search).toBe('?faithfulRng=on');
        expect(window.location.hash).toBe('#stage=ACTIVITY.ADS:1&day=2&mode=preview');
        expect(uiState.getState().overlay).toBe('data-error');
        expect(document.getElementById('data-error')!.classList.contains('visible')).toBe(true);
        expect((window as unknown as Record<string, unknown>).__DGDS__).toBeUndefined();
        expect((window as unknown as Record<string, unknown>).__NEXT_SCRIPT_OVERRIDE__).toBeUndefined();
        expect((window as unknown as Record<string, unknown>).__bottleDropWired).toBeUndefined();

        await loadingPromise;
        expect(document.getElementById('jc-loading')).toBeNull();
    });

    it('preserves ?reset and never reads old IDB files when reset deletion fails', async () => {
        window.history.replaceState(null, '', '/?reset=1&faithfulRng=on#stage=ACTIVITY.ADS:1');
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        mocks.getDB.mockRejectedValueOnce(new IdbResetFailedError(new DOMException('Delete failed', 'UnknownError')));

        const uiState = createJohnnyUIState();
        const urlSync = createUrlSyncService();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });

        await runJohnnyCastaway({ uiState, urlSync, preferences });

        expect(window.location.search).toBe('?reset=1&faithfulRng=on');
        expect(mocks.loadFiles).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(uiState.getState().overlay).toBe('data-error');
        expect(document.getElementById('data-error')!.classList.contains('visible')).toBe(true);
        expect(document.querySelector('#data-error .detail')!.textContent).toContain(
            'Could not clear saved game data from IndexedDB',
        );
    });

    it('disposes saver mode and releases its screen wake lock when session exits with an error', async () => {
        window.history.replaceState(null, '', '/?saver');
        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'INTRO.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    { name: 'ACTIVITY.ADS', data: { resources: [], scenes: [] } },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        const release = vi.fn(async () => {});
        const sentinel = { release, addEventListener: vi.fn() };
        const wakeLockRequest = vi.fn(async () => sentinel);
        const origNavigator = window.navigator;
        Object.defineProperty(window, 'navigator', {
            configurable: true,
            value: { wakeLock: { request: wakeLockRequest } },
        });
        mocks.startProcess.mockImplementationOnce(() => {
            throw new Error('saver session crash');
        });

        try {
            const uiState = createJohnnyUIState();
            const urlSync = createUrlSyncService();
            const preferences = createPreferencesStore({ storage: createMemoryStorage() });

            await expect(runJohnnyCastaway({ uiState, urlSync, preferences })).rejects.toThrow('saver session crash');

            expect(wakeLockRequest).toHaveBeenCalledWith('screen');
            expect(release).toHaveBeenCalledOnce();
            expect(document.body.classList.contains('jc-saver')).toBe(false);
        } finally {
            Object.defineProperty(window, 'navigator', { configurable: true, value: origNavigator });
        }
    });

    it('does not re-enable fullView on replay after exiting ?saver mode and returning to title', async () => {
        window.history.replaceState(null, '', '/?saver');
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'INTRO.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    { name: 'ACTIVITY.ADS', data: { resources: [], scenes: [] } },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        let processRuns = 0;
        let onFirstProcess!: (complete: (res: { reason: string }) => void) => void;
        let onSecondProcess!: () => void;
        const firstProcessStarted = new Promise<(res: { reason: string }) => void>((resolve) => {
            onFirstProcess = resolve;
        });
        const secondProcessStarted = new Promise<void>((resolve) => {
            onSecondProcess = resolve;
        });

        mocks.startProcess.mockImplementation(({ onComplete }: { onComplete: (res: { reason: string }) => void }) => {
            processRuns++;
            if (processRuns === 1) onFirstProcess(onComplete);
            else onSecondProcess();
        });

        const uiState = createJohnnyUIState();
        const urlSync = createUrlSyncService();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });

        const appPromise = runJohnnyCastaway({ uiState, urlSync, preferences });
        const completeFirstRun = await firstProcessStarted;

        // Booted with ?saver: Full View is active.
        expect(uiState.getState().playing).toBe(true);
        expect(uiState.getState().fullView).toBe(true);

        // User exits Full View (disarms saver) and returns to the title screen.
        uiState.setFullView(false);
        expect(window.location.search).toBe('');
        completeFirstRun({ reason: 'stopped' });

        await vi.waitFor(() => {
            expect(uiState.getState().overlay).toBe('title');
            expect(uiState.getState().playing).toBe(false);
        });

        // Replay from title: onPlaybackChange(true) must observe saver.armed === false.
        document.getElementById('start-play-btn')!.click();
        await secondProcessStarted;

        expect(uiState.getState().playing).toBe(true);
        expect(uiState.getState().fullView).toBe(false);
        void appPromise;
    });

    it('wires Panel (D) in settings through onOpenDebugPanel to open #debug-menu without synthetic KeyboardEvent', async () => {
        window.history.replaceState(null, '', '/');
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'INTRO.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    { name: 'ACTIVITY.ADS', data: { resources: [], scenes: [] } },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        const uiState = createJohnnyUIState();
        const urlSync = createUrlSyncService();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });

        const appPromise = runJohnnyCastaway({ uiState, urlSync, preferences });
        await vi.waitFor(() => {
            expect(document.getElementById('settings-overlay')).not.toBeNull();
            expect(document.getElementById('debug-menu')).not.toBeNull();
        });

        const debugMenu = document.getElementById('debug-menu')!;
        document.getElementById('start-settings-btn')!.click();
        expect(document.getElementById('settings-overlay')!.getAttribute('aria-hidden')).toBe('false');
        expect(debugMenu.inert).toBe(true);

        const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
        const debugBtn = [...document.querySelectorAll<HTMLButtonElement>('#settings-overlay button')].find(
            (btn) => btn.innerText === 'Panel (D)',
        );
        expect(debugBtn).toBeDefined();

        debugBtn!.click();

        expect(document.getElementById('settings-overlay')!.getAttribute('aria-hidden')).toBe('true');
        expect(debugMenu.inert).toBe(false);
        expect(debugMenu.classList.contains('is-open')).toBe(true);
        expect(debugMenu.getAttribute('aria-hidden')).toBe('false');
        expect(diagnostics.enabled).toBe(true);
        expect(dispatchSpy).not.toHaveBeenCalled();

        // Exit runBrowserPresentation cleanly through finally so all UI handles destroy.
        mocks.startProcess.mockImplementationOnce(() => {
            throw new Error('end test run');
        });
        document.getElementById('start-play-btn')!.click();
        await expect(appPromise).rejects.toThrow('end test run');
        expect(document.getElementById('settings-overlay')).toBeNull();
        expect(document.getElementById('debug-menu')).toBeNull();
        expect(document.getElementById('scene-flow-overlay')).toBeNull();
        expect(document.getElementById('scene-flow-cog')).toBeNull();
        expect(document.getElementById('timeline-clock-notice')).toBeNull();
    });

    it('shares uiState between Settings and Timeline for mutual exclusion and destroys timeline DOM on exit', async () => {
        window.history.replaceState(null, '', '/');
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'INTRO.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    { name: 'ACTIVITY.ADS', data: { resources: [], scenes: [] } },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        const uiState = createJohnnyUIState();
        const urlSync = createUrlSyncService();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });

        const appPromise = runJohnnyCastaway({ uiState, urlSync, preferences });
        await vi.waitFor(() => {
            expect(document.getElementById('settings-overlay')).not.toBeNull();
            expect(document.getElementById('scene-flow-overlay')).not.toBeNull();
            expect(document.getElementById('timeline-clock-notice')).not.toBeNull();
        });

        const settingsOverlay = document.getElementById('settings-overlay')!;
        const timelineOverlay = document.getElementById('scene-flow-overlay')!;

        // Open Settings via 'S': blocks Timeline via 'T'
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
        expect(uiState.getState().activeDialog).toBe('settings');
        expect(settingsOverlay.getAttribute('aria-hidden')).toBe('false');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(uiState.getState().activeDialog).toBe('settings');
        expect(timelineOverlay.getAttribute('aria-hidden')).toBe('true');

        // Close Settings, open Timeline via 'T': blocks Settings via 'S'
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(uiState.getState().activeDialog).toBe('none');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(uiState.getState().activeDialog).toBe('timeline');
        expect(timelineOverlay.getAttribute('aria-hidden')).toBe('false');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
        expect(uiState.getState().activeDialog).toBe('timeline');
        expect(settingsOverlay.getAttribute('aria-hidden')).toBe('true');

        // Clean teardown via finally
        mocks.startProcess.mockImplementationOnce(() => {
            throw new Error('end test run');
        });
        document.getElementById('start-play-btn')!.click();
        await expect(appPromise).rejects.toThrow('end test run');
        expect(document.getElementById('settings-overlay')).toBeNull();
        expect(document.getElementById('scene-flow-overlay')).toBeNull();
        expect(document.getElementById('scene-flow-cog')).toBeNull();
        expect(document.getElementById('timeline-clock-notice')).toBeNull();
    });

    it('wires setupEnhancedUI with shared uiState and preferences and tears down DOM and body classes on exit', async () => {
        window.history.replaceState(null, '', '/');
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'INTRO.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    { name: 'ACTIVITY.ADS', data: { resources: [], scenes: [] } },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        let completeRun!: (res: { reason: string }) => void;
        const runStarted = new Promise<void>((resolve) => {
            mocks.startProcess.mockImplementationOnce(
                ({ onComplete }: { onComplete: (res: { reason: string }) => void }) => {
                    completeRun = onComplete;
                    resolve();
                },
            );
        });

        const uiState = createJohnnyUIState();
        const urlSync = createUrlSyncService();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });

        const appPromise = runJohnnyCastaway({ uiState, urlSync, preferences });
        await vi.waitFor(() => {
            expect(document.getElementById('start-play-btn')).not.toBeNull();
            expect(document.getElementById('settings-overlay')).not.toBeNull();
        });

        document.getElementById('start-play-btn')!.click();
        await runStarted;

        const hud = document.getElementById('enhanced-hud')!;
        expect(hud).not.toBeNull();
        expect(document.getElementById('jc-deck-restore-bar')).not.toBeNull();
        expect(document.getElementById('jc-pause-overlay')).not.toBeNull();
        expect(document.getElementById('jc-tv-osd')).not.toBeNull();
        expect(document.body.classList.contains('jc-deck-visible')).toBe(true);

        // Settings ('S') blocks enhanced shortcuts (H, B, F, Space)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
        expect(uiState.getState().activeDialog).toBe('settings');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
        expect(hud.classList.contains('is-hidden')).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
        expect(uiState.getState().fullView).toBe(false);

        // Close Settings via Escape -> Timeline ('T') also blocks enhanced shortcuts
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(uiState.getState().activeDialog).toBe('none');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(uiState.getState().activeDialog).toBe('timeline');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
        expect(hud.classList.contains('is-hidden')).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);

        // Close Timeline -> enhanced shortcuts work and #jc-deck-restore-close syncs [data-setting="tv-tab"]
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(uiState.getState().activeDialog).toBe('none');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
        expect(hud.classList.contains('is-hidden')).toBe(true);

        const tvTabSelect = document.querySelector('[data-setting="tv-tab"]') as HTMLSelectElement;
        expect(tvTabSelect.value).toBe('shown');
        document.getElementById('jc-deck-restore-close')!.click();
        expect(tvTabSelect.value).toBe('hidden');
        expect(uiState.getState().tvTab).toBe('hidden');
        expect(preferences.get('jc-tv-tab')).toBe('hidden');

        // Return to title cleans up enhanced HUD, restore bar, overlays, and body classes
        completeRun({ reason: 'stopped' });
        await vi.waitFor(() => {
            expect(uiState.getState().overlay).toBe('title');
            expect(document.getElementById('enhanced-hud')).toBeNull();
        });
        expect(document.getElementById('jc-deck-restore-bar')).toBeNull();
        expect(document.getElementById('jc-pause-overlay')).toBeNull();
        expect(document.getElementById('jc-tv-osd')).toBeNull();
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);

        // Exit runJohnnyCastaway cleanly
        mocks.startProcess.mockImplementationOnce(() => {
            throw new Error('end test run');
        });
        document.getElementById('start-play-btn')!.click();
        await expect(appPromise).rejects.toThrow('end test run');
    });

    it('releases the superseded saver handle at mount handoff and preserves replacement saver state when Mount 1 finishes late', async () => {
        vi.useFakeTimers();
        window.history.replaceState(null, '', '/?saver');
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'INTRO.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    { name: 'ACTIVITY.ADS', data: { resources: [], scenes: [] } },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        const sentinels: {
            release: ReturnType<typeof vi.fn<() => Promise<void>>>;
            addEventListener: ReturnType<typeof vi.fn>;
        }[] = [];
        const wakeLockRequest = vi.fn(async () => {
            const sentinel = { release: vi.fn(async () => {}), addEventListener: vi.fn() };
            sentinels.push(sentinel);
            return sentinel;
        });
        const origNavigator = window.navigator;
        Object.defineProperty(window, 'navigator', {
            configurable: true,
            value: { wakeLock: { request: wakeLockRequest } },
        });

        let processRuns = 0;
        let onFirstProcess!: (complete: (res: { reason: string }) => void) => void;
        let onSecondProcess!: (complete: (res: { reason: string }) => void) => void;
        const firstProcessStarted = new Promise<(res: { reason: string }) => void>((resolve) => {
            onFirstProcess = resolve;
        });
        const secondProcessStarted = new Promise<(res: { reason: string }) => void>((resolve) => {
            onSecondProcess = resolve;
        });

        mocks.startProcess.mockImplementation(({ onComplete }: { onComplete: (res: { reason: string }) => void }) => {
            processRuns++;
            if (processRuns === 1) onFirstProcess(onComplete);
            else if (processRuns === 2) onSecondProcess(onComplete);
            else throw new Error('end test run');
        });

        try {
            const uiState1 = createJohnnyUIState();
            const mount1Promise = runJohnnyCastaway({
                uiState: uiState1,
                urlSync: createUrlSyncService(),
                preferences: createPreferencesStore({ storage: createMemoryStorage() }),
            });
            const completeMount1 = await firstProcessStarted;
            await vi.advanceTimersByTimeAsync(0);

            expect(wakeLockRequest).toHaveBeenCalledTimes(1);
            expect(sentinels[0]!.release).not.toHaveBeenCalled();
            expect(document.body.classList.contains('jc-saver')).toBe(true);

            // Remount on the same document supersedes Mount 1 synchronously and releases saver #1 at handoff.
            const uiState2 = createJohnnyUIState();
            const mount2Promise = runJohnnyCastaway({
                uiState: uiState2,
                urlSync: createUrlSyncService(),
                preferences: createPreferencesStore({ storage: createMemoryStorage() }),
            });
            expect(sentinels[0]!.release).toHaveBeenCalledOnce();

            const completeMount2 = await secondProcessStarted;
            await vi.advanceTimersByTimeAsync(0);
            await vi.advanceTimersByTimeAsync(POINTER_IDLE_MS);

            expect(wakeLockRequest).toHaveBeenCalledTimes(2);
            expect(sentinels[1]!.release).not.toHaveBeenCalled();
            expect(document.body.classList.contains('jc-saver')).toBe(true);
            expect(document.body.classList.contains('jc-saver-idle')).toBe(true);

            // Late completion of superseded Mount 1 must not clobber Mount 2's saver classes or wake lock.
            completeMount1({ reason: 'aborted' });
            await mount1Promise;
            expect(document.body.classList.contains('jc-saver')).toBe(true);
            expect(document.body.classList.contains('jc-saver-idle')).toBe(true);
            expect(sentinels[1]!.release).not.toHaveBeenCalled();

            // Cleanly tear down Mount 2 through return-to-title -> throwing restart.
            completeMount2({ reason: 'stopped' });
            await vi.advanceTimersByTimeAsync(0);
            document.getElementById('start-play-btn')!.click();
            await expect(mount2Promise).rejects.toThrow('end test run');
            expect(sentinels[1]!.release).toHaveBeenCalledOnce();
            expect(document.body.classList.contains('jc-saver')).toBe(false);
            expect(document.body.classList.contains('jc-saver-idle')).toBe(false);
        } finally {
            Object.defineProperty(window, 'navigator', { configurable: true, value: origNavigator });
            window.history.replaceState(null, '', '/');
            vi.useRealTimers();
        }
    });

    it('clears HUD body classes when a playing mount is superseded by a mount waiting on the interactive title screen', async () => {
        window.history.replaceState(null, '', '/');
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'INTRO.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    { name: 'ACTIVITY.ADS', data: { resources: [], scenes: [] } },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        let completeMount1!: (res: { reason: string }) => void;
        const mount1Started = new Promise<void>((resolve) => {
            mocks.startProcess.mockImplementationOnce(
                ({ onComplete }: { onComplete: (res: { reason: string }) => void }) => {
                    completeMount1 = onComplete;
                    resolve();
                },
            );
        });

        const uiState1 = createJohnnyUIState();
        const mount1 = runJohnnyCastaway({
            uiState: uiState1,
            urlSync: createUrlSyncService(),
            preferences: createPreferencesStore({ storage: createMemoryStorage({ 'jc-shelf': 'receded' }) }),
        });

        await vi.waitFor(() => expect(uiState1.getState().overlay).toBe('title'));
        document.getElementById('start-play-btn')!.click();
        await mount1Started;

        expect(document.getElementById('enhanced-hud')).not.toBeNull();
        expect(document.body.classList.contains('jc-deck-visible')).toBe(true);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);

        // Supersede Mount 1 with Mount 2 staying on the interactive title screen (no replacement HUD yet).
        const uiState2 = createJohnnyUIState();
        const mount2 = runJohnnyCastaway({
            uiState: uiState2,
            urlSync: createUrlSyncService(),
            preferences: createPreferencesStore({ storage: createMemoryStorage() }),
        });

        await vi.waitFor(() => {
            expect(uiState2.getState().overlay).toBe('title');
            expect(document.getElementById('enhanced-hud')).toBeNull();
        });
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);

        completeMount1({ reason: 'aborted' });
        await expect(mount1).resolves.toBeUndefined();

        mocks.startProcess.mockImplementationOnce(() => {
            throw new Error('end test run');
        });
        document.getElementById('start-play-btn')!.click();
        await expect(mount2).rejects.toThrow('end test run');
    });
});
