import { describe, expect, it } from 'vitest';
import { johnnyCastaway } from '../manifest.ts';
import { resolveJohnnyBackgroundState, type JohnnyTitleState } from '../title-state.ts';

describe('Johnny title state', () => {
    it('maps tide, raft, clouds and island layout onto the generic background render state', () => {
        const clouds = [{ frame: 15, x: 10, y: 20, flipX: true }];
        const presentationKey = {};
        const titleState: JohnnyTitleState = {
            islandLayoutId: 2,
            island: true,
            waves: false,
            lowTide: true,
            raft: 2,
            clouds,
            night: false,
            forceNight: false,
            band: 'morning',
            oceanIndex: 1,
            x: -12,
            y: 3,
            presentationKey,
            storyDay: 4,
        };
        expect(resolveJohnnyBackgroundState(titleState)).toEqual({
            layoutId: 2,
            showLayout: true,
            animatedLayers: false,
            variant: 'low',
            propFrame: 2,
            driftingSprites: clouds,
            night: false,
            forceNight: false,
            band: 'morning',
            oceanIndex: 1,
            x: -12,
            y: 3,
            presentationKey,
        });
    });

    it('defaults to high tide with the finished raft', () => {
        expect(resolveJohnnyBackgroundState({})).toMatchObject({ variant: 'high', propFrame: 4 });
    });

    it('is the manifest background resolver', () => {
        expect(johnnyCastaway.background.resolveState).toBe(resolveJohnnyBackgroundState);
    });
});
