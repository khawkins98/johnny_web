/**
 * Johnny Castaway title state: the island, tide, raft, cloud and story fields
 * a Johnny host selection carries on top of the generic DGDS title state.
 *
 * DGDS never reads these fields directly. The manifest's background profile
 * maps them onto the generic `BackgroundRenderState` through
 * `resolveJohnnyBackgroundState`.
 */
import type {
    BackgroundRenderState,
    DgdsDriftingSpriteDescriptor,
    DgdsTitleState,
} from '../../dgds/scripting/runtime.ts';

export type JohnnyCloudDescriptor = DgdsDriftingSpriteDescriptor;

export interface JohnnyTitleState extends DgdsTitleState {
    storyDay?: number;
    tidePhase?: number;
    lowTide?: boolean;
    forceHighTide?: boolean;
    island?: boolean;
    islandLayoutId?: number;
    raft?: number;
    clouds?: readonly JohnnyCloudDescriptor[];
    waves?: boolean;
    startTime?: number;
    holidayAllowed?: boolean;
}

/** The raft frame drawn when a selection does not name one (fully built). */
const DEFAULT_RAFT_FRAME = 4;

/** Map Johnny title-state fields onto the generic background renderer input. */
export const resolveJohnnyBackgroundState = (titleState: DgdsTitleState): BackgroundRenderState => {
    const state = titleState as JohnnyTitleState;
    return {
        layoutId: state.islandLayoutId,
        showLayout: state.island,
        animatedLayers: state.waves,
        variant: state.lowTide ? 'low' : 'high',
        propFrame: state.raft ?? DEFAULT_RAFT_FRAME,
        driftingSprites: state.clouds,
        night: state.night,
        forceNight: state.forceNight,
        band: state.band,
        oceanIndex: state.oceanIndex,
        x: state.x,
        y: state.y,
        presentationKey: state.presentationKey,
    };
};
