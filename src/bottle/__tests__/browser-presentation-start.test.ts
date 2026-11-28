// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runBrowserPresentation, waitForStart } from '../browser-presentation.ts';
import { defineGamePackage, type BottleMountTargets, type BottleOverlayKind } from '../game-package.ts';

interface MockAudioManager {
    context: {
        state: string;
        allowed: boolean;
        resume: ReturnType<typeof vi.fn>;
    };
    setEnabled: ReturnType<typeof vi.fn>;
    stopAll: ReturnType<typeof vi.fn>;
}

const page = (): { overlay: HTMLElement; playButton: HTMLElement; mountTargets: BottleMountTargets } => {
    document.body.innerHTML = `
        <canvas id="bg"></canvas>
        <canvas id="fg"></canvas>
        <div id="custom-title">
            <button id="custom-play"></button><button id="custom-picture"></button>
            <button id="custom-help-btn"></button><div id="custom-help"></div>
            <button id="custom-settings-btn"></button>
        </div>`;
    const overlay = document.getElementById('custom-title')!;
    const playButton = document.getElementById('custom-play')!;
    return {
        overlay,
        playButton,
        mountTargets: {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
            startOverlay: overlay,
            startPlayButton: playButton,
            startPictureButton: document.getElementById('custom-picture'),
            startHelpButton: document.getElementById('custom-help-btn'),
            startHelp: document.getElementById('custom-help'),
            startSettingsButton: document.getElementById('custom-settings-btn'),
        },
    };
};

/** `allowed: false` is a browser refusing to start audio: resume() settles nothing. */
const manager = (state: string, { allowed = true } = {}): MockAudioManager => {
    const context = {
        state,
        allowed,
        resume: vi.fn(async () => {
            if (context.allowed) context.state = 'running';
        }),
    };
    return { context, setEnabled: vi.fn(), stopAll: vi.fn() };
};

const options = (
    audioManager: MockAudioManager,
    mountTargets: BottleMountTargets,
    extra: Record<string, unknown> = {},
) =>
    ({
        mountTargets,
        settings: { open: vi.fn(), refreshLayout: vi.fn() },
        existingAudioManager: audioManager,
        game: { audio: {} },
        isSoundEnabled: () => true,
        archiveBuffer: new ArrayBuffer(0),
        ...extra,
    }) as unknown as Parameters<typeof waitForStart>[0];

