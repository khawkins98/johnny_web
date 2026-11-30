// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAITHFUL_RNG_SEED_OFFSET } from '../../dgds/scripting/faithful-rng.ts';
import type { FaithfulRng } from '../../dgds/scripting/faithful-rng.ts';
import {
    defineGamePackage,
    type BottleMountTargets,
    type BottleOverlayKind,
    type BottleStorageAdapter,
} from '../game-package.ts';
import type * as IdbModule from '../idb.ts';

const mocks = vi.hoisted(() => ({
    callOrder: [] as string[],
    getDB: vi.fn(async (options?: { reset?: boolean }) => {
        mocks.callOrder.push(`getDB:${Boolean(options?.reset)}`);
        return {} as IDBDatabase;
    }),
    loadFile: vi.fn<(name: string) => Promise<ArrayBuffer | undefined>>(async (name: string) => {
        mocks.callOrder.push(`loadFile:${name}`);
        return undefined;
    }),
    loadFiles: vi.fn<(names: readonly string[]) => Promise<Array<ArrayBuffer | undefined>>>(
        async (names: readonly string[]) => {
            mocks.callOrder.push(`loadFiles:${names.join(',')}`);
            return names.map(() => undefined);
        },
    ),
    extractArchiveToIndexedDB: vi.fn(async () => ({})),
    loadResources: vi.fn(),
    drawScreen: vi.fn(),
    buildSpriteCanvas: vi.fn(() => null),
    startProcess: vi.fn(),
    stopProcess: vi.fn(() => true),
    createAudioManager: vi.fn(() => ({
        context: { state: 'running', resume: vi.fn(async () => {}) },
        setEnabled: vi.fn(),
        setPaused: vi.fn(),
        stopAll: vi.fn(),
    })),
}));

