import { describe, expect, it, vi } from 'vitest';
import { sceneFlowPreviewTitleState } from '../scene-flow-preview.ts';

describe('embedded scene preview clock context', () => {
    const setup = () => {
        const live = {
            data: { name: 'MISCGAG.ADS', scenes: [{ tagId: { id: 1 } }] },
            currentScene: 0,
            titleState: { storyDay: 2, tidePhase: 0, band: null, night: false },
        };
        const titleState = { storyDay: 2, tidePhase: 12, band: 'night', night: true };
        const sequenceTools = { preview: vi.fn(() => ({ titleState })) };
        return { live, sequenceTools, titleState, script: 'MISCGAG.ADS', gagTag: 1, storyDay: 2 };
    };

    it('does not reuse the daytime live sky when the same gag is browsed at Night', () => {
        const options = setup();
        expect(sceneFlowPreviewTitleState({ ...options, band: 'night' } as never)).toBe(options.titleState);
        expect(options.sequenceTools.preview).toHaveBeenCalledWith('MISCGAG.ADS', 1, { storyDay: 2, band: 'night' });
        expect(options.live.titleState.night).toBe(false);
    });

    it('reuses the live island in the same day and phase band', () => {
        const options = setup();
        const state = sceneFlowPreviewTitleState({ ...options, band: 'early' } as never);
        expect(state).toEqual({ ...options.live.titleState, band: 'early' });
        expect(options.live.titleState.band).toBeNull();
        expect(options.sequenceTools.preview).not.toHaveBeenCalled();
    });

    it('pins a reused Late day sky even when the configured local clock would show night', () => {
        const options = setup();
        options.live.titleState.tidePhase = 8; // 21:00 with the default 09:00 offset.
        const state = sceneFlowPreviewTitleState({ ...options, band: 'late' } as never);
        expect(state).toMatchObject({ band: 'late', night: false, tidePhase: 8 });
        expect(options.live.titleState.band).toBeNull();
        expect(options.sequenceTools.preview).not.toHaveBeenCalled();
    });

    it('does not reuse the same gag on a different browsing day', () => {
        const options = setup();
        sceneFlowPreviewTitleState({ ...options, storyDay: 3, band: 'early' } as never);
        expect(options.sequenceTools.preview).toHaveBeenCalledWith('MISCGAG.ADS', 1, { storyDay: 3, band: 'early' });
    });
});
