import { describe, expect, it, vi } from 'vitest';
import { consumeBrowserAudio } from '../browser-audio.ts';
import type { BrowserAudioManagerLike } from '../browser-audio.ts';
import type { AudioOperation } from '../../scripting/audio-operation.ts';

const operation: AudioOperation = Object.freeze({
    type: 'play-sample',
    sample: 6,
    tick: 824,
    sceneIdx: 5,
    tagId: 19,
});

describe('browser audio host adapter', () => {
    it('plays emitted samples and records host playback separately', () => {
        const record = vi.fn();
        const play = vi.fn();
        const load = vi.fn((_sample: number, callback: () => void) => callback());
        const audioManager: BrowserAudioManagerLike = {
            enabled: true,
            context: { state: 'running' },
            getSoundFxSource: () => ({ load, play }),
        };

        consumeBrowserAudio([operation], {
            audioManager,
            trace: { record },
        });

        expect(load).toHaveBeenCalledWith(6, expect.any(Function));
        expect(play).toHaveBeenCalledOnce();
        expect(record).toHaveBeenCalledWith('audio-sample', {
            tick: 824,
            sceneIdx: 5,
            tagId: 19,
            action: 'started',
            sample: 6,
            enabled: true,
            contextState: 'running',
        });
    });

    it('records an unavailable host without blocking the machine', () => {
        const record = vi.fn();

        expect(() =>
            consumeBrowserAudio([operation], {
                audioManager: null,
                trace: { record },
            }),
        ).not.toThrow();
        expect(record).toHaveBeenCalledWith(
            'audio-sample',
            expect.objectContaining({
                action: 'unavailable',
                sample: 6,
            }),
        );
    });

    it('resumes a suspended context as a host concern', () => {
        const resume = vi.fn();
        const audioManager: BrowserAudioManagerLike = {
            context: { state: 'suspended', resume },
            getSoundFxSource: () => ({ load: vi.fn(), play: vi.fn() }),
        };

        consumeBrowserAudio([operation], { audioManager });

        expect(resume).toHaveBeenCalledOnce();
    });

    it('swallows rejected AudioContext.resume() promises without unhandled rejections', async () => {
        const resume = vi.fn(() => Promise.reject(new Error('NotAllowedError')));
        const audioManager: BrowserAudioManagerLike = {
            context: { state: 'suspended', resume },
            getSoundFxSource: () => ({ load: vi.fn(), play: vi.fn() }),
        };

        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        try {
            consumeBrowserAudio([operation], { audioManager });
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(resume).toHaveBeenCalledOnce();
            expect(unhandled).toEqual([]);
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
    });
});
