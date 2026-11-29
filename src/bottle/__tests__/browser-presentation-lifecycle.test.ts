// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserPlayback } from '../../dgds/hosts/browser-playback.ts';
import { defineGamePackage } from '../game-package.ts';
import type * as IdbModule from '../idb.ts';

const mocks = vi.hoisted(() => ({
    audioManagers: [] as Array<{
        context: { state: string; resume: ReturnType<typeof vi.fn> };
        setEnabled: ReturnType<typeof vi.fn>;
        setPaused: ReturnType<typeof vi.fn>;
        stopAll: ReturnType<typeof vi.fn>;
    }>,
    createAudioManager: vi.fn(),
    loadResources: vi.fn(),
    startProcess: vi.fn(),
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
    stopProcess: vi.fn(() => true),
    __DEBUG__: {
        getState: vi.fn(() => null),
        jumpToScene: vi.fn(),
        setNightMode: vi.fn(),
        refreshBackground: vi.fn(),
        saveTrace: vi.fn(),
    },
}));

import { runBrowserPresentation } from '../browser-presentation.ts';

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
        browserPlayback.reset();
        mocks.audioManagers.length = 0;
        mocks.createAudioManager.mockImplementation(() => {
            const am = {
                context: { state: 'suspended', resume: vi.fn(async () => {}) },
                setEnabled: vi.fn(),
                setPaused: vi.fn(),
                stopAll: vi.fn(),
            };
            mocks.audioManagers.push(am);
            return am;
        });
        const introResource = {
            images: [{ width: 2, height: 2, pixels: new Uint8Array([0, 1, 2, 3]) }],
        };
        mocks.loadResources.mockReturnValue({
            getResource: () => ({
                entries: [],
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
        browserPlayback.reset();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it('unsubscribes browserPlayback and aborts window gesture listeners on sequential teardown', async () => {
        const subscribeSpy = vi.spyOn(browserPlayback, 'subscribe');
        const mountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
        };

        // Run #1 exits via runtime termination while autoStart leaves suspended AudioContext unresumed
        await expect(
            runBrowserPresentation({
                game: testGame,
                mountTargets,
                setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                autoStart: () => true,
            }),
        ).rejects.toThrow('session terminated');

        // Run #2 runs sequentially and tears down
        await expect(
            runBrowserPresentation({
                game: testGame,
                mountTargets,
                setupSettingsUI: () => ({ open: vi.fn(), destroy: vi.fn() }),
                autoStart: () => true,
            }),
        ).rejects.toThrow('session terminated');

        expect(subscribeSpy).toHaveBeenCalledTimes(2);
        expect(mocks.audioManagers).toHaveLength(2);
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
});
