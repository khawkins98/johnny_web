// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitForStart } from '../browser-presentation.ts';
import type { BottleMountTargets, BottleOverlayKind } from '../game-package.ts';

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
});
