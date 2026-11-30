import { describe, expect, it, vi } from 'vitest';
import { createAudioManager } from '../hosts/browser-audio-manager.ts';
import type { AudioContextLike } from '../hosts/browser-audio-manager.ts';

describe('audio manager', () => {
    it('controls all sound through a persistent master gain', () => {
        const masterGain = {
            gain: { setValueAtTime: vi.fn() },
            connect: vi.fn(),
        };
        const sourceGain = {
            gain: { setValueAtTime: vi.fn() },
            connect: vi.fn(),
        };
        const context: AudioContextLike = {
            currentTime: 12,
            suspend: vi.fn(),
            resume: vi.fn(),
            destination: { name: 'speakers' },
            createGain: vi.fn().mockReturnValueOnce(masterGain).mockReturnValueOnce(sourceGain),
            createBiquadFilter: () => ({ connect: vi.fn(), type: '' }),
        };

        const manager = createAudioManager({
            context,
            soundFxVolume: 0.5,
            enabled: false,
            sampleCatalog: {
                archive: 'TEST.SCR',
                sampleOffsets: [-1],
            },
        });

        expect(masterGain.connect).toHaveBeenCalledWith(context.destination);
        expect(masterGain.gain.setValueAtTime).toHaveBeenLastCalledWith(0, 12);
        expect(manager.enabled).toBe(false);

        manager.setEnabled(true);
        expect(masterGain.gain.setValueAtTime).toHaveBeenLastCalledWith(1, 12);
        expect(manager.enabled).toBe(true);

        manager.setPaused(true);
        expect(context.suspend).toHaveBeenCalledOnce();
        manager.setPaused(false);
        expect(context.resume).toHaveBeenCalledOnce();
        expect(manager.enabled).toBe(true);

        const sound = manager.getSoundFxSource();
        sound.isPlaying = true;
        manager.stopAll();
        expect(sound.isPlaying).toBe(false);

        expect(() => manager.getSoundFxSource().load(999, vi.fn())).not.toThrow();
    });

    it('requires title-specific sample metadata to be injected', () => {
        expect(() => createAudioManager({ context: {} as AudioContextLike } as never)).toThrow('sampleCatalog');
    });

    it('catches decodeAudioData Promise rejections even when errorCallback is not invoked', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const masterGain = { gain: { setValueAtTime: vi.fn() }, connect: vi.fn() };
        const sourceGain = { gain: { setValueAtTime: vi.fn() }, connect: vi.fn() };
        const bufferSource = {
            buffer: null,
            onended: null,
            start: vi.fn(),
            stop: vi.fn(),
            connect: vi.fn(),
        };
        const context: AudioContextLike = {
            currentTime: 0,
            destination: {},
            createGain: vi.fn().mockReturnValueOnce(masterGain).mockReturnValueOnce(sourceGain),
            createBiquadFilter: () => ({ connect: vi.fn(), type: '' }),
            createBufferSource: () => bufferSource,
            decodeAudioData: vi.fn(() => Promise.reject(new Error('decode failed'))),
        };

        const archiveBuffer = new ArrayBuffer(32);
        new DataView(archiveBuffer).setInt32(4, 12, true);

        const manager = createAudioManager({
            context,
            archiveBuffer,
            sampleCatalog: {
                archive: 'TEST.SCR',
                sampleOffsets: [0],
            },
        });

        expect(() => manager.getSoundFxSource().load(0)).not.toThrow();
        await Promise.resolve();
        await Promise.resolve();
        expect(errSpy).toHaveBeenCalled();
        errSpy.mockRestore();
    });

    it('guards out-of-bounds sampleOffset and chunk sizes without throwing RangeError', () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const decodeAudioData = vi.fn();
        const makeContext = (): AudioContextLike => {
            const masterGain = { gain: { setValueAtTime: vi.fn() }, connect: vi.fn() };
            const sourceGain = { gain: { setValueAtTime: vi.fn() }, connect: vi.fn() };
            return {
                currentTime: 0,
                destination: {},
                createGain: vi.fn().mockReturnValueOnce(masterGain).mockReturnValueOnce(sourceGain),
                createBiquadFilter: () => ({ connect: vi.fn(), type: '' }),
                createBufferSource: () => ({
                    buffer: null,
                    onended: null,
                    start: vi.fn(),
                    stop: vi.fn(),
                    connect: vi.fn(),
                }),
                decodeAudioData,
            };
        };

        // Case 1: archiveBuffer shorter than sampleOffset + 8
        const shortManager = createAudioManager({
            context: makeContext(),
            archiveBuffer: new ArrayBuffer(10),
            sampleCatalog: { archive: 'TEST.SCR', sampleOffsets: [8, -2] },
        });
        expect(() => shortManager.getSoundFxSource().load(0)).not.toThrow();
        expect(() => shortManager.getSoundFxSource().load(1)).not.toThrow();
        expect(decodeAudioData).not.toHaveBeenCalled();

        // Case 2: RIFF chunk size exceeds archiveBuffer.byteLength
        const badChunkBuf = new ArrayBuffer(16);
        new DataView(badChunkBuf).setInt32(4, 1024, true);
        const badChunkManager = createAudioManager({
            context: makeContext(),
            archiveBuffer: badChunkBuf,
            sampleCatalog: { archive: 'TEST.SCR', sampleOffsets: [0] },
        });
        expect(() => badChunkManager.getSoundFxSource().load(0)).not.toThrow();
        expect(decodeAudioData).not.toHaveBeenCalled();
        expect(errSpy).toHaveBeenCalledTimes(3);
        errSpy.mockRestore();
    });
});