vi.mock('../idb.ts', async (importOriginal) => {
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

vi.mock('../extractor.ts', () => ({
    extractArchiveToIndexedDB: mocks.extractArchiveToIndexedDB,
}));

vi.mock('../../dgds/resource.ts', () => ({
    loadResources: mocks.loadResources,
    loadResourceEntry: vi.fn((entry: { data?: unknown }) => entry.data),
}));

vi.mock('../../dgds/hosts/canvas-graphics.ts', () => ({
    drawScreen: mocks.drawScreen,
    buildSpriteCanvas: mocks.buildSpriteCanvas,
}));

vi.mock('../../dgds/hosts/browser-audio-manager.ts', () => ({
    createAudioManager: mocks.createAudioManager,
}));

vi.mock('../../dgds/hosts/browser-process.ts', () => ({
    startProcess: mocks.startProcess,
    stopProcess: mocks.stopProcess,
    __DEBUG__: {
        getState: vi.fn(() => null),
        jumpToScene: vi.fn(),
        setNightMode: vi.fn(),
        refreshBackground: vi.fn(),
        saveTrace: vi.fn(),
    },
}));

import { runBrowserPresentation } from '../browser-presentation.ts';
import { setupDebugUI } from '../debug-ui.ts';
import { IdbResetBlockedError, IdbResetFailedError } from '../idb.ts';

const spaceQuestMini = defineGamePackage({
    id: 'space-quest-mini',
    title: 'Space Quest Mini',
    version: '2.0',
    resources: {
        map: 'WORLD.MAP',
        archive: 'GAME.PAK',
        intro: 'TITLE.SCR',
        activity: 'BRIDGE.SCN',
        archiveSpec: {
            rawEntries: ['WORLD.MAP'],
            compressedEntries: [
                { archiveName: 'GAME.PA$', outputName: 'GAME.PAK' },
                { archiveName: 'AUDIO.SN$', outputName: 'AUDIO.SND' },
            ],
        },
    },
    background: {},
    audio: {
        archive: 'AUDIO.SND',
        sampleOffsets: [-1],
    },
    debug: {
        dayCount: 5,
        scriptExtensions: ['.SCN', '.CMD'],
    },
});

const createMountDom = (): {
    mountTargets: BottleMountTargets;
    overlays: BottleOverlayKind[];
    playingStates: boolean[];
    stageHashes: string[];
    storage: BottleStorageAdapter;
    memoryMap: Map<string, string>;
} => {
    document.body.innerHTML = `
        <canvas id="sq-bg" width="640" height="480"></canvas>
        <canvas id="sq-fg" width="640" height="480"></canvas>
        <div id="sq-start">
            <canvas id="sq-title-art"></canvas>
            <button id="sq-play"></button>
            <button id="sq-pic"></button>
            <button id="sq-help-btn"></button>
            <div id="sq-help"></div>
            <button id="sq-settings-btn"></button>
        </div>
        <div id="sq-err">
            <div id="sq-card">
                <p id="sq-detail"></p>
                <div id="sq-inst"></div>
                <div id="sq-upload"><input id="sq-picker" type="file" /></div>
            </div>
        </div>
    `;
    for (const canvas of document.querySelectorAll('canvas')) {
        vi.spyOn(canvas, 'getContext').mockReturnValue({
            clearRect: vi.fn(),
            drawImage: vi.fn(),
        } as unknown as CanvasRenderingContext2D);
    }

    const memoryMap = new Map<string, string>();
    const storage: BottleStorageAdapter = {
        getItem: (key) => memoryMap.get(key) ?? null,
        setItem: (key, value) => {
            memoryMap.set(key, value);
        },
        removeItem: (key) => {
            memoryMap.delete(key);
        },
    };
    const overlays: BottleOverlayKind[] = [];
    const playingStates: boolean[] = [];
    const stageHashes: string[] = [];

    return {
        overlays,
        playingStates,
        stageHashes,
        storage,
        memoryMap,
        mountTargets: {
            mainCanvas: document.getElementById('sq-bg') as HTMLCanvasElement,
            canvas: document.getElementById('sq-fg') as HTMLCanvasElement,
            startOverlay: document.getElementById('sq-start'),
            titlePicture: document.getElementById('sq-title-art') as HTMLCanvasElement,
            startPlayButton: document.getElementById('sq-play'),
            startPictureButton: document.getElementById('sq-pic'),
            startHelpButton: document.getElementById('sq-help-btn'),
            startHelp: document.getElementById('sq-help'),
            startSettingsButton: document.getElementById('sq-settings-btn'),
            dataErrorOverlay: document.getElementById('sq-err'),
            dataErrorCard: document.getElementById('sq-card'),
            dataErrorDetail: document.getElementById('sq-detail'),
            dataErrorInstruction: document.getElementById('sq-inst'),
            uploadInstruction: document.getElementById('sq-upload'),
            filePicker: document.getElementById('sq-picker') as HTMLInputElement,
            onOverlayChange: (overlay) => overlays.push(overlay),
            onPlaybackChange: (playing) => playingStates.push(playing),
            onStageHashChange: (hash) => stageHashes.push(hash),
            storage,
            isSoundEnabled: () => storage.getItem('sq-sound') !== 'off',
        },
    };
};

describe('non-Johnny Bottle game package integration', () => {
    const nativeSetTimeout = globalThis.setTimeout;
    const scheduledTimers = new Set<number | ReturnType<typeof setTimeout>>();

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.callOrder.length = 0;
        mocks.loadFile.mockImplementation(async (name: string) => {
            mocks.callOrder.push(`loadFile:${name}`);
            return undefined;
        });
        mocks.loadFiles.mockImplementation(async (names: readonly string[]) => {
            mocks.callOrder.push(`loadFiles:${names.join(',')}`);
            return names.map(() => undefined);
        });
        vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
            fn: TimerHandler,
            delay?: number,
            ...args: unknown[]
        ) => {
            const id = nativeSetTimeout(fn, delay, ...args);
            scheduledTimers.add(id);
            return id;
        }) as typeof setTimeout);
        document.body.innerHTML = '';
    });

    afterEach(() => {
        for (const id of scheduledTimers) clearTimeout(id as ReturnType<typeof setTimeout>);
        scheduledTimers.clear();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('boots a non-Johnny package with custom mount targets, resetStorage before IDB open, immediate data-error overlay, and archive drop', async () => {
        const { mountTargets, overlays } = createMountDom();
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error('offline');
            }),
        );

        await runBrowserPresentation({
            game: spaceQuestMini,
            mountTargets,
            resetStorage: true,
            setupSettingsUI: () => ({ open: vi.fn() }),
        });

        expect(mocks.callOrder).toEqual(['getDB:true', 'loadFiles:WORLD.MAP,GAME.PAK,AUDIO.SND']);
        expect(mocks.getDB).toHaveBeenCalledWith({ reset: true, dbName: 'BottleDGDS:space-quest-mini' });
        expect(mocks.loadFiles).toHaveBeenCalledWith(['WORLD.MAP', 'GAME.PAK', 'AUDIO.SND'], {
            dbName: 'BottleDGDS:space-quest-mini',
        });
        expect(overlays).toEqual(['data-error']);
        expect(document.getElementById('sq-err')!.classList.contains('visible')).toBe(true);
        expect((window as unknown as Record<string, unknown>).__bottleDropWired).toBeUndefined();

        const file = new File([new Uint8Array([1, 2, 3])], 'space-quest.zip', { type: 'application/zip' });
        Object.defineProperty(file, 'arrayBuffer', {
            value: async () => new Uint8Array([1, 2, 3]).buffer,
        });
        const dropEvent = new Event('drop') as Event & { dataTransfer: unknown };
        dropEvent.dataTransfer = { getData: () => '', files: [file] };
        window.dispatchEvent(dropEvent);
        await vi.waitFor(() => {
            expect(mocks.extractArchiveToIndexedDB).toHaveBeenCalledOnce();
        });
        expect(mocks.extractArchiveToIndexedDB).toHaveBeenCalledWith(
            expect.objectContaining({
                filename: 'space-quest.zip',
                game: spaceQuestMini,
            }),
        );
    });

    it('discovers custom script extensions via resourceProvider.names(), honors dayCount, routes stage hashes, and avoids localStorage and globals', async () => {
        const { mountTargets, overlays, playingStates, stageHashes, storage } = createMountDom();
        storage.setItem('sq-sound', 'off');
        const localStorageSpy = vi.spyOn(Storage.prototype, 'getItem');
        const replaceStateSpy = vi.spyOn(window.history, 'replaceState');

        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'TITLE.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    {
                        name: 'BRIDGE.SCN',
                        data: { resources: [], scenes: [{ tagId: { id: 1, description: 'Bridge' } }] },
                    },
                    { name: 'CARGO.CMD', data: { scenes: [{ tagId: { id: 2, description: 'Cargo' } }] } },
                    { name: 'LOGO.BMP', data: { images: [] } },
                ],
                loadEntry: (name: string) =>
                    name === 'TITLE.SCR' ? { images: [{ width: 4, height: 4, pixels: [] }] } : { scenes: [] },
            }),
        });

        let stopLoop = false;
        mocks.startProcess.mockImplementation(({ onComplete }: { onComplete: (res: { reason: string }) => void }) => {
            stopLoop = true;
            onComplete({ reason: 'stopped' });
        });

        const debugSequence = {
            preview: vi.fn((script: string, tagId: number) => ({ script, tagId, preview: true })),
            planFrom: vi.fn(),
            status: vi.fn(() => null),
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            getStoryDay: vi.fn(() => 2),
        };

        const runPromise = runBrowserPresentation({
            game: spaceQuestMini,
            mountTargets,
            setupDebugUI,
            debugSequence,
            debugStoryDayKey: 'sq-debug-day',
            setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
            selectScene: () => ({ script: 'BRIDGE.SCN', tagId: 1 }),
        });

        await vi.waitFor(() => {
            expect(overlays).toEqual(['title']);
        });
        expect(document.getElementById('sq-start')!.classList.contains('visible')).toBe(true);

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        const scriptSelect = document.querySelectorAll('#debug-menu select')[0] as HTMLSelectElement;
        expect([...scriptSelect.options].map((option) => option.value)).toEqual(['BRIDGE.SCN', 'CARGO.CMD']);

        const daySelect = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        expect([...daySelect.options].map((option) => option.value)).toEqual(['1', '2', '3', '4', '5']);

        const startDebugBtn = [...document.querySelectorAll('#debug-menu button')].find(
            (btn) => (btn as HTMLButtonElement).textContent === 'Start Debug Run',
        ) as HTMLButtonElement;
        startDebugBtn.click();
        expect(stageHashes).toEqual(['#stage=BRIDGE.SCN:1&day=2&mode=sequence']);
        expect(replaceStateSpy).not.toHaveBeenCalled();

        document.getElementById('sq-play')!.click();
        await vi.waitFor(() => {
            expect(stopLoop).toBe(true);
            expect(playingStates).toContain(true);
        });
        expect(overlays).toContain('none');
        expect(localStorageSpy).not.toHaveBeenCalled();
        expect((window as unknown as Record<string, unknown>).__DGDS__).toBeUndefined();
        expect((window as unknown as Record<string, unknown>).__NEXT_SCRIPT_OVERRIDE__).toBeUndefined();
        expect((window as unknown as Record<string, unknown>).__bottleDropWired).toBeUndefined();

        // Trigger a second play click so the loop exits cleanly when our test ends, or verify runPromise is settled at next title
        await vi.waitFor(() => {
            expect(playingStates).toEqual([true, false]);
        });
        void runPromise;
    });

    it('aborts stale drop-zone listeners when showDataError is re-invoked on the same dataErrorCard for a different game', async () => {
        const { mountTargets } = createMountDom();
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error('offline');
            }),
        );

        const gameA = defineGamePackage({ ...spaceQuestMini, id: 'game-a', title: 'Game A' });
        const gameB = defineGamePackage({ ...spaceQuestMini, id: 'game-b', title: 'Game B' });

        await runBrowserPresentation({
            game: gameA,
            mountTargets,
            setupSettingsUI: () => ({ open: vi.fn() }),
        });
        await runBrowserPresentation({
            game: gameB,
            mountTargets,
            setupSettingsUI: () => ({ open: vi.fn() }),
        });

        const file = new File([new Uint8Array([1, 2, 3])], 'game-b.zip', { type: 'application/zip' });
        Object.defineProperty(file, 'arrayBuffer', {
            value: async () => new Uint8Array([1, 2, 3]).buffer,
        });
        const dropEvent = new Event('drop') as Event & { dataTransfer: unknown };
        dropEvent.dataTransfer = { getData: () => '', files: [file] };
        window.dispatchEvent(dropEvent);

        await vi.waitFor(() => {
            expect(mocks.extractArchiveToIndexedDB).toHaveBeenCalledOnce();
        });
        expect(mocks.extractArchiveToIndexedDB).toHaveBeenCalledWith(
            expect.objectContaining({
                filename: 'game-b.zip',
                game: gameB,
            }),
        );
    });

    it('wires DebugUIHandle.open() to setupSettingsUI onOpenDebugPanel and destroys handles on presentation exit', async () => {
        const { mountTargets, overlays } = createMountDom();
        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'TITLE.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    {
                        name: 'BRIDGE.SCN',
                        data: { resources: [], scenes: [{ tagId: { id: 1, description: 'Bridge' }, script: [] }] },
                    },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        const debugHandle = {
            open: vi.fn(),
            close: vi.fn(),
            toggle: vi.fn(),
            destroy: vi.fn(),
        };
        const sceneFlowHandle = {
            open: vi.fn(),
            destroy: vi.fn(),
        };
        let capturedOnOpenDebugPanel: (() => void) | undefined;

        const runPromise = runBrowserPresentation({
            game: spaceQuestMini,
            mountTargets,
            setupDebugUI: () => debugHandle,
            setupSceneFlowUI: () => sceneFlowHandle,
            setupSettingsUI: ({ onOpenDebugPanel }) => {
                capturedOnOpenDebugPanel = onOpenDebugPanel;
                return { open: vi.fn(), refreshLayout: vi.fn() };
            },
        });

        await vi.waitFor(() => {
            expect(overlays).toEqual(['title']);
        });

        expect(capturedOnOpenDebugPanel).toBeTypeOf('function');
        capturedOnOpenDebugPanel?.();
        expect(debugHandle.open).toHaveBeenCalledOnce();

        mocks.startProcess.mockImplementationOnce(() => {
            throw new Error('simulated runtime failure');
        });
        document.getElementById('sq-play')!.click();

        await expect(runPromise).rejects.toThrow('simulated runtime failure');
        expect(debugHandle.destroy).toHaveBeenCalledOnce();
        expect(sceneFlowHandle.destroy).toHaveBeenCalledOnce();
    });

    it('cleans up debugUI and sceneFlow in finally when setupSettingsUI or setupSceneFlowUI throws during initialization', async () => {
        const { mountTargets } = createMountDom();
        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'TITLE.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    {
                        name: 'BRIDGE.SCN',
                        data: { resources: [], scenes: [{ tagId: { id: 1, description: 'Bridge' }, script: [] }] },
                    },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        let debugDestroySpy: ReturnType<typeof vi.spyOn> | undefined;
        const sceneFlowHandle = {
            open: vi.fn(),
            destroy: vi.fn(),
        };

        await expect(
            runBrowserPresentation({
                game: spaceQuestMini,
                mountTargets,
                setupDebugUI: (options) => {
                    const handle = setupDebugUI(options);
                    debugDestroySpy = vi.spyOn(handle, 'destroy');
                    return handle;
                },
                setupSceneFlowUI: () => sceneFlowHandle,
                setupSettingsUI: () => {
                    throw new Error('settings init failed');
                },
            }),
        ).rejects.toThrow('settings init failed');

        expect(debugDestroySpy).toHaveBeenCalledOnce();
        expect(sceneFlowHandle.destroy).toHaveBeenCalledOnce();
        expect(document.querySelector('#debug-menu')).toBeNull();

        await expect(
            runBrowserPresentation({
                game: spaceQuestMini,
                mountTargets,
                setupDebugUI: (options) => {
                    const handle = setupDebugUI(options);
                    debugDestroySpy = vi.spyOn(handle, 'destroy');
                    return handle;
                },
                setupSceneFlowUI: () => {
                    throw new Error('sceneFlow init failed');
                },
                setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
            }),
        ).rejects.toThrow('sceneFlow init failed');

        expect(debugDestroySpy).toHaveBeenCalledOnce();
        expect(document.querySelector('#debug-menu')).toBeNull();
    });

    it('surfaces data-error overlay when the intro screen resource is missing or empty', async () => {
        const { mountTargets, overlays } = createMountDom();
        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [],
                loadEntry: () => null,
            }),
        });

        await expect(
            runBrowserPresentation({
                game: spaceQuestMini,
                mountTargets,
                setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
            }),
        ).resolves.toBeUndefined();

        expect(overlays).toEqual(['data-error']);
        expect(document.getElementById('sq-err')!.classList.contains('visible')).toBe(true);
        expect(document.getElementById('sq-detail')!.textContent).toContain('TITLE.SCR');
    });

    it('seeds ?faithfulRng=on from audio archive (sndBuf), not resource archive (arcBuf), and ignores all-zero tables', async () => {
        const makeSeedBuf = (i: number, j: number, wordI: number, wordJ: number): ArrayBuffer => {
            const bytes = new Uint8Array(FAITHFUL_RNG_SEED_OFFSET + 4 + 56 * 2);
            const view = new DataView(bytes.buffer);
            view.setUint16(FAITHFUL_RNG_SEED_OFFSET, j, true);
            view.setUint16(FAITHFUL_RNG_SEED_OFFSET + 2, i, true);
            view.setUint16(FAITHFUL_RNG_SEED_OFFSET + 4 + i * 2, wordI, true);
            view.setUint16(FAITHFUL_RNG_SEED_OFFSET + 4 + j * 2, wordJ, true);
            return bytes.buffer;
        };

        const mapBuf = new Uint8Array([1, 2, 3]).buffer;
        const arcBuf = makeSeedBuf(55, 24, 1000, 234); // firstWord = 1234 (wrong file)
        const sndBuf = makeSeedBuf(55, 24, 5000, 678); // firstWord = 5678 (right file)
        const zeroSndBuf = new ArrayBuffer(FAITHFUL_RNG_SEED_OFFSET + 4 + 56 * 2);

        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'TITLE.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    {
                        name: 'BRIDGE.SCN',
                        data: { resources: [], scenes: [{ tagId: { id: 1, description: 'Bridge' }, script: [] }] },
                    },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        const prevUrl = window.location.pathname + window.location.search + window.location.hash;
        window.history.replaceState(null, '', '/?faithfulRng=on');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            // 1. Valid distinct seeds: reads sndBuf (5678), never arcBuf (1234).
            {
                const { mountTargets } = createMountDom();
                mocks.loadFiles.mockResolvedValueOnce([mapBuf, arcBuf, sndBuf]);
                mocks.startProcess.mockImplementationOnce(() => {
                    throw new Error('end rng test 1');
                });
                let configuredRng: FaithfulRng | null = null;
                await expect(
                    runBrowserPresentation({
                        game: spaceQuestMini,
                        mountTargets,
                        autoStart: () => true,
                        configureStoryRandom: (rng) => {
                            configuredRng = rng;
                        },
                        setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
                    }),
                ).rejects.toThrow('end rng test 1');

                expect(configuredRng).not.toBeNull();
                expect(mocks.startProcess).toHaveBeenLastCalledWith(
                    expect.objectContaining({ storyRandom: configuredRng }),
                );
                expect(configuredRng!.nextWord()).toBe(5678);
            }

            // 2. All-zero sndBuf table: fails validation even when arcBuf holds a valid seed.
            {
                const { mountTargets } = createMountDom();
                mocks.loadFiles.mockResolvedValueOnce([mapBuf, arcBuf, zeroSndBuf]);
                mocks.startProcess.mockImplementationOnce(() => {
                    throw new Error('end rng test 2');
                });
                const configureStoryRandom = vi.fn();
                await expect(
                    runBrowserPresentation({
                        game: spaceQuestMini,
                        mountTargets,
                        autoStart: () => true,
                        configureStoryRandom,
                        setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
                    }),
                ).rejects.toThrow('end rng test 2');

                expect(configureStoryRandom).not.toHaveBeenCalled();
                expect(warnSpy).toHaveBeenCalledWith(
                    expect.stringContaining('Faithful RNG unavailable'),
                    expect.any(RangeError),
                );
            }
        } finally {
            warnSpy.mockRestore();
            window.history.replaceState(null, '', prevUrl || '/');
        }
    });

    it('unsubscribes debugSequence upstream status when runBrowserPresentation exits', async () => {
        const { mountTargets } = createMountDom();
        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValue([buf, buf, buf]);
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    { name: 'TITLE.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    {
                        name: 'BRIDGE.SCN',
                        data: { resources: [], scenes: [{ tagId: { id: 1, description: 'Bridge' }, script: [] }] },
                    },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        const unsubscribeSpy = vi.fn();
        let publishUpstream: ((status: { storyDay: number } | null) => void) | undefined;
        const debugSequence = {
            preview: vi.fn((script: string, tagId: number) => ({ script, tagId, preview: true })),
            planFrom: vi.fn(),
            status: vi.fn(() => ({ storyDay: 1 })),
            subscribeStatus: vi.fn((listener: (status: { storyDay: number } | null) => void) => {
                publishUpstream = listener;
                return unsubscribeSpy;
            }),
        };

        mocks.startProcess.mockImplementationOnce(() => {
            throw new Error('presentation exit');
        });

        await expect(
            runBrowserPresentation({
                game: spaceQuestMini,
                mountTargets,
                autoStart: () => true,
                debugSequence,
                setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
            }),
        ).rejects.toThrow('presentation exit');

        expect(debugSequence.subscribeStatus).toHaveBeenCalledOnce();
        expect(unsubscribeSpy).toHaveBeenCalledOnce();
        debugSequence.status.mockClear();
        publishUpstream?.({ storyDay: 2 });
        expect(debugSequence.status).not.toHaveBeenCalled();
    });

    it('surfaces blocked reset guidance when IndexedDB deletion is blocked by another open tab', async () => {
        const { mountTargets, overlays } = createMountDom();
        mocks.getDB.mockRejectedValueOnce(new IdbResetBlockedError());

        await expect(
            runBrowserPresentation({
                game: spaceQuestMini,
                mountTargets,
                resetStorage: true,
                setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
            }),
        ).resolves.toBeUndefined();

        expect(overlays).toEqual(['data-error']);
        expect(document.getElementById('sq-err')!.classList.contains('visible')).toBe(true);
        expect(document.getElementById('sq-detail')!.textContent).toContain('blocked by another open tab');
        expect((document.getElementById('sq-upload') as HTMLElement).hidden).toBe(true);
        expect((document.getElementById('sq-picker') as HTMLInputElement).disabled).toBe(true);
        expect(mocks.loadFiles).not.toHaveBeenCalled();

        // Dispatching a drop while reset is blocked must NOT trigger archive import.
        const blockedDropFile = new File([new Uint8Array([1, 2, 3])], 'blocked.zip', { type: 'application/zip' });
        const blockedDrop = new Event('drop') as Event & { dataTransfer: unknown };
        blockedDrop.dataTransfer = { getData: () => '', files: [blockedDropFile] };
        window.dispatchEvent(blockedDrop);
        await Promise.resolve();
        expect(mocks.extractArchiveToIndexedDB).not.toHaveBeenCalled();
    });

    it('surfaces retryable data-error guidance and skips reading old files or consuming reset when deletion fails', async () => {
        const { mountTargets, overlays } = createMountDom();
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const onResetStorageComplete = vi.fn();
        mocks.getDB.mockRejectedValueOnce(new IdbResetFailedError(new DOMException('I/O failure', 'UnknownError')));

        await expect(
            runBrowserPresentation({
                game: spaceQuestMini,
                mountTargets,
                resetStorage: true,
                onResetStorageComplete,
                setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
            }),
        ).resolves.toBeUndefined();

        expect(overlays).toEqual(['data-error']);
        expect(document.getElementById('sq-err')!.classList.contains('visible')).toBe(true);
        expect(document.getElementById('sq-detail')!.textContent).toContain(
            'Could not clear saved game data from IndexedDB',
        );
        expect((document.getElementById('sq-upload') as HTMLElement).hidden).toBe(true);
        expect((document.getElementById('sq-picker') as HTMLInputElement).disabled).toBe(true);
        expect(mocks.loadFiles).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(onResetStorageComplete).not.toHaveBeenCalled();

        const failedDropFile = new File([new Uint8Array([1, 2, 3])], 'failed.zip', { type: 'application/zip' });
        const failedDrop = new Event('drop') as Event & { dataTransfer: unknown };
        failedDrop.dataTransfer = { getData: () => '', files: [failedDropFile] };
        window.dispatchEvent(failedDrop);
        await Promise.resolve();
        expect(mocks.extractArchiveToIndexedDB).not.toHaveBeenCalled();

        // Subsequent non-reset failure restores import controls cleanly.
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error('offline');
            }),
        );
        await expect(
            runBrowserPresentation({
                game: spaceQuestMini,
                mountTargets,
                resetStorage: false,
                setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
            }),
        ).resolves.toBeUndefined();
        expect((document.getElementById('sq-upload') as HTMLElement).hidden).toBe(false);
        expect((document.getElementById('sq-picker') as HTMLInputElement).disabled).toBe(false);
    });

    it('dismisses a stale data-error overlay and its window drop listeners when a subsequent mount succeeds', async () => {
        const { mountTargets, overlays } = createMountDom();
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error('offline');
            }),
        );

        await runBrowserPresentation({
            game: spaceQuestMini,
            mountTargets,
            setupSettingsUI: () => ({ open: vi.fn() }),
        });
        expect(overlays).toEqual(['data-error']);
        expect(document.getElementById('sq-err')!.classList.contains('visible')).toBe(true);
        document.getElementById('sq-card')!.classList.add('dragover');

        // Make valid resources available in IndexedDB and remount on the same DOM.
        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValueOnce([buf, buf, buf]);
        mocks.loadResources.mockReturnValueOnce({
            getResource: () => ({
                entries: [
                    { name: 'TITLE.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    {
                        name: 'BRIDGE.SCN',
                        data: { resources: [], scenes: [{ tagId: { id: 1, description: 'Bridge' }, script: [] }] },
                    },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });
        mocks.startProcess.mockImplementationOnce(() => {
            throw new Error('stop after start');
        });

        await expect(
            runBrowserPresentation({
                game: spaceQuestMini,
                mountTargets,
                autoStart: () => true,
                setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
            }),
        ).rejects.toThrow('stop after start');

        expect(document.getElementById('sq-err')!.classList.contains('visible')).toBe(false);
        expect(document.getElementById('sq-card')!.classList.contains('dragover')).toBe(false);

        const dropped = new File([new Uint8Array([1, 2, 3])], 'late.zip', { type: 'application/zip' });
        const dropEvent = new Event('drop') as Event & { dataTransfer: unknown };
        dropEvent.dataTransfer = { getData: () => '', files: [dropped] };
        window.dispatchEvent(dropEvent);
        await Promise.resolve();
        expect(mocks.extractArchiveToIndexedDB).not.toHaveBeenCalled();
    });

    it('surfaces data-error instead of starting playback when configured activity resolves to a non-ADS resource', async () => {
        const { mountTargets, overlays } = createMountDom();
        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValueOnce([buf, buf, buf]);
        mocks.loadResources.mockReturnValueOnce({
            getResource: () => ({
                entries: [
                    { name: 'TITLE.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                    { name: 'BRIDGE.SCN', data: { images: [{ width: 4, height: 4, pixels: [] }] } },
                ],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        await runBrowserPresentation({
            game: spaceQuestMini,
            mountTargets,
            setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
        });

        expect(overlays).toEqual(['data-error']);
        expect(mocks.startProcess).not.toHaveBeenCalled();
        expect(document.getElementById('sq-detail')!.textContent).toContain(
            'BRIDGE.SCN is not a valid ADS activity script.',
        );
    });

    it('surfaces data-error instead of starting playback when configured activity is missing from the archive', async () => {
        const { mountTargets, overlays } = createMountDom();
        const buf = new Uint8Array([1, 2, 3]).buffer;
        mocks.loadFiles.mockResolvedValueOnce([buf, buf, buf]);
        mocks.loadResources.mockReturnValueOnce({
            getResource: () => ({
                entries: [{ name: 'TITLE.SCR', data: { images: [{ width: 4, height: 4, pixels: [] }] } }],
                loadEntry: () => ({ images: [{ width: 4, height: 4, pixels: [] }] }),
            }),
        });

        await runBrowserPresentation({
            game: spaceQuestMini,
            mountTargets,
            autoStart: () => true,
            setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
        });

        expect(overlays).toEqual(['data-error']);
        expect(mocks.startProcess).not.toHaveBeenCalled();
        expect(document.getElementById('sq-detail')!.textContent).toContain('missing BRIDGE.SCN');
    });
});
