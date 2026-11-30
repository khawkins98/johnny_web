import type { ResourceProvider } from '../resource-provider.ts';
import type { LoadedResource } from '../resource.ts';
import type { LoadedBmpResource } from '../resources/bmp.ts';
import type { LoadedScrResource } from '../resources/scr.ts';

interface BackgroundAssetSpec {
    readonly name: string;
    readonly stateKey: string;
}

export interface BackgroundProfile {
    readonly oceans?: readonly string[];
    readonly screens?: Readonly<Record<string, number>>;
    readonly assets?: readonly BackgroundAssetSpec[];
}

export interface BackgroundResourceStateLike {
    resourceProvider: ResourceProvider;
    random: () => number;
    game?: {
        background?: BackgroundProfile;
    } | null;
    bkgOcean: LoadedResource[];
    bkgScreen: LoadedResource | null;
    bkgRes?: LoadedBmpResource | null;
    bkgRaft?: LoadedBmpResource | null;
    backgroundId?: number;
    isNightMode?: boolean;
    dayOceanIndex?: number;
    [key: string]: unknown;
}

const loadNamedEntry = (state: BackgroundResourceStateLike, name: string): LoadedResource | undefined =>
    state.resourceProvider.resolve(name);

export const selectOceanIndex = (
    state: Pick<BackgroundResourceStateLike, 'game' | 'random'>,
    isNight: boolean,
): number => {
    const oceans = state.game?.background?.oceans || [];
    if (oceans.length === 0) return -1;
    const nightIndex = oceans.length - 1;
    const dayCount = Math.max(1, nightIndex);
    return isNight ? nightIndex : Math.floor(state.random() * dayCount);
};

const loadBackgroundAssets = (state: BackgroundResourceStateLike): void => {
    const profile = state.game?.background;
    if (!profile) return;
    for (const asset of profile.assets || []) {
        if (!state[asset.stateKey]) {
            state[asset.stateKey] = loadNamedEntry(state, asset.name) ?? null;
        }
    }
};

export const loadOcean = (state: BackgroundResourceStateLike): void => {
    const profile = state.game?.background;
    if (!profile) return;
    if (state.bkgOcean.length === 0) {
        for (const name of profile.oceans || []) {
            const resource = loadNamedEntry(state, name);
            if (resource !== undefined) state.bkgOcean.push(resource);
        }
    }

    let index: number;
    if (state.isNightMode === true) {
        index = selectOceanIndex(state, true);
    } else {
        index = selectOceanIndex(state, false);
        state.dayOceanIndex = index;
    }
    if (index >= 0) {
        const selected = state.bkgOcean[index];
        if (selected !== undefined) {
            state.bkgScreen = selected as LoadedScrResource | LoadedResource;
        }
    }
};

export const loadScreen = (state: BackgroundResourceStateLike, name: string): void => {
    const profile = state.game?.background;
    state.backgroundId = profile?.screens?.[name];

    if (!state.bkgScreen) {
        state.bkgScreen = loadNamedEntry(state, name) ?? null;
    }
    if (state.backgroundId) {
        loadBackgroundAssets(state);
        loadOcean(state);
    }
};
