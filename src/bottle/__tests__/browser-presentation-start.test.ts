// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSyntheticAds } from '../../../test/e2e/fixtures/synthetic-dgds.ts';
import { MAX_ARCHIVE_INPUT_BYTES } from '../../dgds/archive/tscomp.ts';
import { runBrowserPresentation, waitForStart } from '../browser-presentation.ts';
import { showDataError, clearDataErrorListeners, dismissDataError } from '../data-error-overlay.ts';
import * as extractorModule from '../extractor.ts';
import { defineGamePackage, type BottleMountTargets, type BottleOverlayKind } from '../game-package.ts';
import { loadBrowserPresentationResources } from '../presentation-resources.ts';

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
        clearDataErrorListeners();
        vi.unstubAllGlobals();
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

    it('closes the title About popover on Escape, restores focus, and closes it when Options opens', async () => {
        const { playButton, mountTargets } = page();
        const helpBtn = document.getElementById('custom-help-btn') as HTMLButtonElement;
        const help = document.getElementById('custom-help')!;
        const settingsBtn = document.getElementById('custom-settings-btn') as HTMLButtonElement;
        const openSettings = vi.fn();
        const start = waitForStart(
            options(manager('running'), mountTargets, {
                settings: { open: openSettings, refreshLayout: vi.fn() },
            }),
        );
        await Promise.resolve();

        helpBtn.click();
        expect(help.classList.contains('visible')).toBe(true);
        expect(helpBtn.getAttribute('aria-expanded')).toBe('true');

        const focusSpy = vi.spyOn(helpBtn, 'focus');
        const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        document.dispatchEvent(escapeEvent);
        expect(escapeEvent.defaultPrevented).toBe(true);
        expect(help.classList.contains('visible')).toBe(false);
        expect(helpBtn.getAttribute('aria-expanded')).toBe('false');
        expect(focusSpy).toHaveBeenCalledOnce();

        helpBtn.click();
        expect(help.classList.contains('visible')).toBe(true);
        settingsBtn.click();
        expect(help.classList.contains('visible')).toBe(false);
        expect(helpBtn.getAttribute('aria-expanded')).toBe('false');
        expect(openSettings).toHaveBeenCalledOnce();

        // After starting playback, the title Escape handler is detached.
        help.classList.add('visible');
        playButton.click();
        await start;
        const postPlayEscape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        document.dispatchEvent(postPlayEscape);
        expect(postPlayEscape.defaultPrevented).toBe(false);
        expect(help.classList.contains('visible')).toBe(true);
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

    it('falls back to mountTargets.storage for sound state when waitForStart receives storage: null', async () => {
        const { playButton, mountTargets } = page();
        const targets: BottleMountTargets = {
            ...mountTargets,
            storage: {
                getItem: vi.fn((key: string) => (key === 'jc-sound' ? 'off' : null)),
                setItem: vi.fn(),
                removeItem: vi.fn(),
            },
        };

        const autoAudio = manager('running');
        await waitForStart({
            mountTargets: targets,
            settings: { open: vi.fn(), refreshLayout: vi.fn() },
            existingAudioManager: autoAudio as unknown as Parameters<typeof waitForStart>[0]['existingAudioManager'],
            game: { audio: { archive: 'TEST.SCR', sampleOffsets: [-1] } } as unknown as Parameters<
                typeof waitForStart
            >[0]['game'],
            storage: null,
            soundSettingKey: 'jc-sound',
            archiveBuffer: new ArrayBuffer(0),
            autoStart: true,
        });
        expect(autoAudio.setEnabled).toHaveBeenCalledWith(false);

        const manualAudio = manager('running');
        const manualPromise = waitForStart({
            mountTargets: targets,
            settings: { open: vi.fn(), refreshLayout: vi.fn() },
            existingAudioManager: manualAudio as unknown as Parameters<typeof waitForStart>[0]['existingAudioManager'],
            game: { audio: { archive: 'TEST.SCR', sampleOffsets: [-1] } } as unknown as Parameters<
                typeof waitForStart
            >[0]['game'],
            storage: null,
            soundSettingKey: 'jc-sound',
            archiveBuffer: new ArrayBuffer(0),
        });
        playButton.click();
        await manualPromise;
        expect(manualAudio.setEnabled).toHaveBeenCalledWith(false);

        const explicitAudio = manager('running');
        await waitForStart({
            mountTargets: targets,
            settings: { open: vi.fn(), refreshLayout: vi.fn() },
            existingAudioManager: explicitAudio as unknown as Parameters<
                typeof waitForStart
            >[0]['existingAudioManager'],
            game: { audio: { archive: 'TEST.SCR', sampleOffsets: [-1] } } as unknown as Parameters<
                typeof waitForStart
            >[0]['game'],
            storage: {
                getItem: vi.fn(() => 'on'),
                setItem: vi.fn(),
                removeItem: vi.fn(),
            },
            soundSettingKey: 'jc-sound',
            archiveBuffer: new ArrayBuffer(0),
            autoStart: true,
        });
        expect(explicitAudio.setEnabled).toHaveBeenCalledWith(true);
    });

    it('surfaces data-error overlay when RESOURCE.MAP omits the configured archive entry', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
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
                'Could not parse game data: missing archive entry in WORLD.MAP.',
            );
        } finally {
            errSpy.mockRestore();
        }
    });

    it('surfaces data-error overlay when a 200 fetch response body rejects mid-stream', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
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

            vi.stubGlobal(
                'fetch',
                vi.fn(async (url: string) => ({
                    ok: true,
                    headers: new Headers({ 'content-type': 'application/octet-stream' }),
                    arrayBuffer: async () => {
                        if (url.endsWith('GAME.PAK')) {
                            throw new TypeError('stream interrupted');
                        }
                        return new Uint8Array(0).buffer;
                    },
                })),
            );

            const overlays: BottleOverlayKind[] = [];
            const game = defineGamePackage({
                id: 'dropped-body-test',
                title: 'Dropped Body Test',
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
            expect(errSpy).toHaveBeenCalledWith('[bottle-dgds:dropped-body-test]', 'GAME.PAK', '');
        } finally {
            warnSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('surfaces data-error overlay when fetched INTRO.SCR RLE pixel data is truncated', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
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

            const writeAscii = (arr: Uint8Array, offset: number, text: string) => {
                for (let i = 0; i < text.length; i++) arr[offset + i] = text.charCodeAt(i);
            };
            // Truncated 4x1 RLE INTRO.SCR (missing repeat value byte)
            const scr = new Uint8Array(34);
            const scrView = new DataView(scr.buffer);
            writeAscii(scr, 0, 'SCR');
            writeAscii(scr, 8, 'DIM');
            scrView.setUint32(12, 4, true);
            scrView.setUint16(16, 4, true);
            scrView.setUint16(18, 1, true);
            writeAscii(scr, 20, 'BIN');
            scrView.setUint32(24, 6, true);
            scr[28] = 1; // RLE
            scrView.setUint32(29, 2, true);
            scr[33] = 0x82;

            // Archive entry container: 12-char name + NUL + uint32 length + SCR payload
            const arc = new Uint8Array(17 + scr.length);
            const arcView = new DataView(arc.buffer);
            writeAscii(arc, 0, 'INTRO.SCR');
            arcView.setUint32(13, scr.length, true);
            arc.set(scr, 17);

            // MAP: 6-byte header (numResources=1) + 12-char name + NUL + uint16 numEntries + 8-byte entry
            const map = new Uint8Array(29);
            const mapView = new DataView(map.buffer);
            map[4] = 1;
            writeAscii(map, 6, 'GAME.PAK');
            mapView.setUint16(19, 1, true);
            mapView.setUint16(21, scr.length, true);
            mapView.setUint32(25, 0, true);

            const snd = new Uint8Array(0);
            vi.stubGlobal(
                'fetch',
                vi.fn(async (url: string) => ({
                    ok: true,
                    headers: new Headers({ 'content-type': 'application/octet-stream' }),
                    arrayBuffer: async () =>
                        url.endsWith('WORLD.MAP')
                            ? map.buffer.slice(0)
                            : url.endsWith('GAME.PAK')
                              ? arc.buffer.slice(0)
                              : snd.buffer.slice(0),
                })),
            );

            const overlays: BottleOverlayKind[] = [];
            const game = defineGamePackage({
                id: 'truncated-scr-boot-test',
                title: 'Truncated SCR Test',
                version: '1.0',
                resources: {
                    map: 'WORLD.MAP',
                    archive: 'GAME.PAK',
                    intro: 'INTRO.SCR',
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
            expect(document.getElementById('err-detail')!.textContent).toContain('Truncated pixel data');
        } finally {
            warnSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('rejects and removes all start-screen listeners when signal aborts while waiting or beforehand', async () => {
        const { overlay, playButton, mountTargets } = page();
        const audioManager = manager('running');
        const settings = { open: vi.fn(), refreshLayout: vi.fn() };
        const controller = new AbortController();

        const startPromise = waitForStart(
            options(audioManager, mountTargets, {
                settings,
                signal: controller.signal,
            }),
        );
        expect(overlay.classList.contains('visible')).toBe(true);

        controller.abort(new DOMException('Cancelled', 'AbortError'));
        await expect(startPromise).rejects.toThrow('Cancelled');
        expect(overlay.classList.contains('visible')).toBe(false);

        // Listeners must be detached after abort so later clicks do nothing.
        (mountTargets.startSettingsButton as HTMLElement).click();
        (mountTargets.startHelpButton as HTMLElement).click();
        playButton.click();
        expect(settings.open).not.toHaveBeenCalled();
        expect(mountTargets.startHelp!.classList.contains('visible')).toBe(false);

        const preAborted = new AbortController();
        preAborted.abort(new Error('Already aborted'));
        await expect(
            waitForStart(options(audioManager, mountTargets, { settings, signal: preAborted.signal })),
        ).rejects.toThrow('Already aborted');
    });

    it('showDataError renders onProgress safely without innerHTML, deletes data-is-extracting on failures, and resets filePicker', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const extractSpy = vi.spyOn(extractorModule, 'extractArchiveToIndexedDB');
        try {
            document.body.innerHTML = `
                <div id="err-overlay">
                    <div id="err-card">
                        <p id="err-detail"></p>
                        <div id="err-inst"><input id="err-picker" type="file" /></div>
                    </div>
                </div>`;
            const card = document.getElementById('err-card')!;
            const inst = document.getElementById('err-inst')!;
            const filePicker = document.getElementById('err-picker') as HTMLInputElement;
            const game = defineGamePackage({
                id: 'data-error-hardening-test',
                title: 'Data Error Test',
                version: '1.0',
                resources: { map: 'WORLD.MAP', archive: 'GAME.PAK', intro: 'TITLE.SCR', activity: 'BRIDGE.SCN' },
                background: {},
                audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
            });

            showDataError({
                game,
                mountTargets: {
                    dataErrorOverlay: document.getElementById('err-overlay'),
                    dataErrorCard: card,
                    dataErrorDetail: document.getElementById('err-detail'),
                    dataErrorInstruction: inst,
                    uploadInstruction: inst,
                    filePicker,
                },
                missing: ['WORLD.MAP'],
            });

            // 1. Unsupported drop surfaces clear message, preserves file picker, and clears data-is-extracting attribute completely
            const badExtFile = new File([new Uint8Array([1])], 'notes.txt', { type: 'text/plain' });
            const badDrop = new Event('drop') as Event & { dataTransfer: unknown };
            badDrop.dataTransfer = { getData: () => '', files: [badExtFile] };
            window.dispatchEvent(badDrop);
            await Promise.resolve();
            expect(card.hasAttribute('data-is-extracting')).toBe(false);
            expect('isExtracting' in card.dataset).toBe(false);
            expect(inst.textContent).toContain('Unsupported file');
            expect(inst.contains(filePicker)).toBe(true);

            // 2. Rejected file.arrayBuffer() recovers cleanly and clears data-is-extracting
            const brokenFile = new File([new Uint8Array([1, 2])], 'broken.zip', { type: 'application/zip' });
            Object.defineProperty(brokenFile, 'arrayBuffer', {
                value: async () => {
                    throw new Error('Disk read failed');
                },
            });
            Object.defineProperty(filePicker, 'files', {
                configurable: true,
                get: () => [brokenFile],
            });
            filePicker.dispatchEvent(new Event('change'));
            await vi.waitFor(() => {
                expect(inst.textContent).toContain('Error: Disk read failed');
            });
            expect(card.hasAttribute('data-is-extracting')).toBe(false);
            expect(inst.style.color).toBe('rgb(224, 112, 112)');
            expect(inst.contains(filePicker)).toBe(true);
            expect(filePicker.value).toBe('');

            // 3. HTML-like onProgress string renders as literal text (no <img> injected) and clears error color
            let observedColorDuringProgress = 'unset';
            let observedImgCount = -1;
            let observedTextDuringProgress = '';
            extractSpy.mockImplementationOnce(async ({ onProgress }) => {
                onProgress?.('<img src=x onerror=alert(1)>');
                observedColorDuringProgress = inst.style.color;
                observedImgCount = inst.querySelectorAll('img').length;
                observedTextDuringProgress = inst.textContent ?? '';
                throw new Error('Bad archive');
            });
            const xssFile = new File([new Uint8Array([1, 2])], 'payload.zip', { type: 'application/zip' });
            Object.defineProperty(xssFile, 'arrayBuffer', {
                value: async () => new Uint8Array([1, 2]).buffer,
            });
            Object.defineProperty(filePicker, 'files', {
                configurable: true,
                get: () => [xssFile],
            });
            filePicker.dispatchEvent(new Event('change'));
            await vi.waitFor(() => {
                expect(inst.textContent).toContain('Error: Bad archive');
            });
            expect(observedTextDuringProgress).toContain('<img src=x onerror=alert(1)>');
            expect(observedImgCount).toBe(0);
            expect(observedColorDuringProgress).toBe('');
            expect(card.hasAttribute('data-is-extracting')).toBe(false);
        } finally {
            clearDataErrorListeners();
            extractSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('rejects oversized archive files and URL downloads before reading full body and surfaces feedback on unsupported URLs or extensionless files', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const extractSpy = vi.spyOn(extractorModule, 'extractArchiveToIndexedDB');
        try {
            document.body.innerHTML = `
                <div id="err-overlay">
                    <div id="err-card">
                        <p id="err-detail"></p>
                        <div id="err-inst">Drop archive<input id="err-picker" type="file" /></div>
                    </div>
                </div>`;
            const card = document.getElementById('err-card')!;
            const inst = document.getElementById('err-inst')!;
            const filePicker = document.getElementById('err-picker') as HTMLInputElement;
            const game = defineGamePackage({
                id: 'bounded-import-test',
                title: 'Bounded Import Test',
                version: '1.0',
                resources: { map: 'WORLD.MAP', archive: 'GAME.PAK', intro: 'TITLE.SCR', activity: 'BRIDGE.SCN' },
                background: {},
                audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
            });
            showDataError({
                game,
                mountTargets: {
                    dataErrorOverlay: document.getElementById('err-overlay'),
                    dataErrorCard: card,
                    dataErrorDetail: document.getElementById('err-detail'),
                    dataErrorInstruction: inst,
                    uploadInstruction: inst,
                    filePicker,
                },
                missing: ['WORLD.MAP'],
            });

            // 1. Oversized local File is rejected via file.size before calling file.arrayBuffer()
            const arrayBufferSpy = vi.fn(async () => new ArrayBuffer(0));
            const bigFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'huge.zip', {
                type: 'application/zip',
            });
            Object.defineProperty(bigFile, 'size', { value: MAX_ARCHIVE_INPUT_BYTES + 1 });
            Object.defineProperty(bigFile, 'arrayBuffer', { value: arrayBufferSpy });
            const bigDrop = new Event('drop') as Event & { dataTransfer: unknown };
            bigDrop.dataTransfer = { getData: () => '', files: [bigFile] };
            window.dispatchEvent(bigDrop);
            await vi.waitFor(() => {
                expect(inst.textContent).toContain('exceeds maximum allowed size');
            });
            expect(arrayBufferSpy).not.toHaveBeenCalled();
            expect(extractSpy).not.toHaveBeenCalled();
            expect('isExtracting' in card.dataset).toBe(false);

            // 2. Dropped URL with oversized Content-Length cancels unread response stream + aborts fetch signal
            const cancelHeaderBody = vi.fn(async () => {});
            let oversizedSignal: AbortSignal | null | undefined;
            const oversizedHeaderResponse = {
                ok: true,
                headers: new Headers({ 'content-length': String(MAX_ARCHIVE_INPUT_BYTES + 1) }),
                body: {
                    cancel: cancelHeaderBody,
                    getReader: vi.fn(() => ({ read: vi.fn(), cancel: cancelHeaderBody })),
                },
                arrayBuffer: vi.fn(async () => new ArrayBuffer(0)),
            } as unknown as Response;
            vi.stubGlobal(
                'fetch',
                vi.fn(async (_url: unknown, init?: RequestInit) => {
                    oversizedSignal = init?.signal;
                    return oversizedHeaderResponse;
                }),
            );
            const urlDrop1 = new Event('drop') as Event & { dataTransfer: unknown };
            urlDrop1.dataTransfer = {
                getData: (type: string) => (type === 'text/uri-list' ? 'https://example.com/giant.zip' : ''),
                files: [],
            };
            window.dispatchEvent(urlDrop1);
            await vi.waitFor(() => {
                expect(inst.textContent).toContain('Could not download:');
                expect(inst.textContent).toContain('exceeds maximum allowed size');
            });
            expect(oversizedHeaderResponse.arrayBuffer).not.toHaveBeenCalled();
            expect(cancelHeaderBody).toHaveBeenCalledOnce();
            expect(oversizedSignal?.aborted).toBe(true);
            expect('isExtracting' in card.dataset).toBe(false);

            // 2b. Failed HTTP response (e.g. 403) cancels unread response body + aborts fetch signal cleanly
            const cancelForbiddenBody = vi.fn(async () => {});
            let forbiddenSignal: AbortSignal | null | undefined;
            const forbiddenResponse = {
                ok: false,
                status: 403,
                headers: new Headers(),
                body: { cancel: cancelForbiddenBody },
            } as unknown as Response;
            vi.stubGlobal(
                'fetch',
                vi.fn(async (_url: unknown, init?: RequestInit) => {
                    forbiddenSignal = init?.signal;
                    return forbiddenResponse;
                }),
            );
            const urlDrop403 = new Event('drop') as Event & { dataTransfer: unknown };
            urlDrop403.dataTransfer = {
                getData: (type: string) => (type === 'text/uri-list' ? 'https://example.com/forbidden.zip' : ''),
                files: [],
            };
            window.dispatchEvent(urlDrop403);
            await vi.waitFor(() => {
                expect(inst.textContent).toContain('Could not download: Download failed');
            });
            expect(cancelForbiddenBody).toHaveBeenCalledOnce();
            expect(forbiddenSignal?.aborted).toBe(true);
            expect('isExtracting' in card.dataset).toBe(false);

            // 3. Dropped URL with streaming body exceeding 16 MiB cancels reader and aborts buffering
            const streamCancelSpy = vi.fn(async () => {});
            let chunkReads = 0;
            const streamResponse = {
                ok: true,
                headers: new Headers(),
                body: {
                    getReader: () => ({
                        read: async () => {
                            chunkReads += 1;
                            if (chunkReads <= 2) {
                                return { done: false, value: new Uint8Array(9 * 1024 * 1024) };
                            }
                            return { done: true, value: undefined };
                        },
                        cancel: streamCancelSpy,
                    }),
                },
            } as unknown as Response;
            vi.stubGlobal(
                'fetch',
                vi.fn(async () => streamResponse),
            );
            const urlDrop2 = new Event('drop') as Event & { dataTransfer: unknown };
            urlDrop2.dataTransfer = {
                getData: (type: string) => (type === 'text/uri-list' ? 'https://example.com/stream.ima' : ''),
                files: [],
            };
            window.dispatchEvent(urlDrop2);
            await vi.waitFor(() => {
                expect(streamCancelSpy).toHaveBeenCalledOnce();
                expect(inst.textContent).toContain('exceeds maximum allowed size');
            });
            expect('isExtracting' in card.dataset).toBe(false);

            // 4. Unsupported URL drops and extensionless non-ZIP drops show feedback without losing #err-picker
            const unsupportedUrlDrop = new Event('drop') as Event & { dataTransfer: unknown };
            unsupportedUrlDrop.dataTransfer = {
                getData: (type: string) => (type === 'text/uri-list' ? 'https://example.com/readme.txt' : ''),
                files: [],
            };
            window.dispatchEvent(unsupportedUrlDrop);
            expect(inst.textContent).toContain('Unsupported file');
            expect(inst.contains(filePicker)).toBe(true);
            expect('isExtracting' in card.dataset).toBe(false);

            inst.replaceChildren(document.createTextNode('Drop archive'), filePicker);
            const plainExtensionless = new File([new TextEncoder().encode('plain text')], 'README');
            Object.defineProperty(plainExtensionless, 'slice', {
                value: () => ({ arrayBuffer: async () => new TextEncoder().encode('plai').buffer }),
            });
            const extlessDrop = new Event('drop') as Event & { dataTransfer: unknown };
            extlessDrop.dataTransfer = { getData: () => '', files: [plainExtensionless] };
            window.dispatchEvent(extlessDrop);
            await vi.waitFor(() => {
                expect(inst.textContent).toContain('Unsupported file');
            });
            expect(inst.contains(filePicker)).toBe(true);
            expect('isExtracting' in card.dataset).toBe(false);
        } finally {
            vi.unstubAllGlobals();
            clearDataErrorListeners();
            extractSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('cancels in-flight showDataError import and pending reload when cleared or replaced', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const extractSpy = vi.spyOn(extractorModule, 'extractArchiveToIndexedDB');
        try {
            document.body.innerHTML = `
                <canvas id="bg"></canvas>
                <canvas id="fg"></canvas>
                <div id="err-overlay">
                    <div id="err-card">
                        <p id="err-detail"></p>
                        <div id="err-inst">Replacement instructions<input id="err-picker" type="file" /></div>
                    </div>
                </div>`;
            const card = document.getElementById('err-card')!;
            const inst = document.getElementById('err-inst')!;
            const filePicker = document.getElementById('err-picker') as HTMLInputElement;
            const game = defineGamePackage({
                id: 'stale-import-test',
                title: 'Stale Import Test',
                version: '1.0',
                resources: { map: 'WORLD.MAP', archive: 'GAME.PAK', intro: 'TITLE.SCR', activity: 'BRIDGE.SCN' },
                background: {},
                audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
            });
            const mountTargets: BottleMountTargets = {
                mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
                canvas: document.getElementById('fg') as HTMLCanvasElement,
                dataErrorOverlay: document.getElementById('err-overlay'),
                dataErrorCard: card,
                dataErrorDetail: document.getElementById('err-detail'),
                dataErrorInstruction: inst,
                uploadInstruction: inst,
                filePicker,
            };

            // 1. In-flight file.arrayBuffer() rejects after replacement -> replacement UI and lock stay intact
            showDataError({ game, mountTargets, missing: ['WORLD.MAP'] });
            let rejectStaleRead!: (reason?: unknown) => void;
            const staleFile = new File([new Uint8Array([1, 2])], 'stale.zip', { type: 'application/zip' });
            Object.defineProperty(staleFile, 'arrayBuffer', {
                value: () =>
                    new Promise<ArrayBuffer>((_resolve, reject) => {
                        rejectStaleRead = reject;
                    }),
            });
            Object.defineProperty(filePicker, 'files', {
                configurable: true,
                get: () => [staleFile],
            });
            filePicker.dispatchEvent(new Event('change'));
            expect(card.dataset.isExtracting).toBe('true');

            showDataError({ game, mountTargets, missing: ['WORLD.MAP'] });
            expect(card.hasAttribute('data-is-extracting')).toBe(false);
            inst.firstChild!.textContent = 'Current instructions';
            rejectStaleRead(new Error('late stale read failure'));
            await Promise.resolve();
            await Promise.resolve();
            expect(inst.textContent).toBe('Current instructions');

            // 2. Successful extraction whose overlay is cleared before reload timer fires does not reload
            vi.useFakeTimers();
            const reloadMock = vi.fn();
            const origLocation = window.location;
            Object.defineProperty(window, 'location', {
                configurable: true,
                value: { ...origLocation, reload: reloadMock },
            });
            try {
                let observedSignal: AbortSignal | undefined;
                extractSpy.mockImplementationOnce(async ({ signal }) => {
                    observedSignal = signal;
                    return {};
                });
                const okFile = new File([new Uint8Array([1, 2])], 'ok.zip', { type: 'application/zip' });
                Object.defineProperty(okFile, 'arrayBuffer', {
                    value: async () => new Uint8Array([1, 2]).buffer,
                });
                Object.defineProperty(filePicker, 'files', {
                    configurable: true,
                    get: () => [okFile],
                });
                filePicker.dispatchEvent(new Event('change'));
                await vi.waitFor(() => {
                    expect(inst.textContent).toContain('Reloading...');
                });
                expect(observedSignal?.aborted).toBe(false);
                clearDataErrorListeners();
                expect(observedSignal?.aborted).toBe(true);
                await vi.advanceTimersByTimeAsync(1000);
                expect(reloadMock).not.toHaveBeenCalled();
            } finally {
                Object.defineProperty(window, 'location', { configurable: true, value: origLocation });
                vi.useRealTimers();
            }
        } finally {
            clearDataErrorListeners();
            extractSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('aborts cleanly without reporting playback when onOverlayChange("none") aborts synchronously in waitForStart', async () => {
        // 1. Manual Play click path
        {
            const { overlay, playButton, mountTargets } = page();
            const audioManager = manager('running');
            const controller = new AbortController();
            const playbackStates: boolean[] = [];

            const startPromise = waitForStart(
                options(audioManager, mountTargets, {
                    signal: controller.signal,
                    onOverlayChange: (kind: BottleOverlayKind) => {
                        if (kind === 'none') controller.abort(new DOMException('Aborted on start', 'AbortError'));
                    },
                    onPlaybackChange: (playing: boolean) => playbackStates.push(playing),
                }),
            );
            playButton.click();

            await expect(startPromise).rejects.toThrow('Aborted on start');
            expect(playbackStates).toEqual([]);
            expect(overlay.classList.contains('visible')).toBe(false);
        }

        // 2. autoStart path
        {
            const { mountTargets } = page();
            const audioManager = manager('running');
            const controller = new AbortController();
            const playbackStates: boolean[] = [];

            const startPromise = waitForStart(
                options(audioManager, mountTargets, {
                    autoStart: true,
                    signal: controller.signal,
                    onOverlayChange: (kind: BottleOverlayKind) => {
                        if (kind === 'none') controller.abort(new DOMException('Aborted autoStart', 'AbortError'));
                    },
                    onPlaybackChange: (playing: boolean) => playbackStates.push(playing),
                }),
            );

            await expect(startPromise).rejects.toThrow('Aborted autoStart');
            expect(playbackStates).toEqual([]);
            expect(audioManager.stopAll).toHaveBeenCalledOnce();
        }
    });

    it('finishes fallible start preparation before notifying playback and rolls back published true on abort', async () => {
        // 1. autoStart: onPlaybackChange(true) aborts synchronously -> publishes [true, false], stops audio, detaches gesture listeners
        {
            const { mountTargets } = page();
            const audioManager = manager('suspended');
            const controller = new AbortController();
            const playbackStates: boolean[] = [];

            const startPromise = waitForStart(
                options(audioManager, mountTargets, {
                    autoStart: true,
                    signal: controller.signal,
                    onPlaybackChange: (playing: boolean) => {
                        playbackStates.push(playing);
                        if (playing) controller.abort(new DOMException('Aborted on auto playback', 'AbortError'));
                    },
                }),
            );

            await expect(startPromise).rejects.toThrow('Aborted on auto playback');
            expect(playbackStates).toEqual([true, false]);
            expect(audioManager.stopAll).toHaveBeenCalledOnce();

            window.dispatchEvent(new Event('keydown'));
            expect(audioManager.context.resume).not.toHaveBeenCalled();
        }

        // 2. Manual Play: refreshLayout throws -> rejects without ever notifying playback
        {
            const { playButton, mountTargets } = page();
            const audioManager = manager('running');
            const playbackStates: boolean[] = [];

            const startPromise = waitForStart(
                options(audioManager, mountTargets, {
                    settings: {
                        open: vi.fn(),
                        refreshLayout: vi.fn(() => {
                            throw new Error('Layout failed');
                        }),
                    },
                    onPlaybackChange: (playing: boolean) => playbackStates.push(playing),
                }),
            );
            playButton.click();

            await expect(startPromise).rejects.toThrow('Layout failed');
            expect(playbackStates).toEqual([]);
        }

        // 3. Manual Play: onPlaybackChange(true) aborts synchronously -> publishes [true, false] and stops audio
        {
            const { playButton, mountTargets } = page();
            const audioManager = manager('running');
            const controller = new AbortController();
            const playbackStates: boolean[] = [];

            const startPromise = waitForStart(
                options(audioManager, mountTargets, {
                    signal: controller.signal,
                    onPlaybackChange: (playing: boolean) => {
                        playbackStates.push(playing);
                        if (playing) controller.abort(new DOMException('Aborted on manual playback', 'AbortError'));
                    },
                }),
            );
            playButton.click();

            await expect(startPromise).rejects.toThrow('Aborted on manual playback');
            expect(playbackStates).toEqual([true, false]);
            expect(audioManager.stopAll).toHaveBeenCalledOnce();
        }
    });

    it('rejects buttonless interactive waitForStart without onStartReady and supports explicit onStartReady', async () => {
        const audioManager = manager('running');
        document.body.innerHTML = `<canvas id="bg"></canvas><canvas id="fg"></canvas><div id="err-start"></div>`;
        const buttonlessOverlay = document.getElementById('err-start')!;
        const overlays: BottleOverlayKind[] = [];
        const baseTargets: BottleMountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
            startOverlay: buttonlessOverlay,
            onOverlayChange: (kind) => overlays.push(kind),
        };

        await expect(waitForStart(options(audioManager, baseTargets))).rejects.toThrow(TypeError);
        expect(buttonlessOverlay.classList.contains('visible')).toBe(false);
        expect(overlays).toEqual([]);

        // With onStartReady: opens title overlay, invokes start(), and ignores late start() calls after abort.
        let triggerStart: (() => void) | undefined;
        const startPromise = waitForStart(
            options(audioManager, baseTargets, {
                onStartReady: (start: () => void) => {
                    triggerStart = start;
                },
            }),
        );
        expect(buttonlessOverlay.classList.contains('visible')).toBe(true);
        expect(overlays).toEqual(['title']);
        expect(triggerStart).toBeTypeOf('function');
        triggerStart?.();
        const result = await startPromise;
        expect(result.audioManager).toBe(audioManager);
        expect(overlays).toEqual(['title', 'none']);
        expect(buttonlessOverlay.classList.contains('visible')).toBe(false);

        const abortController = new AbortController();
        let staleTrigger: (() => void) | undefined;
        const abortedPromise = waitForStart(
            options(audioManager, baseTargets, {
                signal: abortController.signal,
                onStartReady: (start: () => void) => {
                    staleTrigger = start;
                },
            }),
        );
        abortController.abort(new DOMException('Cancelled', 'AbortError'));
        await expect(abortedPromise).rejects.toThrow('Cancelled');
        staleTrigger?.();
    });

    const buildBootBuffers = (sceneTags: readonly number[]) => {
        const writeAscii = (arr: Uint8Array, offset: number, text: string) => {
            for (let i = 0; i < text.length; i++) arr[offset + i] = text.charCodeAt(i);
        };
        const scr = new Uint8Array(35);
        const scrView = new DataView(scr.buffer);
        writeAscii(scr, 0, 'SCR');
        writeAscii(scr, 8, 'DIM');
        scrView.setUint32(12, 4, true);
        scrView.setUint16(16, 4, true);
        scrView.setUint16(18, 1, true);
        writeAscii(scr, 20, 'BIN');
        scrView.setUint32(24, 7, true);
        scr[28] = 0; // uncompressed
        scrView.setUint32(29, 2, true);
        scr[33] = 0x12;
        scr[34] = 0x34;

        const ads = buildSyntheticAds(sceneTags);
        const adsOffset = 17 + scr.length;

        const arc = new Uint8Array(adsOffset + 17 + ads.length);
        const arcView = new DataView(arc.buffer);
        writeAscii(arc, 0, 'INTRO.SCR');
        arcView.setUint32(13, scr.length, true);
        arc.set(scr, 17);
        writeAscii(arc, adsOffset, 'ACTIVITY.ADS');
        arcView.setUint32(adsOffset + 13, ads.length, true);
        arc.set(ads, adsOffset + 17);

        const map = new Uint8Array(37);
        const mapView = new DataView(map.buffer);
        map[4] = 1;
        writeAscii(map, 6, 'GAME.PAK');
        mapView.setUint16(19, 2, true);
        mapView.setUint16(21, scr.length, true);
        mapView.setUint32(25, 0, true);
        mapView.setUint16(29, ads.length, true);
        mapView.setUint32(33, adsOffset, true);

        const snd = new Uint8Array(0);
        return {
            map: () => map.buffer.slice(0),
            arc: () => arc.buffer.slice(0),
            snd: () => snd.buffer.slice(0),
        };
    };

    it('shows a data error at startup when the configured ADS activity has no scenes', async () => {
        const { mountTargets } = page();
        const dataErrorOverlay = document.createElement('div');
        const dataErrorDetail = document.createElement('p');
        dataErrorOverlay.append(dataErrorDetail);
        document.body.append(dataErrorOverlay);
        const onOverlayChange = vi.fn();
        const game = defineGamePackage({
            id: 'sceneless-activity-test',
            title: 'Sceneless Activity Test',
            version: '1.0',
            resources: { map: 'WORLD.MAP', archive: 'GAME.PAK', intro: 'INTRO.SCR', activity: 'ACTIVITY.ADS' },
            background: {},
            audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
        });
        const buffers = buildBootBuffers([]);
        vi.stubGlobal(
            'fetch',
            vi.fn(
                async (url: string) =>
                    new Response(
                        url.endsWith('WORLD.MAP')
                            ? buffers.map()
                            : url.endsWith('GAME.PAK')
                              ? buffers.arc()
                              : buffers.snd(),
                    ),
            ),
        );

        await expect(
            loadBrowserPresentationResources({
                game,
                mountTargets: { ...mountTargets, dataErrorOverlay, dataErrorDetail },
                resetStorage: false,
                baseUrl: '/',
                onOverlayChange,
            }),
        ).resolves.toBeNull();
        expect(onOverlayChange).toHaveBeenCalledExactlyOnceWith('data-error');
        expect(dataErrorOverlay.classList.contains('visible')).toBe(true);
        expect(dataErrorDetail.textContent).toMatch(/ACTIVITY\.ADS is not a valid ADS activity script/);
    });

    it('prevents an older superseded startup attempt from clobbering a newer retry in both completion orders', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const extractSpy = vi.spyOn(extractorModule, 'extractArchiveToIndexedDB');

        const createDeferred = <T>() => {
            let resolve!: (value: T) => void;
            let reject!: (reason?: unknown) => void;
            const promise = new Promise<T>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            return { promise, resolve, reject };
        };

        const game = defineGamePackage({
            id: 'superseded-boot-test',
            title: 'Superseded Boot Test',
            version: '1.0',
            resources: {
                map: 'WORLD.MAP',
                archive: 'GAME.PAK',
                intro: 'INTRO.SCR',
                activity: 'ACTIVITY.ADS',
                archiveSpec: { rawEntries: ['WORLD.MAP'], compressedEntries: [] },
            },
            background: {},
            audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
        });
        const valid = buildBootBuffers([1]);
        const okResponse = (url: string) => ({
            ok: true,
            headers: new Headers({ 'content-type': 'application/octet-stream' }),
            arrayBuffer: async () =>
                url.endsWith('WORLD.MAP') ? valid.map() : url.endsWith('GAME.PAK') ? valid.arc() : valid.snd(),
        });
        const notFoundResponse = () => ({ ok: false, status: 404, headers: new Headers() });

        const mountDom = () => {
            document.body.innerHTML = `
                <canvas id="bg" width="640" height="480"></canvas>
                <canvas id="fg" width="640" height="480"></canvas>
                <div id="start-overlay"><button id="start-play-btn"></button></div>
                <div id="err-overlay">
                    <div id="err-card">
                        <p id="err-detail"></p>
                        <div id="err-inst"><input id="err-picker" type="file" /></div>
                    </div>
                </div>`;
            for (const canvas of document.querySelectorAll('canvas')) {
                vi.spyOn(canvas, 'getContext').mockReturnValue({
                    clearRect: vi.fn(),
                    drawImage: vi.fn(),
                } as unknown as CanvasRenderingContext2D);
            }
            const overlays: BottleOverlayKind[] = [];
            const mountTargets: BottleMountTargets = {
                mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
                canvas: document.getElementById('fg') as HTMLCanvasElement,
                startOverlay: document.getElementById('start-overlay'),
                startPlayButton: document.getElementById('start-play-btn'),
                dataErrorOverlay: document.getElementById('err-overlay'),
                dataErrorCard: document.getElementById('err-card'),
                dataErrorDetail: document.getElementById('err-detail'),
                dataErrorInstruction: document.getElementById('err-inst'),
                uploadInstruction: document.getElementById('err-inst'),
                filePicker: document.getElementById('err-picker') as HTMLInputElement,
                onOverlayChange: (overlay) => overlays.push(overlay),
            };
            return { overlays, mountTargets };
        };

        try {
            // Order 1: Newer startup succeeds with real files first, then older fetch returns 404s.
            {
                const { overlays, mountTargets } = mountDom();
                const olderFetches: Array<ReturnType<typeof createDeferred<unknown>>> = [];
                let batch = 0;
                vi.stubGlobal(
                    'fetch',
                    vi.fn((url: string) => {
                        batch += 1;
                        if (batch <= 3) {
                            const d = createDeferred<unknown>();
                            olderFetches.push(d);
                            return d.promise;
                        }
                        return Promise.resolve(okResponse(url));
                    }),
                );

                const olderPromise = loadBrowserPresentationResources({
                    game: game as Parameters<typeof loadBrowserPresentationResources>[0]['game'],
                    mountTargets,
                    resetStorage: false,
                    baseUrl: '/',
                    onOverlayChange: (overlay) => overlays.push(overlay),
                });
                await vi.waitFor(() => expect(olderFetches).toHaveLength(3));

                const newerResult = await loadBrowserPresentationResources({
                    game: game as Parameters<typeof loadBrowserPresentationResources>[0]['game'],
                    mountTargets,
                    resetStorage: false,
                    baseUrl: '/',
                    onOverlayChange: (overlay) => overlays.push(overlay),
                });
                expect(newerResult).not.toBeNull();
                expect(document.getElementById('err-overlay')!.classList.contains('visible')).toBe(false);

                for (const d of olderFetches) d.resolve(notFoundResponse());
                await expect(olderPromise).resolves.toBeNull();
                expect(document.getElementById('err-overlay')!.classList.contains('visible')).toBe(false);
                expect(overlays).toEqual([]);
            }

            // Order 2: Newer startup fails and wires an active file import; older fetch later delivers valid files.
            {
                const { overlays, mountTargets } = mountDom();
                const olderRunFetches: Array<ReturnType<typeof createDeferred<unknown>>> = [];
                let fetchCalls = 0;
                vi.stubGlobal(
                    'fetch',
                    vi.fn(() => {
                        fetchCalls += 1;
                        if (fetchCalls <= 3) {
                            const d = createDeferred<unknown>();
                            olderRunFetches.push(d);
                            return d.promise;
                        }
                        return Promise.resolve(notFoundResponse());
                    }),
                );

                const olderController = new AbortController();
                const olderRun = runBrowserPresentation({
                    game,
                    mountTargets,
                    signal: olderController.signal,
                    setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
                });
                await vi.waitFor(() => expect(olderRunFetches).toHaveLength(3));

                // Newer run fails 404 -> shows #err-overlay and wires active import
                await expect(
                    runBrowserPresentation({
                        game,
                        mountTargets,
                        setupSettingsUI: () => ({ open: vi.fn(), refreshLayout: vi.fn() }),
                    }),
                ).resolves.toBeUndefined();

                expect(overlays).toEqual(['data-error']);
                expect(document.getElementById('err-overlay')!.classList.contains('visible')).toBe(true);

                // Start an in-flight import on the newer overlay's card
                let activeImportSignal: AbortSignal | undefined;
                const deferredExtract = createDeferred<Record<string, ArrayBuffer>>();
                extractSpy.mockImplementationOnce(({ signal }) => {
                    activeImportSignal = signal;
                    return deferredExtract.promise;
                });
                const filePicker = document.getElementById('err-picker') as HTMLInputElement;
                const zipFile = new File([new Uint8Array([1, 2])], 'active.zip', { type: 'application/zip' });
                Object.defineProperty(zipFile, 'arrayBuffer', {
                    value: async () => new Uint8Array([1, 2]).buffer,
                });
                Object.defineProperty(filePicker, 'files', { configurable: true, get: () => [zipFile] });
                filePicker.dispatchEvent(new Event('change'));
                await vi.waitFor(() => expect(activeImportSignal).toBeDefined());
                expect(activeImportSignal?.aborted).toBe(false);

                // Older run's fetches now resolve with valid files -> must NOT dismiss error or abort active import
                const urls = ['/data/WORLD.MAP', '/data/GAME.PAK', '/data/AUDIO.SND'];
                olderRunFetches.forEach((d, i) => d.resolve(okResponse(urls[i]!)));
                await expect(olderRun).resolves.toBeUndefined();

                expect(overlays).toEqual(['data-error']);
                expect(document.getElementById('err-overlay')!.classList.contains('visible')).toBe(true);
                expect(document.getElementById('start-overlay')!.classList.contains('visible')).toBe(false);
                expect(activeImportSignal?.aborted).toBe(false);
                expect(document.getElementById('err-card')!.dataset.isExtracting).toBe('true');

                // Settle deferred extract cleanly before afterEach cleanup
                deferredExtract.reject(new Error('test cleanup'));
                await Promise.resolve();
            }
        } finally {
            extractSpy.mockRestore();
            warnSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('clears previous data-error listeners when the replacement overlay is missing', () => {
        const game = defineGamePackage({
            id: 'missing-data-error-overlay-test',
            title: 'Missing Data Error Overlay Test',
            version: '1.0',
            resources: { map: 'WORLD.MAP', archive: 'GAME.PAK' },
        });
        const dataErrorOverlay = document.createElement('div');
        const dataErrorCard = document.createElement('div');
        dataErrorOverlay.append(dataErrorCard);
        document.body.append(dataErrorOverlay);

        showDataError({ game, mountTargets: { dataErrorOverlay, dataErrorCard }, missing: ['WORLD.MAP'] });
        const activeDrag = new Event('dragover', { cancelable: true });
        window.dispatchEvent(activeDrag);
        expect(activeDrag.defaultPrevented).toBe(true);

        showDataError({ game, mountTargets: {}, missing: [] });
        const nextDrag = new Event('dragover', { cancelable: true });
        window.dispatchEvent(nextDrag);
        expect(nextDrag.defaultPrevented).toBe(false);
        expect(dataErrorCard.classList.contains('dragover')).toBe(false);
    });

    it('clears stale .detail on dismiss or empty transition, parses RFC 2483/query URLs, preserves #-named files, and skips filePicker self-clicks', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const extractSpy = vi.spyOn(extractorModule, 'extractArchiveToIndexedDB').mockResolvedValue({});
        const fetchMock = vi.fn(async () => ({
            ok: true,
            arrayBuffer: async () => new Uint8Array([9, 8, 7]).buffer,
        }));
        vi.stubGlobal('fetch', fetchMock);
        try {
            document.body.innerHTML = `
                <canvas id="bg"></canvas>
                <canvas id="fg"></canvas>
                <div id="err-overlay">
                    <div id="err-card">
                        <p id="err-detail"></p>
                        <div id="err-inst"><input id="err-picker" type="file" /></div>
                    </div>
                </div>`;
            const detailEl = document.getElementById('err-detail')!;
            const card = document.getElementById('err-card')!;
            const inst = document.getElementById('err-inst')!;
            const filePicker = document.getElementById('err-picker') as HTMLInputElement;
            const mountTargets: BottleMountTargets = {
                mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
                canvas: document.getElementById('fg') as HTMLCanvasElement,
                dataErrorOverlay: document.getElementById('err-overlay'),
                dataErrorCard: card,
                dataErrorDetail: detailEl,
                dataErrorInstruction: inst,
                uploadInstruction: inst,
                filePicker,
            };
            const game = defineGamePackage({
                id: 'overlay-url-test',
                title: 'Overlay URL Test',
                version: '1.0',
                resources: { map: 'WORLD.MAP', archive: 'GAME.PAK' },
            });

            showDataError({ game, mountTargets, missing: ['WORLD.MAP'], detail: 'Blocked by another tab' });
            expect(detailEl.textContent).toBe('Blocked by another tab');
            dismissDataError(mountTargets);
            expect(detailEl.textContent).toBe('');

            showDataError({ game, mountTargets, missing: ['WORLD.MAP'], detail: 'Old detail' });
            showDataError({ game, mountTargets, missing: ['WORLD.MAP'] });
            expect(detailEl.textContent).toBe('');

            const pickerClickSpy = vi.spyOn(filePicker, 'click');
            filePicker.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            expect(pickerClickSpy).not.toHaveBeenCalled();

            // RFC 2483 text/uri-list with comment + CRLF + query/fragment URL
            const urlDrop = new Event('drop') as Event & { dataTransfer: unknown };
            urlDrop.dataTransfer = {
                getData: (type: string) =>
                    type === 'text/uri-list' ? '# comment\r\nhttps://example.com/files/GAME.ZIP?dl=1#top\r\n' : '',
                files: [],
            };
            window.dispatchEvent(urlDrop);
            await vi.waitFor(() => expect(extractSpy).toHaveBeenCalledTimes(1));
            expect(fetchMock).toHaveBeenCalledWith('https://example.com/files/GAME.ZIP?dl=1#top', expect.anything());
            expect(extractSpy).toHaveBeenLastCalledWith(expect.objectContaining({ filename: '/files/GAME.ZIP' }));

            // Reset extraction state and verify local File containing '#' is still accepted
            showDataError({ game, mountTargets, missing: ['WORLD.MAP'] });
            const hashFile = new File([new Uint8Array([1, 2])], 'my#archive.zip', { type: 'application/zip' });
            Object.defineProperty(hashFile, 'arrayBuffer', {
                value: async () => new Uint8Array([1, 2]).buffer,
            });
            const fileDrop = new Event('drop') as Event & { dataTransfer: unknown };
            fileDrop.dataTransfer = { getData: () => '', files: [hashFile] };
            window.dispatchEvent(fileDrop);
            await vi.waitFor(() => expect(extractSpy).toHaveBeenCalledTimes(2));
            expect(extractSpy).toHaveBeenLastCalledWith(expect.objectContaining({ filename: 'my#archive.zip' }));
        } finally {
            clearDataErrorListeners();
            extractSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('auto-start gesture listener skips Space/paused triggers and tears down via stopGestureResume()', async () => {
        const { mountTargets } = page();
        const audioManager = manager('suspended');
        let paused = false;
        const result = await waitForStart(
            options(audioManager, mountTargets, {
                autoStart: true,
                isPaused: () => paused,
            }),
        );
        expect(typeof result.stopGestureResume).toBe('function');

        // Space press in saver/autoStart mode must not race pause by resuming suspended context
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
        expect(audioManager.context.resume).not.toHaveBeenCalled();

        // While already paused, clicks do not unlock audio
        paused = true;
        window.dispatchEvent(new Event('pointerdown'));
        expect(audioManager.context.resume).not.toHaveBeenCalled();

        // Once stopped manually (e.g. return to title), subsequent interactions stay silent
        paused = false;
        result.stopGestureResume?.();
        window.dispatchEvent(new Event('pointerdown'));
        expect(audioManager.context.resume).not.toHaveBeenCalled();
    });

    it('cleans up start overlay visibility, title store state, and listeners when initial setup throws', async () => {
        for (const failurePoint of ['onOverlayChange', 'refreshLayout'] as const) {
            const { overlay, playButton, mountTargets } = page();
            const audioManager = manager('running');
            const overlays: BottleOverlayKind[] = [];
            let committedOverlay: BottleOverlayKind = 'none';
            const settings = { open: vi.fn(), refreshLayout: vi.fn() };
            const boom = new Error(`boom at ${failurePoint}`);

            if (failurePoint === 'refreshLayout') {
                settings.refreshLayout.mockImplementation(() => {
                    throw boom;
                });
            }

            await expect(
                waitForStart(
                    options(audioManager, mountTargets, {
                        settings,
                        onOverlayChange: (kind: BottleOverlayKind) => {
                            committedOverlay = kind;
                            overlays.push(kind);
                            if (failurePoint === 'onOverlayChange' && kind === 'title') throw boom;
                        },
                    }),
                ),
            ).rejects.toThrow(boom);

            expect(overlays).toEqual(['title', 'none']);
            expect(committedOverlay).toBe('none');
            expect(overlay.classList.contains('visible')).toBe(false);
            (mountTargets.startSettingsButton as HTMLElement).click();
            (mountTargets.startHelpButton as HTMLElement).click();
            playButton.click();
            expect(settings.open).not.toHaveBeenCalled();
            expect(mountTargets.startHelp?.classList.contains('visible')).toBe(false);
        }
    });

    it('restores default upload instruction text, color, and file picker on dismissDataError', async () => {
        document.body.innerHTML = `
            <canvas id="bg"></canvas>
            <canvas id="fg"></canvas>
            <div id="err-overlay">
                <div id="err-card">
                    <p id="err-detail"></p>
                    <div id="err-inst"><strong>Got the original files?</strong><br/>Drop ZIP or IMA<input id="err-picker" type="file" /></div>
                </div>
            </div>`;
        const inst = document.getElementById('err-inst')!;
        const filePicker = document.getElementById('err-picker') as HTMLInputElement;
        const mountTargets: BottleMountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
            dataErrorOverlay: document.getElementById('err-overlay'),
            dataErrorCard: document.getElementById('err-card'),
            dataErrorDetail: document.getElementById('err-detail'),
            dataErrorInstruction: inst,
            uploadInstruction: inst,
            filePicker,
        };
        const game = defineGamePackage({
            id: 'restore-inst-test',
            title: 'Restore Inst Test',
            version: '1.0',
            resources: { map: 'WORLD.MAP', archive: 'GAME.PAK', intro: 'INTRO.SCR', activity: 'BRIDGE.SCN' },
            background: {},
            audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
        });

        showDataError({ game, mountTargets, missing: ['WORLD.MAP'], detail: 'Missing game data' });

        const unsupportedDrop = new Event('drop') as Event & { dataTransfer: unknown };
        unsupportedDrop.dataTransfer = {
            getData: () => '',
            files: [new File([new Uint8Array([1, 2, 3])], 'notes.txt', { type: 'text/plain' })],
        };
        window.dispatchEvent(unsupportedDrop);

        await vi.waitFor(() => {
            expect(inst.textContent).toContain('Unsupported file');
        });
        expect(inst.style.color).not.toBe('');

        dismissDataError(mountTargets);

        expect(inst.textContent).toBe('Got the original files?Drop ZIP or IMA');
        expect(inst.style.color).toBe('');
        expect(inst.contains(filePicker)).toBe(true);
        expect(document.getElementById('err-overlay')!.classList.contains('visible')).toBe(false);
    });

    it('preserves a nested file picker inside a label without duplicating it across show/dismiss cycles', async () => {
        document.body.innerHTML = `
            <canvas id="bg"></canvas>
            <canvas id="fg"></canvas>
            <div id="err-overlay">
                <div id="err-card">
                    <p id="err-detail"></p>
                    <div id="err-inst"><label id="err-label" for="err-picker"><span>Choose</span><input id="err-picker" type="file" /><em>now</em></label></div>
                </div>
            </div>`;
        const inst = document.getElementById('err-inst')!;
        const label = document.getElementById('err-label')!;
        const filePicker = document.getElementById('err-picker') as HTMLInputElement;
        const spanEl = label.firstElementChild!;
        const emEl = label.lastElementChild!;
        const mountTargets: BottleMountTargets = {
            mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
            canvas: document.getElementById('fg') as HTMLCanvasElement,
            dataErrorOverlay: document.getElementById('err-overlay'),
            dataErrorCard: document.getElementById('err-card'),
            dataErrorDetail: document.getElementById('err-detail'),
            dataErrorInstruction: inst,
            uploadInstruction: inst,
            filePicker,
        };
        const game = defineGamePackage({
            id: 'nested-picker-test',
            title: 'Nested Picker Test',
            version: '1.0',
            resources: { map: 'WORLD.MAP', archive: 'GAME.PAK', intro: 'INTRO.SCR', activity: 'BRIDGE.SCN' },
            background: {},
            audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
        });

        for (let cycle = 0; cycle < 2; cycle += 1) {
            showDataError({ game, mountTargets, missing: ['WORLD.MAP'], detail: 'Missing game data' });
            expect(document.querySelectorAll('#err-picker')).toHaveLength(1);
            expect(document.getElementById('err-picker')).toBe(filePicker);
            expect(filePicker.parentElement).toBe(label);

            const unsupportedDrop = new Event('drop') as Event & { dataTransfer: unknown };
            unsupportedDrop.dataTransfer = {
                getData: () => '',
                files: [new File([new Uint8Array([1, 2, 3])], 'notes.txt', { type: 'text/plain' })],
            };
            window.dispatchEvent(unsupportedDrop);

            await vi.waitFor(() => {
                expect(inst.textContent).toContain('Unsupported file');
            });
            expect(inst.contains(filePicker)).toBe(true);
            expect(document.querySelectorAll('#err-picker')).toHaveLength(1);

            dismissDataError(mountTargets);
            expect(document.querySelectorAll('#err-picker')).toHaveLength(1);
            expect(document.getElementById('err-picker')).toBe(filePicker);
            expect(filePicker.parentElement).toBe(label);
            expect(Array.from(label.childNodes)).toEqual([spanEl, filePicker, emEl]);
        }
    });

    it('fails fast on first failed startup fetch, aborts and cancels peers, and keeps drop listeners active', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const extractSpy = vi.spyOn(extractorModule, 'extractArchiveToIndexedDB').mockResolvedValue({});
        try {
            document.body.innerHTML = `
                <canvas id="bg"></canvas>
                <canvas id="fg"></canvas>
                <div id="err-overlay">
                    <div id="err-card">
                        <p id="err-detail"></p>
                        <div id="err-inst">Drop archive<input id="err-picker" type="file" /></div>
                    </div>
                </div>`;
            const overlays: BottleOverlayKind[] = [];
            const cancelPakBody = vi.fn(async () => {});
            let audioSignal: AbortSignal | undefined;
            let resolveAudio!: (res: Response) => void;
            const audioPending = new Promise<Response>((resolve) => {
                resolveAudio = resolve;
            });

            vi.stubGlobal(
                'fetch',
                vi.fn((url: unknown, init?: RequestInit) => {
                    const href = String(url);
                    if (href.endsWith('GAME.PAK')) {
                        return Promise.resolve({
                            ok: true,
                            headers: new Headers(),
                            body: { locked: false, cancel: cancelPakBody },
                            arrayBuffer: vi.fn(async () => new ArrayBuffer(0)),
                        } as unknown as Response);
                    }
                    if (href.endsWith('WORLD.MAP')) {
                        return Promise.resolve({
                            ok: false,
                            status: 404,
                            headers: new Headers(),
                            body: null,
                        } as unknown as Response);
                    }
                    audioSignal = init?.signal ?? undefined;
                    return audioPending;
                }),
            );

            const game = defineGamePackage({
                id: 'fail-fast-fetch-test',
                title: 'Fail Fast Fetch Test',
                version: '1.0',
                resources: { map: 'WORLD.MAP', archive: 'GAME.PAK', intro: 'INTRO.SCR', activity: 'BRIDGE.SCN' },
                background: {},
                audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
            });

            const mountTargets: BottleMountTargets = {
                mainCanvas: document.getElementById('bg') as HTMLCanvasElement,
                canvas: document.getElementById('fg') as HTMLCanvasElement,
                dataErrorOverlay: document.getElementById('err-overlay'),
                dataErrorCard: document.getElementById('err-card'),
                dataErrorDetail: document.getElementById('err-detail'),
                dataErrorInstruction: document.getElementById('err-inst'),
                uploadInstruction: document.getElementById('err-inst'),
                filePicker: document.getElementById('err-picker') as HTMLInputElement,
            };

            const loaded = await loadBrowserPresentationResources({
                game,
                mountTargets,
                resetStorage: false,
                baseUrl: '/data-root/',
                onOverlayChange: (overlay) => overlays.push(overlay),
            });

            expect(loaded).toBeNull();
            expect(overlays).toEqual(['data-error']);
            expect(document.getElementById('err-overlay')!.classList.contains('visible')).toBe(true);
            expect(cancelPakBody).toHaveBeenCalledOnce();
            expect(audioSignal?.aborted).toBe(true);
            expect(errSpy).toHaveBeenCalledWith('[bottle-dgds:fail-fast-fetch-test]', 'WORLD.MAP', '');

            // Late settlement of the stalled peer after batch abort still cancels its body cleanly without throwing.
            const lateAudioCancel = vi.fn(async () => {});
            resolveAudio({
                ok: true,
                headers: new Headers(),
                body: { locked: false, cancel: lateAudioCancel },
            } as unknown as Response);
            await Promise.resolve();
            expect(lateAudioCancel).toHaveBeenCalledOnce();

            // Window import listeners stayed alive despite batch fetch abort.
            const zipFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'late.zip', {
                type: 'application/zip',
            });
            Object.defineProperty(zipFile, 'arrayBuffer', { value: async () => new Uint8Array([1, 2]).buffer });
            const dropEvent = new Event('drop') as Event & { dataTransfer: unknown };
            dropEvent.dataTransfer = { getData: () => '', files: [zipFile] };
            window.dispatchEvent(dropEvent);
            await vi.waitFor(() => expect(extractSpy).toHaveBeenCalledOnce());
        } finally {
            extractSpy.mockRestore();
            errSpy.mockRestore();
        }
    });
});