describe('starting playback', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('waits on the title screen for Play and notifies overlay/playback hooks', async () => {
        const { overlay, playButton, mountTargets } = page();
        const overlays: BottleOverlayKind[] = [];
        const playingStates: boolean[] = [];
        const audioManager = manager('running');
        let started = false;
        const start = waitForStart(
            options(audioManager, mountTargets, {
                onOverlayChange: (kind: BottleOverlayKind) => overlays.push(kind),
                onPlaybackChange: (playing: boolean) => playingStates.push(playing),
            }),
        ).then((result) => {
            started = true;
            return result;
        });
        await Promise.resolve();
        expect(overlay.classList.contains('visible')).toBe(true);
        expect(overlays).toEqual(['title']);
        expect(started).toBe(false);

        playButton.click();
        expect((await start).audioManager).toBe(audioManager);
        expect(overlay.classList.contains('visible')).toBe(false);
        expect(overlays).toEqual(['title', 'none']);
        expect(playingStates).toEqual([true]);
    });

    it('auto-start skips the title screen and honours the injected sound preference', async () => {
        const { overlay, mountTargets } = page();
        const overlays: BottleOverlayKind[] = [];
        const playingStates: boolean[] = [];
        const audioManager = manager('running');
        const start = await waitForStart(
            options(audioManager, mountTargets, {
                autoStart: true,
                isSoundEnabled: () => false,
                onOverlayChange: (kind: BottleOverlayKind) => overlays.push(kind),
                onPlaybackChange: (playing: boolean) => playingStates.push(playing),
            }),
        );
        expect(start.audioManager).toBe(audioManager);
        expect(overlay.classList.contains('visible')).toBe(false);
        expect(audioManager.setEnabled).toHaveBeenCalledWith(false);
        expect(overlays).toEqual(['none']);
        expect(playingStates).toEqual([true]);
    });

    it('auto-start brings sound in at the first click or key press, without a late stale sample', async () => {
        const { mountTargets } = page();
        const audioManager = manager('suspended');
        await waitForStart(options(audioManager, mountTargets, { autoStart: true }));
        expect(audioManager.context.resume).not.toHaveBeenCalled();

        window.dispatchEvent(new Event('keydown'));
        expect(audioManager.stopAll).toHaveBeenCalledTimes(1);
        expect(audioManager.context.resume).toHaveBeenCalledTimes(1);
        // Once is enough: later input leaves playing sound alone.
        window.dispatchEvent(new Event('pointerdown'));
        window.dispatchEvent(new Event('keydown'));
        expect(audioManager.stopAll).toHaveBeenCalledTimes(1);
        expect(audioManager.context.resume).toHaveBeenCalledTimes(1);
    });

    it('auto-start keeps trying when the first key press cannot start audio, as Esc cannot', async () => {
        const { mountTargets } = page();
        const audioManager = manager('suspended', { allowed: false });
        await waitForStart(options(audioManager, mountTargets, { autoStart: true }));

        // Esc leaves saver mode but is not an interaction the browser accepts for audio.
        window.dispatchEvent(new Event('keydown'));
        await Promise.resolve();
        expect(audioManager.context.resume).toHaveBeenCalledTimes(1);
        expect(audioManager.context.state).toBe('suspended');

        audioManager.context.allowed = true;
        window.dispatchEvent(new Event('pointerdown'));
        await Promise.resolve();
        expect(audioManager.context.resume).toHaveBeenCalledTimes(2);
        expect(audioManager.context.state).toBe('running');

        window.dispatchEvent(new Event('pointerdown'));
        expect(audioManager.context.resume).toHaveBeenCalledTimes(2);
        expect(audioManager.stopAll).toHaveBeenCalledTimes(2);
    });

    it('auto-start leaves audio alone when the browser already allows it', async () => {
        const { mountTargets } = page();
        const audioManager = manager('running');
        await waitForStart(options(audioManager, mountTargets, { autoStart: true }));
        window.dispatchEvent(new Event('pointerdown'));
        expect(audioManager.stopAll).not.toHaveBeenCalled();
        expect(audioManager.context.resume).not.toHaveBeenCalled();
    });

    it('continues muted without throwing when AudioContext is missing during auto-start or play', async () => {
        const originalAudioContext = window.AudioContext;
        const originalWebkitAudioContext = window.webkitAudioContext;
        Object.defineProperty(window, 'AudioContext', { value: undefined, configurable: true, writable: true });
        Object.defineProperty(window, 'webkitAudioContext', { value: undefined, configurable: true, writable: true });
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        try {
            const { overlay, playButton, mountTargets } = page();
            const baseOpts = {
                mountTargets,
                settings: { open: vi.fn(), refreshLayout: vi.fn() },
                existingAudioManager: null,
                game: { audio: { archive: 'TEST.SCR', sampleOffsets: [-1] } },
                isSoundEnabled: () => true,
                archiveBuffer: new ArrayBuffer(0),
            } as unknown as Parameters<typeof waitForStart>[0];

            const autoResult = await waitForStart({ ...baseOpts, autoStart: true });
            expect(autoResult.audioManager).toBeNull();

            const manualPromise = waitForStart({ ...baseOpts, autoStart: false });
            await Promise.resolve();
            expect(overlay.classList.contains('visible')).toBe(true);
            playButton.click();
            const manualResult = await manualPromise;
            expect(manualResult.audioManager).toBeNull();
            expect(warnSpy).toHaveBeenCalled();
        } finally {
            warnSpy.mockRestore();
            Object.defineProperty(window, 'AudioContext', {
                value: originalAudioContext,
                configurable: true,
                writable: true,
            });
            Object.defineProperty(window, 'webkitAudioContext', {
                value: originalWebkitAudioContext,
                configurable: true,
                writable: true,
            });
        }
    });

    it('defaults sound to enabled without throwing when storage.getItem throws SecurityError', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const { overlay, mountTargets } = page();
            const audioManager = manager('running');
            const throwingStorage = {
                getItem: vi.fn(() => {
                    throw new DOMException('storage blocked', 'SecurityError');
                }),
                setItem: vi.fn(),
                removeItem: vi.fn(),
            };

            const result = await waitForStart({
                mountTargets,
                settings: { open: vi.fn(), refreshLayout: vi.fn() },
                existingAudioManager: audioManager as unknown as Parameters<
                    typeof waitForStart
                >[0]['existingAudioManager'],
                game: {
                    audio: { archive: 'TEST.SCR', sampleOffsets: [-1] },
                } as unknown as Parameters<typeof waitForStart>[0]['game'],
                storage: throwingStorage,
                soundSettingKey: 'jc-sound',
                archiveBuffer: new ArrayBuffer(0),
                autoStart: true,
            });

            expect(result.audioManager).toBe(audioManager);
            expect(overlay.classList.contains('visible')).toBe(false);
            expect(throwingStorage.getItem).toHaveBeenCalledWith('jc-sound');
            expect(audioManager.setEnabled).toHaveBeenCalledWith(true);
            expect(warnSpy).toHaveBeenCalled();
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('surfaces data-error overlay when RESOURCE.MAP omits the configured archive entry', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const origFetch = globalThis.fetch;
        try {
            document.body.innerHTML = `
                <canvas id="bg" width="640" height="480"></canvas>
                <canvas id="fg" width="640" height="480"></canvas>
                <div id="err-overlay"><div id="err-card"><p id="err-detail"></p></div></div>`;
            for (const canvas of document.querySelectorAll('canvas')) {
                vi.spyOn(canvas, 'getContext').mockReturnValue({
                    clearRect: vi.fn(),
                    drawImage: vi.fn(),
                } as unknown as CanvasRenderingContext2D);
            }

            const emptyMap = new Uint8Array(6).buffer;
            const emptyBytes = new Uint8Array(0).buffer;
            vi.stubGlobal(
                'fetch',
                vi.fn(async (url: string) => ({
                    ok: true,
                    headers: new Headers({ 'content-type': 'application/octet-stream' }),
                    arrayBuffer: async () => (url.endsWith('WORLD.MAP') ? emptyMap : emptyBytes),
                })),
            );

            const overlays: BottleOverlayKind[] = [];
            const game = defineGamePackage({
                id: 'missing-archive-entry-test',
                title: 'Missing Archive Test',
                version: '1.0',
                resources: {
                    map: 'WORLD.MAP',
                    archive: 'GAME.PAK',
                    intro: 'TITLE.SCR',
                    activity: 'BRIDGE.SCN',
                    archiveSpec: { rawEntries: ['WORLD.MAP'], compressedEntries: [] },
                },
                background: {},
                audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
            });

            await expect(
                runBrowserPresentation({
                    game,
                    mountTargets: {
                        mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
                        canvas: document.getElementById('fg') as HTMLCanvasElement,
                        dataErrorOverlay: document.getElementById('err-overlay'),
                        dataErrorCard: document.getElementById('err-card'),
                        dataErrorDetail: document.getElementById('err-detail'),
                        onOverlayChange: (overlay) => overlays.push(overlay),
                    },
                    setupSettingsUI: () => ({ open: vi.fn() }),
                }),
            ).resolves.toBeUndefined();

            expect(overlays).toEqual(['data-error']);
            expect(document.getElementById('err-overlay')!.classList.contains('visible')).toBe(true);
            expect(document.getElementById('err-detail')!.textContent).toBe(
                'Could not parse game data: missing archive entry in RESOURCE.MAP.',
            );
        } finally {
            globalThis.fetch = origFetch;
            errSpy.mockRestore();
        }
    });
});
