export type DiagnosticsMode = 'off' | 'on' | 'verbose';

export interface DiagnosticsSnapshot {
    readonly mode: DiagnosticsMode;
    readonly enabled: boolean;
    readonly ui: boolean;
    readonly console: boolean;
    readonly verbose: boolean;
    readonly trace: boolean;
}

export type DiagnosticsChangeListener = (current: DiagnosticsSnapshot, previous: DiagnosticsSnapshot) => void;
export type DiagnosticsEventListener = (type: string, data: Record<string, unknown>) => void;

export interface DiagnosticsController {
    readonly mode: DiagnosticsMode;
    readonly enabled: boolean;
    readonly ui: boolean;
    readonly console: boolean;
    readonly verbose: boolean;
    readonly trace: boolean;
    snapshot: () => DiagnosticsSnapshot;
    setMode: (mode: DiagnosticsMode) => DiagnosticsSnapshot;
    subscribe: (listener: DiagnosticsChangeListener) => () => void;
    record: (type: string, data?: Record<string, unknown>) => void;
    subscribeEvents: (listener: DiagnosticsEventListener) => () => void;
}

const MODES = new Set<string>(['off', 'on', 'verbose']);

const modeState = (mode: DiagnosticsMode): DiagnosticsSnapshot =>
    Object.freeze({
        mode,
        enabled: mode !== 'off',
        ui: mode !== 'off',
        console: mode !== 'off',
        verbose: mode === 'verbose',
        trace: mode !== 'off',
    });

export const parseDiagnostics = (search = ''): DiagnosticsSnapshot => {
    const params = new URLSearchParams(search);
    if (params.has('trace') && !params.has('debug')) return modeState('on');
    if (!params.has('debug')) return modeState('off');
    const requested = params.get('debug') || 'on';
    if (requested === 'verbose' || requested === 'all') return modeState('verbose');
    return modeState('on');
};

export const createDiagnosticsController = (initial: DiagnosticsSnapshot = modeState('off')): DiagnosticsController => {
    let current = initial;
    const listeners = new Set<DiagnosticsChangeListener>();
    const eventListeners = new Set<DiagnosticsEventListener>();
    const controller: DiagnosticsController = {
        get mode() {
            return current.mode;
        },
        get enabled() {
            return current.enabled;
        },
        get ui() {
            return current.ui;
        },
        get console() {
            return current.console;
        },
        get verbose() {
            return current.verbose;
        },
        get trace() {
            return current.trace;
        },
        snapshot: () => current,
        setMode(mode: DiagnosticsMode) {
            if (!MODES.has(mode)) throw new RangeError(`Unknown diagnostics mode: ${mode}`);
            if (mode === current.mode) return current;
            const previous = current;
            current = modeState(mode);
            listeners.forEach((listener) => listener(current, previous));
            return current;
        },
        subscribe(listener: DiagnosticsChangeListener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        record(type: string, data: Record<string, unknown> = {}) {
            if (current.trace) eventListeners.forEach((listener) => listener(type, data));
        },
        subscribeEvents(listener: DiagnosticsEventListener) {
            eventListeners.add(listener);
            return () => {
                eventListeners.delete(listener);
            };
        },
    };
    return controller;
};
