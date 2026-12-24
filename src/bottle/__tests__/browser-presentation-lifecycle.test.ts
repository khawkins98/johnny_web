// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserPlayback } from '../../dgds/hosts/browser-playback.ts';
import { createMemoryStorage } from '../../dgds/utils/memory-storage.ts';
import { createPreferencesStore } from '../../games/johnny/state/preferences-store.ts';
import { createJohnnyUIState } from '../../games/johnny/state/ui-events.ts';
import { setupEnhancedUI } from '../../games/johnny/ui/enhanced.ts';
import { clearActiveDataErrorListeners } from '../data-error-overlay.ts';
import { defineGamePackage } from '../game-package.ts';
import { loadFiles } from '../idb.ts';
import type * as IdbModule from '../idb.ts';

const mocks = vi.hoisted(() => ({
    audioManagers: [] as Array<{
        context: { state: string; resume: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
        setEnabled: ReturnType<typeof vi.fn>;
        setPaused: ReturnType<typeof vi.fn>;
        stopAll: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
    }>,
    createAudioManager: vi.fn(),
    loadResources: vi.fn(),
    startProcess: vi.fn(),
    stopProcess: vi.fn((_reason?: string, _owner?: object) => true),
}));

vi.mock('../idb.ts', async (importOriginal) => {
    const actual = await importOriginal<typeof IdbModule>();
    return {
        ...actual,
        getDB: vi.fn(async () => ({}) as IDBDatabase),
        loadFile: vi.fn(async () => new ArrayBuffer(16)),
        loadFiles: vi.fn(async (names: readonly string[]) => names.map(() => new ArrayBuffer(16))),
        saveFile: vi.fn(async () => {}),
        saveFiles: vi.fn(async () => {}),
    };
});

vi.mock('../../dgds/resource.ts', () => ({
    loadResources: mocks.loadResources,
    loadResourceEntry: vi.fn((entry: { data?: unknown }) => entry.data),
}));

vi.mock('../../dgds/hosts/canvas-graphics.ts', () => ({
    drawScreen: vi.fn(),
    buildSpriteCanvas: vi.fn(() => null),
}));

vi.mock('../../dgds/hosts/browser-audio-manager.ts', () => ({
    createAudioManager: mocks.createAudioManager,
}));

vi.mock('../../dgds/hosts/browser-process.ts', () => ({
    startProcess: mocks.startProcess,
    stopProcess: mocks.stopProcess,
    __DEBUG__: {
        getState: vi.fn(() => null),
        getPresentation: vi.fn(() => ({ scene: 1, name: 'TEST', playbackRate: browserPlayback.rate })),
        stepScene: vi.fn(),
        setPlaybackRate: vi.fn(),
        jumpToScene: vi.fn(),
        setNightMode: vi.fn(),
        refreshBackground: vi.fn(),
        saveTrace: vi.fn(),
    },
}));

import { runBrowserPresentation } from '../browser-presentation.ts';
import { acquireMountSession, loadBrowserPresentationResources } from '../presentation-resources.ts';

const testGame = defineGamePackage({
    id: 'lifecycle-test',
    title: 'Lifecycle Test',
    version: '1.0',
    resources: {
        map: 'WORLD.MAP',
        archive: 'GAME.PAK',
        intro: 'TITLE.SCR',
        activity: 'SCENE.ADS',
        archiveSpec: { rawEntries: ['WORLD.MAP'], compressedEntries: [] },
    },
    background: {},
    audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
});

describe('runBrowserPresentation lifecycle cleanup', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.stopProcess.mockReturnValue(true);
        browserPlayback.reset();
        mocks.audioManagers.length = 0;
        mocks.createAudioManager.mockImplementation(() => {
            const am = {
                context: { state: 'suspended', resume: vi.fn(async () => {}), close: vi.fn(async () => {}) },
                setEnabled: vi.fn(),
                setPaused: vi.fn(),
                stopAll: vi.fn(),
                dispose: vi.fn(async () => {}),
            };
            mocks.audioManagers.push(am);
            return am;
        });
        const introResource = {
            images: [{ width: 2, height: 2, pixels: new Uint8Array([0, 1, 2, 3]) }],
        };
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [
                    {
                        name: 'SCENE.ADS',
                        data: { resources: [], scenes: [{ tagId: { id: 1, description: 'Scene' }, script: [] }] },
                    },
                ],
                loadEntry: () => introResource,
            }),
        });
        mocks.startProcess.mockImplementation(() => {
            throw new Error('session terminated');
        });
        document.body.innerHTML = `<canvas id="bg" width="640" height="480"></canvas><canvas id="fg" width="640" height="480"></canvas>`;
        for (const canvas of document.querySelectorAll('canvas')) {
            vi.spyOn(canvas, 'getContext').mockReturnValue({
                clearRect: vi.fn(),
                drawImage: vi.fn(),
            } as unknown as CanvasRenderingContext2D);
        }
    });

    afterEach(() => {
        clearActiveDataErrorListeners();
        browserPlayback.reset();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it('unsubscribes browserPlayback, stops and disposes audio, balances playback state, and aborts gesture listeners on throwing exits', async () => {
        const subscribeSpy = vi.spyOn(browserPlayback, 'subscribe');
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const playbackStates: boolean[] = [];

        // Run #1 exits via throwing setupEnhancedUI before startProcess even starts
        await expect(
            runBrowserPresentation({
                game: testGame,
                mountTargets,
                setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                setupEnhancedUI: () => {
                    throw new Error('enhanced UI failed');
                },
                onPlaybackChange: (playing) => playbackStates.push(playing),
                autoStart: () => true,
            }),
        ).rejects.toThrow('enhanced UI failed');

        // Run #2 runs sequentially, throws inside startProcess, and tears down
        await expect(
            runBrowserPresentation({
                game: testGame,
                mountTargets,
                setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                onPlaybackChange: (playing) => playbackStates.push(playing),
                autoStart: () => true,
            }),
        ).rejects.toThrow('session terminated');

        expect(playbackStates).toEqual([true, false, true, false]);
        expect(subscribeSpy).toHaveBeenCalledTimes(2);
        expect(mocks.audioManagers).toHaveLength(2);
        expect(mocks.audioManagers[0]!.stopAll).toHaveBeenCalled();
        expect(mocks.audioManagers[0]!.dispose).toHaveBeenCalledOnce();
        expect(mocks.audioManagers[1]!.stopAll).toHaveBeenCalled();
        expect(mocks.audioManagers[1]!.dispose).toHaveBeenCalledOnce();
        mocks.audioManagers[0]!.setPaused.mockClear();
        mocks.audioManagers[1]!.setPaused.mockClear();

        // Mutating browserPlayback after both runs exited must NOT invoke stale subscribers
        browserPlayback.setPaused(true);
        browserPlayback.setPaused(false);
        expect(mocks.audioManagers[0]!.setPaused).not.toHaveBeenCalled();
        expect(mocks.audioManagers[1]!.setPaused).not.toHaveBeenCalled();

        // Dispatching pointerdown/keydown after teardown must NOT invoke leaked gesture listeners
        window.dispatchEvent(new Event('pointerdown'));
        window.dispatchEvent(new Event('keydown'));
        expect(mocks.audioManagers[0]!.context.resume).not.toHaveBeenCalled();
        expect(mocks.audioManagers[1]!.context.resume).not.toHaveBeenCalled();
    });

    it('reuses AudioManager across ordinary return to title, rejects buttonless second title wait, and supports onStartReady', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const settingsDestroy = vi.fn();

        // 1. Autostart-only mount without onStartReady: Run 1 plays, returns to title, then second interactive wait rejects cleanly
        mocks.startProcess.mockImplementationOnce(
            ({ onComplete }: { onComplete: (res: { reason: string }) => void }) => {
                onComplete({ reason: 'stopped' });
            },
        );
        await expect(
            runBrowserPresentation({
                game: testGame,
                mountTargets,
                setupSettingsUI: () => ({ open: vi.fn(), destroy: settingsDestroy }),
                autoStart: () => true,
            }),
        ).rejects.toThrow(/requires mountTargets\.startPlayButton/i);
        expect(mocks.audioManagers).toHaveLength(1);
        expect(mocks.audioManagers[0]!.stopAll).toHaveBeenCalled();
        expect(mocks.audioManagers[0]!.dispose).toHaveBeenCalledOnce();
        expect(settingsDestroy).toHaveBeenCalledOnce();

        // 2. Autostart-only mount WITH onStartReady: second title visit invokes onStartReady(start) and reuses existing AudioManager
        let titleStarts = 0;
        let processCalls = 0;
        mocks.startProcess.mockImplementation(({ onComplete }: { onComplete: (res: { reason: string }) => void }) => {
            processCalls += 1;
            if (processCalls === 1) {
                onComplete({ reason: 'stopped' });
            } else {
                throw new Error('second run complete');
            }
        });
        await expect(
            runBrowserPresentation({
                game: testGame,
                mountTargets,
                setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                autoStart: () => true,
                onStartReady: (start) => {
                    titleStarts += 1;
                    expect(mocks.audioManagers[1]!.dispose).not.toHaveBeenCalled();
                    expect(mocks.audioManagers[1]!.stopAll).toHaveBeenCalled();
                    start();
                },
            }),
        ).rejects.toThrow('second run complete');
        expect(titleStarts).toBe(1);
        expect(processCalls).toBe(2);
        expect(mocks.audioManagers).toHaveLength(2);
        expect(mocks.audioManagers[1]!.dispose).toHaveBeenCalledOnce();
    });

    it('propagates mount abort into pending interlude and rejects without starting a late ADS process (S2 Case A)', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        mocks.startProcess.mockImplementation(() => {});

        let interludeSignal: AbortSignal | null = null;
        let resolveInterlude!: () => void;

        const controller = new AbortController();
        const playbackStates: boolean[] = [];
        let settled = false;
        let resolvedInterlude = false;

        const runPromise = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: controller.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            autoStart: () => true,
            onPlaybackChange: (playing) => playbackStates.push(playing),
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 1, walk: { id: 'w1' } }),
            runInterlude: ({ signal }) => {
                interludeSignal = signal;
                return new Promise<void>((resolve) => {
                    resolveInterlude = () => {
                        resolvedInterlude = true;
                        resolve();
                    };
                });
            },
        }).finally(() => {
            settled = true;
        });

        await vi.waitFor(() => expect(interludeSignal).not.toBeNull());
        expect(interludeSignal!.aborted).toBe(false);
        expect(playbackStates).toEqual([true]);

        controller.abort(new DOMException('Cancelled mid-walk', 'AbortError'));
        expect(interludeSignal!.aborted).toBe(true);
        expect(playbackStates).toEqual([true, false]);
        expect(settled).toBe(false);
        expect(mocks.startProcess).not.toHaveBeenCalled();

        resolveInterlude();
        await expect(runPromise).rejects.toThrow('Cancelled mid-walk');
        expect(resolvedInterlude).toBe(true);
        expect(mocks.startProcess).not.toHaveBeenCalled();
        expect(mocks.audioManagers[0]!.dispose).toHaveBeenCalledOnce();
    });

    it('prevents a superseded mount finishing an interlude from calling startProcess over the newer mount (S2 Case B)', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const callOrder: string[] = [];
        let finishOldWalk!: () => void;
        let oldSignal: AbortSignal | null = null;
        let finishNewRun!: (res: { reason: string }) => void;

        mocks.startProcess.mockImplementation(
            ({
                adsSceneTag,
                onComplete,
            }: {
                adsSceneTag: number | null;
                onComplete: (res: { reason: string }) => void;
            }) => {
                callOrder.push(`startProcess(tag=${adsSceneTag})`);
                finishNewRun = onComplete;
            },
        );

        const oldRun = runBrowserPresentation({
            game: testGame,
            mountTargets,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 1, walk: { id: 'old-walk' } }),
            runInterlude: ({ signal }) => {
                oldSignal = signal;
                return new Promise<void>((resolve) => {
                    finishOldWalk = resolve;
                });
            },
        });

        await vi.waitFor(() => expect(oldSignal).not.toBeNull());

        const newRunController = new AbortController();
        const newRun = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: newRunController.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 2 }),
        });

        await vi.waitFor(() => expect(callOrder).toEqual(['startProcess(tag=2)']));
        expect(oldSignal!.aborted).toBe(true);

        // Old walk resolves AFTER new run has started tag=2 -> old run must exit cleanly without
        // starting tag=1, stopping tag=2, or resetting B's pause/rate state
        mocks.stopProcess.mockClear();
        browserPlayback.setPaused(true);
        browserPlayback.setRate(2);
        finishOldWalk();
        await expect(oldRun).resolves.toBeUndefined();
        expect(callOrder).toEqual(['startProcess(tag=2)']);
        expect(mocks.stopProcess).not.toHaveBeenCalled();
        expect(browserPlayback.paused).toBe(true);
        expect(browserPlayback.rate).toBe(2);

        newRunController.abort(new DOMException('Done', 'AbortError'));
        expect(mocks.stopProcess).toHaveBeenCalledWith('aborted', expect.any(Object));
        finishNewRun({ reason: 'aborted' });
        await expect(newRun).rejects.toThrow('Done');
        expect(browserPlayback.paused).toBe(false);
        expect(browserPlayback.rate).toBe(1);
    });

    it('prevents a superseded mount unwinding from an active runtime from stopping the replacement or resetting playback', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const activeOwners = new Map<number, object>();
        const onCompletes = new Map<number, (res: { reason: string }) => void>();
        const started: number[] = [];

        mocks.startProcess.mockImplementation(
            ({
                adsSceneTag,
                owner,
                onComplete,
            }: {
                adsSceneTag: number;
                owner: object;
                onComplete: (res: { reason: string }) => void;
            }) => {
                started.push(adsSceneTag);
                activeOwners.set(adsSceneTag, owner);
                onCompletes.set(adsSceneTag, onComplete);
            },
        );
        mocks.stopProcess.mockImplementation((reason = 'stopped', owner?: object) => {
            if (owner && owner === activeOwners.get(1)) {
                return true;
            }
            if (owner && owner === activeOwners.get(2)) {
                onCompletes.get(2)?.({ reason });
                return true;
            }
            return false;
        });

        let unblockOldTeardown!: () => void;
        const oldRun = runBrowserPresentation({
            game: testGame,
            mountTargets,
            setupSettingsUI: () => ({
                open: vi.fn(),
                destroy: () => {},
            }),
            setupEnhancedUI: () => ({
                destroy: () => {},
            }),
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 1 }),
        });

        await vi.waitFor(() => expect(started).toEqual([1]));

        const newRunController = new AbortController();
        const newRun = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: newRunController.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 2 }),
        });

        await vi.waitFor(() => expect(started).toEqual([1, 2]));
        expect(activeOwners.get(1)).not.toBe(activeOwners.get(2));

        // Simulate A's delayed completion arriving AFTER B already started tag=2 and user paused/sped up B
        mocks.stopProcess.mockClear();
        browserPlayback.setPaused(true);
        browserPlayback.setRate(2);
        const holdOldResolve = new Promise<void>((resolve) => {
            unblockOldTeardown = resolve;
        });
        onCompletes.get(1)?.({ reason: 'aborted' });
        unblockOldTeardown();
        await holdOldResolve;
        await expect(oldRun).resolves.toBeUndefined();

        expect(mocks.stopProcess).not.toHaveBeenCalled();
        expect(browserPlayback.paused).toBe(true);
        expect(browserPlayback.rate).toBe(2);

        newRunController.abort(new DOMException('Done', 'AbortError'));
        expect(mocks.stopProcess).toHaveBeenCalledWith('aborted', activeOwners.get(2));
        await expect(newRun).rejects.toThrow('Done');
    });

    it('guards each teardown step independently so throwing destroy hooks never skip audio disposal or sibling cleanup (M3)', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const mountTargets = {
                mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
                canvas: document.getElementById('fg') as HTMLCanvasElement,
            };
            const debugDestroy = vi.fn();
            const sceneFlowDestroy = vi.fn();
            const controller = new AbortController();

            mocks.startProcess.mockImplementationOnce(() => {
                throw new Error('runtime boom');
            });

            await expect(
                runBrowserPresentation({
                    game: testGame,
                    mountTargets,
                    signal: controller.signal,
                    setupSettingsUI: () => ({
                        open: vi.fn(),
                        destroy: () => {
                            throw new Error('settings destroy boom');
                        },
                    }),
                    setupEnhancedUI: () => ({
                        destroy: () => {
                            throw new Error('enhancedUI destroy boom');
                        },
                    }),
                    setupDebugUI: () => ({
                        open: vi.fn(),
                        close: vi.fn(),
                        toggle: vi.fn(),
                        destroy: debugDestroy,
                    }),
                    setupSceneFlowUI: () => ({
                        open: vi.fn(),
                        destroy: sceneFlowDestroy,
                    }),
                    autoStart: () => true,
                }),
            ).rejects.toThrow('runtime boom');

            expect(mocks.audioManagers[0]!.stopAll).toHaveBeenCalled();
            expect(mocks.audioManagers[0]!.dispose).toHaveBeenCalledOnce();
            expect(debugDestroy).toHaveBeenCalledOnce();
            expect(sceneFlowDestroy).toHaveBeenCalledOnce();
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('enhanced UI destroy'), expect.any(Error));
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('settings destroy'), expect.any(Error));
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('resets browserPlayback paused and rate state when returning to title or exiting teardown', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        mocks.startProcess.mockImplementationOnce(
            ({ onComplete }: { onComplete: (res: { reason: string }) => void }) => {
                browserPlayback.setPaused(true);
                browserPlayback.setRate(2);
                onComplete({ reason: 'stopped' });
            },
        );
        await expect(
            runBrowserPresentation({
                game: testGame,
                mountTargets,
                setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                autoStart: () => true,
            }),
        ).rejects.toThrow(/requires mountTargets\.startPlayButton/i);

        expect(browserPlayback.paused).toBe(false);
        expect(browserPlayback.rate).toBe(1);
    });

    it('keeps real setupEnhancedUI playback rate, pause, fullView, and body classes intact when a superseded mount unwinds late', async () => {
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn(() => 1),
        );
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const sharedUiState = createJohnnyUIState();
        const sharedPreferences = createPreferencesStore({ storage: createMemoryStorage() });

        let releaseMountAInterlude!: () => void;
        let mountBStarted!: () => void;
        const waitForMountB = new Promise<void>((resolve) => {
            mountBStarted = resolve;
        });

        let enhancedCount = 0;
        const realEnhancedFactory = (options: {
            settings: { open: () => void; refreshLayout?: () => void };
            sequenceTools?: unknown;
            sceneFlow?: { open: () => void } | null;
            resolveEntry: (name: string) => unknown;
            isCurrentMount?: () => boolean;
        }) => {
            enhancedCount += 1;
            const handle = setupEnhancedUI({
                ...options,
                sequenceTools: options.sequenceTools as never,
                preferences: sharedPreferences,
                uiState: sharedUiState,
            });
            if (enhancedCount === 2) {
                mountBStarted();
            }
            return handle;
        };

        let mountBComplete: ((res: { reason: string }) => void) | null = null;
        let mountBOwner: object | undefined;
        mocks.startProcess.mockImplementationOnce(
            ({ owner, onComplete }: { owner: object; onComplete: (res: { reason: string }) => void }) => {
                mountBOwner = owner;
                mountBComplete = onComplete;
            },
        );
        mocks.stopProcess.mockImplementation((reason = 'stopped', owner?: object) => {
            if (owner && owner === mountBOwner) {
                mountBComplete?.({ reason });
                return true;
            }
            return false;
        });

        const mountA = runBrowserPresentation({
            game: testGame,
            mountTargets,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            setupEnhancedUI: realEnhancedFactory,
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 1, walk: { spot: 1 } }),
            runInterlude: () =>
                new Promise<void>((resolve) => {
                    releaseMountAInterlude = resolve;
                }),
        });

        await vi.waitFor(() => expect(releaseMountAInterlude).toBeTypeOf('function'));

        const mountBController = new AbortController();
        const mountB = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: mountBController.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            setupEnhancedUI: realEnhancedFactory,
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 2 }),
        });

        await waitForMountB;
        expect(document.body.classList.contains('jc-deck-visible')).toBe(true);
        browserPlayback.setRate(4);
        browserPlayback.setPaused(true);
        sharedUiState.setFullView(true);
        document.body.classList.add('jc-shelf-receded');

        // Unwind superseded Mount A (runs real enhancedUI.destroy() -> tvCabinet.destroy() & playbackShelf.destroy())
        releaseMountAInterlude();
        await expect(mountA).resolves.toBeUndefined();

        expect(browserPlayback.rate).toBe(4);
        expect(browserPlayback.paused).toBe(true);
        expect(sharedUiState.getState().fullView).toBe(true);
        expect(document.body.classList.contains('jc-full-view')).toBe(true);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(true);

        // Active Mount B still responds to fullView transitions and owns final body-class teardown
        sharedUiState.setFullView(false);
        expect(document.body.classList.contains('jc-deck-visible')).toBe(true);

        // Now Mount B owns teardown cleanly
        mountBController.abort(new DOMException('Done', 'AbortError'));
        await expect(mountB).rejects.toThrow('Done');
        expect(browserPlayback.rate).toBe(1);
        expect(browserPlayback.paused).toBe(false);
        expect(sharedUiState.getState().fullView).toBe(false);
        expect(document.body.classList.contains('jc-deck-visible')).toBe(false);
        expect(document.body.classList.contains('jc-full-view')).toBe(false);
        expect(document.body.classList.contains('jc-shelf-receded')).toBe(false);
    });

    it('emits notifyPlayback(false) when superseded in the microtask window right after waitForStart resolves', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const events: string[] = [];
        let triggerMountAStart!: () => void;
        let mountBComplete: ((res: { reason: string }) => void) | null = null;
        let mountBOwner: object | undefined;

        const mountA = runBrowserPresentation({
            game: testGame,
            mountTargets,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            onStartReady: (start) => {
                triggerMountAStart = start;
            },
            onPlaybackChange: (playing) => events.push(`A:${playing}`),
            autoStart: () => false,
        });

        await vi.waitFor(() => expect(triggerMountAStart).toBeTypeOf('function'));

        // Start Mount A (synchronously publishes A:true and resolves waitForStart),
        // then supersede immediately on the next synchronous line before A's await resumes.
        triggerMountAStart();
        const mountBController = new AbortController();
        mocks.startProcess.mockImplementationOnce(
            ({ owner, onComplete }: { owner: object; onComplete: (res: { reason: string }) => void }) => {
                mountBOwner = owner;
                mountBComplete = onComplete;
            },
        );
        mocks.stopProcess.mockImplementation((reason = 'stopped', owner?: object) => {
            if (owner && owner === mountBOwner) {
                mountBComplete?.({ reason });
                return true;
            }
            return false;
        });
        const mountB = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: mountBController.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            onPlaybackChange: (playing) => events.push(`B:${playing}`),
            autoStart: () => true,
        });

        await expect(mountA).resolves.toBeUndefined();
        await vi.waitFor(() => expect(events).toContain('B:true'));
        expect(events).toEqual(['A:true', 'A:false', 'B:true']);

        mountBController.abort(new DOMException('Done', 'AbortError'));
        await expect(mountB).rejects.toThrow('Done');
        expect(events).toEqual(['A:true', 'A:false', 'B:true', 'B:false']);
    });

    it('resets inherited paused/rate playback state at mount handoff while preserving subsequent replacement changes', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const sharedUiState = createJohnnyUIState();
        const sharedPreferences = createPreferencesStore({ storage: createMemoryStorage() });

        let releaseMountAInterlude!: () => void;
        let mountBObservedPlayback: { paused: boolean; rate: number } | null = null;
        let resolveMountBReady!: () => void;
        const mountBReady = new Promise<void>((resolve) => {
            resolveMountBReady = resolve;
        });

        let enhancedCall = 0;
        const observedEnhancedFactory = (options: {
            settings: { open: () => void; refreshLayout?: () => void };
            sequenceTools?: unknown;
            sceneFlow?: { open: () => void } | null;
            resolveEntry: (name: string) => unknown;
            isCurrentMount?: () => boolean;
        }) => {
            enhancedCall += 1;
            const handle = setupEnhancedUI({
                ...options,
                sequenceTools: options.sequenceTools as never,
                preferences: sharedPreferences,
                uiState: sharedUiState,
            });
            if (enhancedCall === 2) {
                mountBObservedPlayback = { paused: browserPlayback.paused, rate: browserPlayback.rate };
                resolveMountBReady();
            }
            return handle;
        };

        let mountBComplete: ((res: { reason: string }) => void) | null = null;
        let mountBOwner: object | undefined;
        mocks.startProcess.mockImplementationOnce(
            ({ owner, onComplete }: { owner: object; onComplete: (res: { reason: string }) => void }) => {
                mountBOwner = owner;
                mountBComplete = onComplete;
            },
        );
        mocks.stopProcess.mockImplementation((reason = 'stopped', owner?: object) => {
            if (owner && owner === mountBOwner) {
                mountBComplete?.({ reason });
                return true;
            }
            return false;
        });

        const mountA = runBrowserPresentation({
            game: testGame,
            mountTargets,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            setupEnhancedUI: observedEnhancedFactory,
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 1, walk: { id: 'hold-a' } }),
            runInterlude: () =>
                new Promise<void>((resolve) => {
                    releaseMountAInterlude = resolve;
                }),
        });

        await vi.waitFor(() => expect(releaseMountAInterlude).toBeTypeOf('function'));
        browserPlayback.setPaused(true);
        browserPlayback.setRate(4);

        const mountBController = new AbortController();
        const mountB = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: mountBController.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            setupEnhancedUI: observedEnhancedFactory,
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 2 }),
        });

        await mountBReady;
        expect(mountBObservedPlayback).toEqual({ paused: false, rate: 1 });

        // Mutate Mount B's playback before Mount A finishes unwinding -> late teardown must not clobber B
        browserPlayback.setPaused(true);
        browserPlayback.setRate(2);
        releaseMountAInterlude();
        await expect(mountA).resolves.toBeUndefined();

        expect(browserPlayback.paused).toBe(true);
        expect(browserPlayback.rate).toBe(2);

        mountBController.abort(new DOMException('Done', 'AbortError'));
        await expect(mountB).rejects.toThrow('Done');
        expect(browserPlayback.paused).toBe(false);
        expect(browserPlayback.rate).toBe(1);
    });

    it('leaves the live mount intact when acquireMountSession or runBrowserPresentation is invoked with an already-aborted signal', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };

        // Direct acquireMountSession probe
        const liveSession = acquireMountSession();
        const abortedSession = acquireMountSession(AbortSignal.abort(new DOMException('Pre-aborted', 'AbortError')));
        expect(liveSession.isOwner()).toBe(true);
        expect(liveSession.signal.aborted).toBe(false);
        expect(abortedSession.isCurrent()).toBe(false);
        expect(abortedSession.isOwner()).toBe(false);
        expect(abortedSession.signal.aborted).toBe(true);
        abortedSession.release();
        expect(liveSession.isOwner()).toBe(true);
        liveSession.release();

        // Full runBrowserPresentation probe
        let activeOwner: object | undefined;
        let finishActive: ((res: { reason: string }) => void) | null = null;
        mocks.startProcess.mockImplementationOnce(
            ({ owner, onComplete }: { owner: object; onComplete: (res: { reason: string }) => void }) => {
                activeOwner = owner;
                finishActive = onComplete;
            },
        );
        mocks.stopProcess.mockImplementation((reason = 'stopped', owner?: object) => {
            if (owner && owner === activeOwner) {
                finishActive?.({ reason });
                return true;
            }
            return false;
        });

        const liveController = new AbortController();
        const liveRun = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: liveController.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            autoStart: () => true,
        });

        await vi.waitFor(() => expect(finishActive).toBeTypeOf('function'));
        browserPlayback.setPaused(true);
        browserPlayback.setRate(4);

        const cancelledRun = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: AbortSignal.abort(new DOMException('Cancelled before mount', 'AbortError')),
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            autoStart: () => true,
        });

        await expect(cancelledRun).rejects.toThrow('Cancelled before mount');
        expect(liveController.signal.aborted).toBe(false);
        expect(mocks.stopProcess).not.toHaveBeenCalled();
        expect(browserPlayback.paused).toBe(true);
        expect(browserPlayback.rate).toBe(4);

        liveController.abort(new DOMException('Live done', 'AbortError'));
        await expect(liveRun).rejects.toThrow('Live done');
    });

    it('supersedes the active tab mount even when the replacement uses a newly created canvas element', async () => {
        const bg2 = document.createElement('canvas');
        bg2.id = 'bg2';
        bg2.width = 640;
        bg2.height = 480;
        const fg2 = document.createElement('canvas');
        fg2.id = 'fg2';
        fg2.width = 640;
        fg2.height = 480;
        for (const canvas of [bg2, fg2]) {
            vi.spyOn(canvas, 'getContext').mockReturnValue({
                clearRect: vi.fn(),
                drawImage: vi.fn(),
            } as unknown as CanvasRenderingContext2D);
        }
        document.body.append(bg2, fg2);

        const mountTargetsA = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const mountTargetsB = {
            mainCanvas: document.getElementById('bg2') as HTMLCanvasElement,
            canvas: document.getElementById('fg2') as HTMLCanvasElement,
        };

        const startedTags: number[] = [];
        let oldSignal: AbortSignal | null = null;
        let finishOldWalk!: () => void;
        let finishNewRun!: (res: { reason: string }) => void;

        mocks.startProcess.mockImplementation(
            ({ adsSceneTag, onComplete }: { adsSceneTag: number; onComplete: (res: { reason: string }) => void }) => {
                startedTags.push(adsSceneTag);
                if (adsSceneTag === 2) {
                    finishNewRun = onComplete;
                }
            },
        );
        mocks.stopProcess.mockImplementation(() => true);

        const mountA = runBrowserPresentation({
            game: testGame,
            mountTargets: mountTargetsA,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 1, walk: { id: 'old-walk' } }),
            runInterlude: ({ signal }) => {
                oldSignal = signal;
                return new Promise<void>((resolve) => {
                    finishOldWalk = resolve;
                });
            },
        });

        await vi.waitFor(() => expect(oldSignal).not.toBeNull());
        browserPlayback.setPaused(true);
        browserPlayback.setRate(4);

        const mountBController = new AbortController();
        const mountB = runBrowserPresentation({
            game: testGame,
            mountTargets: mountTargetsB,
            signal: mountBController.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 2 }),
        });

        await vi.waitFor(() => expect(startedTags).toEqual([2]));
        expect(oldSignal!.aborted).toBe(true);
        expect(browserPlayback.paused).toBe(false);
        expect(browserPlayback.rate).toBe(1);

        browserPlayback.setPaused(true);
        browserPlayback.setRate(2);
        mocks.stopProcess.mockClear();
        finishOldWalk();
        await expect(mountA).resolves.toBeUndefined();
        expect(startedTags).toEqual([2]);
        expect(mocks.stopProcess).not.toHaveBeenCalled();
        expect(browserPlayback.paused).toBe(true);
        expect(browserPlayback.rate).toBe(2);

        mountBController.abort(new DOMException('Done', 'AbortError'));
        finishNewRun({ reason: 'aborted' });
        await expect(mountB).rejects.toThrow('Done');
        expect(browserPlayback.paused).toBe(false);
        expect(browserPlayback.rate).toBe(1);
    });

    it('propagates synchronous externalSignal cancellation triggered while aborting the prior mount session', () => {
        const sessionA = acquireMountSession();
        const controllerB = new AbortController();
        sessionA.signal.addEventListener(
            'abort',
            () => {
                controllerB.abort(new DOMException('Cancelled during handoff', 'AbortError'));
            },
            { once: true },
        );

        const sessionB = acquireMountSession(controllerB.signal);
        try {
            expect(sessionA.signal.aborted).toBe(true);
            expect(sessionB.signal.aborted).toBe(true);
            expect(sessionB.isOwner()).toBe(false);
        } finally {
            sessionA.release();
            sessionB.release();
        }
    });

    const createDataErrorTargets = () => {
        const dataErrorOverlay = document.createElement('div');
        dataErrorOverlay.id = 'data-error';
        const dataErrorCard = document.createElement('div');
        dataErrorCard.id = 'data-error-card';
        const dataErrorDetail = document.createElement('p');
        const uploadInstruction = document.createElement('div');
        const dataErrorInstruction = document.createElement('p');
        dataErrorInstruction.textContent = 'Drop game data here.';
        const filePicker = document.createElement('input');
        filePicker.type = 'file';
        dataErrorInstruction.append(filePicker);
        uploadInstruction.append(dataErrorInstruction);
        dataErrorCard.append(dataErrorDetail, uploadInstruction);
        dataErrorOverlay.append(dataErrorCard);
        document.body.append(dataErrorOverlay);
        return {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
            dataErrorOverlay,
            dataErrorCard,
            dataErrorDetail,
            uploadInstruction,
            dataErrorInstruction,
            filePicker,
        };
    };

    const dispatchUnsupportedDrop = (): { dragover: Event; drop: Event } => {
        const dragover = new Event('dragover', { cancelable: true });
        window.dispatchEvent(dragover);
        const drop = new Event('drop', { cancelable: true });
        Object.defineProperty(drop, 'dataTransfer', {
            value: {
                files: [new File(['hello'], 'notes.txt', { type: 'text/plain' })],
                getData: () => '',
            },
        });
        window.dispatchEvent(drop);
        return { dragover, drop };
    };

    it.each(['mount', 'host'] as const)(
        'keeps direct-load data-error listeners for the %s overlay lifetime',
        async (overlayLifetime) => {
            vi.mocked(loadFiles).mockResolvedValueOnce([]);
            vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));

            const targets = createDataErrorTargets();
            const hostController = new AbortController();
            const session = acquireMountSession(hostController.signal);
            try {
                const loaded = await loadBrowserPresentationResources({
                    game: testGame,
                    mountTargets: targets,
                    resetStorage: false,
                    baseUrl: '/',
                    mountSession: session,
                    signal: hostController.signal,
                    overlayLifetime,
                });
                expect(loaded).toBeNull();
                expect(targets.dataErrorOverlay.classList.contains('visible')).toBe(true);
                const activeDragover = new Event('dragover', { cancelable: true });
                window.dispatchEvent(activeDragover);
                expect(activeDragover.defaultPrevented).toBe(true);

                session.controller.abort(new DOMException('Mount ended', 'AbortError'));
                expect(hostController.signal.aborted).toBe(false);
                const afterMountAbort = new Event('dragover', { cancelable: true });
                window.dispatchEvent(afterMountAbort);
                expect(afterMountAbort.defaultPrevented).toBe(overlayLifetime === 'host');
                expect(targets.dataErrorCard.classList.contains('dragover')).toBe(overlayLifetime === 'host');

                hostController.abort(new DOMException('Host unmounted', 'AbortError'));
                const { dragover, drop } = dispatchUnsupportedDrop();
                expect(dragover.defaultPrevented).toBe(false);
                expect(drop.defaultPrevented).toBe(false);
                expect(targets.dataErrorCard.classList.contains('dragover')).toBe(false);
                expect(targets.dataErrorInstruction.textContent).toBe('Drop game data here.');
            } finally {
                session.release();
            }
        },
    );

    it('keeps data-error drop listeners alive while active and removes them when the host aborts', async () => {
        vi.mocked(loadFiles).mockResolvedValueOnce([]);
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));

        const targets = createDataErrorTargets();
        const hostController = new AbortController();
        await runBrowserPresentation({
            game: testGame,
            mountTargets: targets,
            signal: hostController.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
        });

        expect(targets.dataErrorOverlay.classList.contains('visible')).toBe(true);
        const activeDragover = new Event('dragover', { cancelable: true });
        window.dispatchEvent(activeDragover);
        expect(activeDragover.defaultPrevented).toBe(true);
        expect(targets.dataErrorCard.classList.contains('dragover')).toBe(true);

        hostController.abort(new DOMException('Host unmounted', 'AbortError'));
        targets.dataErrorCard.classList.remove('dragover');

        const { dragover, drop } = dispatchUnsupportedDrop();
        await Promise.resolve();
        expect(dragover.defaultPrevented).toBe(false);
        expect(drop.defaultPrevented).toBe(false);
        expect(targets.dataErrorCard.classList.contains('dragover')).toBe(false);
        expect(targets.dataErrorInstruction.textContent).toBe('Drop game data here.');
    });

    it('clears lingering data-error window listeners when a replacement mount starts', async () => {
        vi.mocked(loadFiles).mockResolvedValueOnce([]);
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));

        const targets = createDataErrorTargets();
        await runBrowserPresentation({
            game: testGame,
            mountTargets: targets,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
        });
        expect(targets.dataErrorOverlay.classList.contains('visible')).toBe(true);

        await expect(
            runBrowserPresentation({
                game: testGame,
                mountTargets: targets,
                setupSettingsUI: () => {
                    throw new Error('replacement mounted');
                },
            }),
        ).rejects.toThrow('replacement mounted');

        const { dragover, drop } = dispatchUnsupportedDrop();
        await Promise.resolve();
        expect(dragover.defaultPrevented).toBe(false);
        expect(drop.defaultPrevented).toBe(false);
        expect(targets.dataErrorCard.classList.contains('dragover')).toBe(false);
        expect(targets.dataErrorInstruction.textContent).toBe('Drop game data here.');
    });

    it('tears down a superseded HUD at handoff so one Space keydown toggles pause once while the old interlude is still pending', async () => {
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn(() => 1),
        );
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const sharedUiState = createJohnnyUIState();
        const sharedPreferences = createPreferencesStore({ storage: createMemoryStorage() });

        let releaseMountAInterlude!: () => void;
        let mountBStarted!: () => void;
        const waitForMountB = new Promise<void>((resolve) => {
            mountBStarted = resolve;
        });

        let enhancedCount = 0;
        const realEnhancedFactory = (options: {
            settings: { open: () => void; refreshLayout?: () => void };
            sequenceTools?: unknown;
            sceneFlow?: { open: () => void } | null;
            resolveEntry: (name: string) => unknown;
            isCurrentMount?: () => boolean;
        }) => {
            enhancedCount += 1;
            const handle = setupEnhancedUI({
                ...options,
                sequenceTools: options.sequenceTools as never,
                preferences: sharedPreferences,
                uiState: sharedUiState,
            });
            if (enhancedCount === 2) {
                mountBStarted();
            }
            return handle;
        };

        let mountBComplete: ((res: { reason: string }) => void) | null = null;
        let mountBOwner: object | undefined;
        mocks.startProcess.mockImplementationOnce(
            ({ owner, onComplete }: { owner: object; onComplete: (res: { reason: string }) => void }) => {
                mountBOwner = owner;
                mountBComplete = onComplete;
            },
        );
        mocks.stopProcess.mockImplementation((reason = 'stopped', owner?: object) => {
            if (owner && owner === mountBOwner) {
                mountBComplete?.({ reason });
                return true;
            }
            return false;
        });

        const mountA = runBrowserPresentation({
            game: testGame,
            mountTargets,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            setupEnhancedUI: realEnhancedFactory,
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 1, walk: { spot: 1 } }),
            runInterlude: () =>
                new Promise<void>((resolve) => {
                    releaseMountAInterlude = resolve;
                }),
        });

        await vi.waitFor(() => expect(releaseMountAInterlude).toBeTypeOf('function'));
        expect(document.querySelectorAll('#enhanced-hud')).toHaveLength(1);

        const mountBController = new AbortController();
        const mountB = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: mountBController.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            setupEnhancedUI: realEnhancedFactory,
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 2 }),
        });

        await waitForMountB;
        expect(document.querySelectorAll('#enhanced-hud')).toHaveLength(1);
        expect(browserPlayback.paused).toBe(false);

        const dispatchSpace = () => {
            const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
            window.dispatchEvent(event);
            return event;
        };

        const firstSpace = dispatchSpace();
        expect(firstSpace.defaultPrevented).toBe(true);
        expect(browserPlayback.paused).toBe(true);

        const secondSpace = dispatchSpace();
        expect(secondSpace.defaultPrevented).toBe(true);
        expect(browserPlayback.paused).toBe(false);

        releaseMountAInterlude();
        await expect(mountA).resolves.toBeUndefined();
        expect(document.querySelectorAll('#enhanced-hud')).toHaveLength(1);

        mountBController.abort(new DOMException('Done', 'AbortError'));
        await expect(mountB).rejects.toThrow('Done');
    });

    it('does not show data-error overlay or install window drop listeners when synchronous onOverlayChange callback supersedes the mount', async () => {
        vi.mocked(loadFiles).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
        let fetchCount = 0;
        const mountBFetchResolvers: Array<(res: Response) => void> = [];
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
            fetchCount += 1;
            if (fetchCount <= 3) {
                return Promise.resolve(new Response(null, { status: 404 }));
            }
            return new Promise<Response>((resolve) => {
                mountBFetchResolvers.push(resolve);
            });
        });

        try {
            const targetsA = createDataErrorTargets();
            const targetsB = createDataErrorTargets();
            const mountBController = new AbortController();
            let mountB: Promise<void> | null = null;

            await runBrowserPresentation({
                game: testGame,
                mountTargets: targetsA,
                setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                onOverlayChange: (overlay) => {
                    if (overlay === 'data-error' && !mountB) {
                        mountB = runBrowserPresentation({
                            game: testGame,
                            mountTargets: targetsB,
                            signal: mountBController.signal,
                            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                        });
                    }
                },
            });

            await vi.waitFor(() => expect(mountBFetchResolvers).toHaveLength(3));
            expect(mountB).not.toBeNull();
            expect(targetsA.dataErrorOverlay.classList.contains('visible')).toBe(false);

            const { dragover, drop } = dispatchUnsupportedDrop();
            await Promise.resolve();
            expect(dragover.defaultPrevented).toBe(false);
            expect(drop.defaultPrevented).toBe(false);
            expect(targetsA.dataErrorCard.classList.contains('dragover')).toBe(false);
            expect(targetsA.dataErrorInstruction.textContent).toBe('Drop game data here.');

            mountBController.abort(new DOMException('Cancelled', 'AbortError'));
            for (const resolve of mountBFetchResolvers) {
                resolve(new Response(null, { status: 404 }));
            }
            await expect(mountB!).resolves.toBeUndefined();
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it('guards return-to-title enhancedUI teardown with runCleanup so throwing destroy still resets playback and returns to title', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const mountTargets = {
                mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
                canvas: document.getElementById('fg') as HTMLCanvasElement,
            };
            const overlays: string[] = [];
            const controller = new AbortController();
            let startCalls = 0;

            mocks.startProcess.mockImplementationOnce(
                ({ onComplete }: { onComplete: (res: { reason: string }) => void }) => {
                    browserPlayback.setPaused(true);
                    browserPlayback.setRate(4);
                    onComplete({ reason: 'stopped' });
                },
            );

            await expect(
                runBrowserPresentation({
                    game: testGame,
                    mountTargets,
                    signal: controller.signal,
                    setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                    setupEnhancedUI: () => ({
                        destroy: () => {
                            throw new Error('return-to-title enhanced boom');
                        },
                    }),
                    onOverlayChange: (overlay) => overlays.push(overlay),
                    onStartReady: (start) => {
                        startCalls += 1;
                        if (startCalls === 1) {
                            start();
                        } else {
                            controller.abort(new DOMException('Returned to title', 'AbortError'));
                        }
                    },
                    autoStart: () => false,
                }),
            ).rejects.toThrow('Returned to title');

            expect(startCalls).toBe(2);
            expect(overlays).toEqual(['title', 'none', 'title']);
            expect(browserPlayback.paused).toBe(false);
            expect(browserPlayback.rate).toBe(1);
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('enhanced UI destroy'), expect.any(Error));
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('retires a completed runtime when its mount is superseded while pending in an interlude', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        const controller1 = new AbortController();
        const controller2 = new AbortController();
        let owner1: object | undefined;

        mocks.startProcess.mockImplementationOnce(
            ({ owner, onComplete }: { owner?: object; onComplete: (res: { reason: string }) => void }) => {
                owner1 = owner;
                onComplete({ reason: 'completed' });
            },
        );

        let unblockTransition!: () => void;
        let resolveTransitionEntered!: () => void;
        const transitionEntered = new Promise<void>((resolve) => {
            resolveTransitionEntered = resolve;
        });

        const mount1 = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: controller1.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            autoStart: () => true,
            selectScene: () => ({ script: 'SCENE.ADS', tagId: 1, sequenceEnd: true }),
            runSequenceTransition: () =>
                new Promise<void>((res) => {
                    unblockTransition = res;
                    resolveTransitionEntered();
                }),
        });

        await transitionEntered;
        expect(owner1).toBeDefined();

        mocks.stopProcess.mockClear();
        let startCalls = 0;
        const mount2 = runBrowserPresentation({
            game: testGame,
            mountTargets,
            signal: controller2.signal,
            setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
            onStartReady: () => {
                startCalls += 1;
            },
            autoStart: () => false,
        });

        // Superseding Mount 1 synchronously stops/retires the retained completed runtime of owner1.
        expect(mocks.stopProcess).toHaveBeenCalledWith('aborted', owner1);
        await vi.waitFor(() => expect(startCalls).toBe(1));

        unblockTransition();
        await expect(mount1).resolves.toBeUndefined();

        controller2.abort(new DOMException('Done', 'AbortError'));
        await expect(mount2).rejects.toThrow('Done');
    });

    it('retires a retained completed runtime when the follow-up startProcess throws', async () => {
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };
        let owner1: object | undefined;
        let sceneIndex = 0;

        mocks.startProcess
            .mockImplementationOnce(
                ({ owner, onComplete }: { owner?: object; onComplete: (res: { reason: string }) => void }) => {
                    owner1 = owner;
                    onComplete({ reason: 'completed' });
                },
            )
            .mockImplementationOnce(() => {
                throw new Error('missing ADS scene');
            });

        await expect(
            runBrowserPresentation({
                game: testGame,
                mountTargets,
                setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                autoStart: () => true,
                selectScene: () => {
                    sceneIndex += 1;
                    return { script: 'SCENE.ADS', tagId: sceneIndex === 1 ? 1 : 7 };
                },
            }),
        ).rejects.toThrow('missing ADS scene');

        expect(owner1).toBeDefined();
        expect(mocks.stopProcess).toHaveBeenCalledWith('error', owner1);
    });

    it('refetches the whole set when the saved game data is incomplete', async () => {
        vi.mocked(loadFiles).mockResolvedValueOnce([new ArrayBuffer(16), undefined, new ArrayBuffer(16)]);
        const fetchMock = vi.fn(async (_url: string) => new Response(new ArrayBuffer(16)));
        vi.stubGlobal('fetch', fetchMock);
        try {
            await loadBrowserPresentationResources({
                game: testGame as never,
                mountTargets: {
                    mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
                    canvas: document.getElementById('fg') as HTMLCanvasElement,
                },
                resetStorage: false,
                baseUrl: '/',
            });
        } finally {
            vi.unstubAllGlobals();
        }
        expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
            '/data/AUDIO.SND',
            '/data/GAME.PAK',
            '/data/WORLD.MAP',
        ]);
    });
});
