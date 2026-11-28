export type UIOverlayKind = 'none' | 'title' | 'data-error';
export type UIDialogKind = 'none' | 'settings' | 'timeline';
export type TvTabVisibility = 'shown' | 'hidden';

export interface JohnnyUISnapshot {
    readonly playing: boolean;
    readonly fullView: boolean;
    readonly tvTab: TvTabVisibility;
    readonly overlay: UIOverlayKind;
    readonly activeDialog: UIDialogKind;
}

export type JohnnyUIEventMap = {
    playing: boolean;
    fullView: boolean;
    tvTab: TvTabVisibility;
    overlay: UIOverlayKind;
    activeDialog: UIDialogKind;
    change: JohnnyUISnapshot;
};

export interface AppEventBus<TEvents extends object = JohnnyUIEventMap> {
    on<K extends keyof TEvents>(event: K, listener: (payload: TEvents[K]) => void): () => void;
    emit<K extends keyof TEvents>(event: K, payload: TEvents[K]): void;
    clear(): void;
}

export interface JohnnyUIState {
    getState(): JohnnyUISnapshot;
    setPlaying(playing: boolean): void;
    setFullView(fullView: boolean): void;
    setTvTab(tvTab: TvTabVisibility): void;
    setOverlay(overlay: UIOverlayKind): void;
    setActiveDialog(dialog: UIDialogKind): void;
    on<K extends keyof JohnnyUIEventMap>(event: K, listener: (payload: JohnnyUIEventMap[K]) => void): () => void;
    subscribe(listener: (state: JohnnyUISnapshot, previous: JohnnyUISnapshot) => void): () => void;
    reset(): void;
}

export function createAppEventBus<TEvents extends object = JohnnyUIEventMap>(): AppEventBus<TEvents> {
    const channels = new Map<keyof TEvents, Set<(payload: never) => void>>();

    return {
        on<K extends keyof TEvents>(event: K, listener: (payload: TEvents[K]) => void): () => void {
            let listeners = channels.get(event);
            if (!listeners) {
                listeners = new Set();
                channels.set(event, listeners);
            }
            const entry = listener as (payload: never) => void;
            listeners.add(entry);
            return () => {
                listeners.delete(entry);
            };
        },

        emit<K extends keyof TEvents>(event: K, payload: TEvents[K]): void {
            const listeners = channels.get(event);
            if (!listeners || listeners.size === 0) return;
            for (const listener of [...listeners]) {
                (listener as (payload: TEvents[K]) => void)(payload);
            }
        },

        clear(): void {
            channels.clear();
        },
    };
}

const DEFAULT_SNAPSHOT: JohnnyUISnapshot = Object.freeze({
    playing: false,
    fullView: false,
    tvTab: 'shown',
    overlay: 'none',
    activeDialog: 'none',
});

export function createJohnnyUIState(initial: Partial<JohnnyUISnapshot> = {}): JohnnyUIState {
    const bus = createAppEventBus<JohnnyUIEventMap>();
    const subscribers = new Set<(state: JohnnyUISnapshot, previous: JohnnyUISnapshot) => void>();

    let state: JohnnyUISnapshot = Object.freeze({
        playing: initial.playing ?? DEFAULT_SNAPSHOT.playing,
        fullView: initial.fullView ?? DEFAULT_SNAPSHOT.fullView,
        tvTab: initial.tvTab ?? DEFAULT_SNAPSHOT.tvTab,
        overlay: initial.overlay ?? DEFAULT_SNAPSHOT.overlay,
        activeDialog: initial.activeDialog ?? DEFAULT_SNAPSHOT.activeDialog,
    });

    const update = <K extends keyof JohnnyUISnapshot>(key: K, value: JohnnyUISnapshot[K]): void => {
        if (state[key] === value) return;
        const previous = state;
        state = Object.freeze({ ...state, [key]: value });
        bus.emit(key, value as JohnnyUIEventMap[K]);
        bus.emit('change', state);
        for (const listener of [...subscribers]) {
            listener(state, previous);
        }
    };

    return {
        getState: () => state,
        setPlaying: (playing) => update('playing', Boolean(playing)),
        setFullView: (fullView) => update('fullView', Boolean(fullView)),
        setTvTab: (tvTab) => update('tvTab', tvTab === 'hidden' ? 'hidden' : 'shown'),
        setOverlay: (overlay) => update('overlay', overlay),
        setActiveDialog: (dialog) => update('activeDialog', dialog),
        on: (event, listener) => bus.on(event, listener),
        subscribe: (listener) => {
            subscribers.add(listener);
            return () => {
                subscribers.delete(listener);
            };
        },
        reset: () => {
            state = DEFAULT_SNAPSHOT;
            bus.clear();
            subscribers.clear();
        },
    };
}
