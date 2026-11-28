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
});
