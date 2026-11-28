export interface BackgroundAnimationState {
    cloudElapsed: number;
    cloudX: number;
    cloudOriginX: number;
    cloudY: number;
    waveElapsed: number;
    waveFrame: number;
    waveTide?: string;
    waveCounters?: number[];
    waveStart?: number;
    waveStepClock?: number;
    waveRegions?: number[];
}

export interface BackgroundAnimationSource {
    cloudElapsed?: number;
    cloudX?: number;
    cloudY?: number;
    waveElapsed?: number;
    waveFrame?: number;
}

export interface StorageReader {
    getItem: (key: string) => string | null;
}

export interface BrowserPresentationPolicyOptions {
    storage?: StorageReader | null;
    now?: () => number;
    currentHour?: () => number;
    random?: () => number;
}

export interface BrowserPresentationPolicy {
    readonly now: () => number;
    readonly currentHour: () => number;
    readonly random: () => number;
    backgroundState: (source: object) => BackgroundAnimationState;
    setting: (key: string, fallback?: string | null) => string | null;
}

/** Browser-only settings, wall-time, and enhancement randomness. */
export const createBrowserPresentationPolicy = ({
    storage,
    now = () => Date.now(),
    currentHour = () => new Date().getHours(),
    random = Math.random,
}: BrowserPresentationPolicyOptions = {}): BrowserPresentationPolicy => {
    let resolvedStorage: StorageReader | null | undefined = storage;
    if (resolvedStorage === undefined) {
        try {
            resolvedStorage = globalThis.localStorage;
        } catch {
            resolvedStorage = null;
        }
    }
    const backgroundStates = new WeakMap<object, BackgroundAnimationState>();

    return {
        now,
        currentHour,
        random,

        backgroundState(source: object): BackgroundAnimationState {
            let state = backgroundStates.get(source);
            if (!state) {
                const src = source as BackgroundAnimationSource;
                state = {
                    cloudElapsed: src.cloudElapsed || 0,
                    cloudX: src.cloudX || 0,
                    cloudOriginX: src.cloudX || 0,
                    cloudY: src.cloudY || 0,
                    waveElapsed: src.waveElapsed || 0,
                    waveFrame: src.waveFrame || 0,
                };
                backgroundStates.set(source, state);
            }
            return state;
        },

        setting(key: string, fallback: string | null = null): string | null {
            try {
                return resolvedStorage?.getItem(key) ?? fallback;
            } catch {
                return fallback;
            }
        },
    };
};
