export interface PlaybackSnapshot {
    paused: boolean;
    rate: number;
}

export type PlaybackListener = (snapshot: PlaybackSnapshot) => void;

export interface PlaybackControl {
    readonly paused: boolean;
    readonly rate: number;
    setPaused: (value: boolean) => void;
    setRate: (value: number) => void;
    reset: () => void;
    subscribe: (listener: PlaybackListener) => () => void;
    wait: (milliseconds: number, options?: { signal?: AbortSignal | null }) => Promise<boolean>;
}

/** Session-level browser controls shared by ADS, walks, poses and wipes. No script state. */
export function createPlaybackControl({ now = () => performance.now() }: { now?: () => number } = {}): PlaybackControl {
    let paused = false;
    let rate = 1;
    const listeners = new Set<PlaybackListener>();
    const notify = () => {
        for (const listener of listeners) listener({ paused, rate });
    };
    const control: PlaybackControl = {
        get paused() {
            return paused;
        },
        get rate() {
            return rate;
        },
        setPaused(value: boolean) {
            if (paused !== Boolean(value)) {
                paused = Boolean(value);
                notify();
            }
        },
        setRate(value: number) {
            if (!Number.isFinite(value)) return;
            const next = Math.max(0.25, Math.min(4, value));
            if (rate !== next) {
                rate = next;
                notify();
            }
        },
        reset() {
            paused = false;
            rate = 1;
            notify();
        },
        subscribe(listener: PlaybackListener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        wait(milliseconds: number, { signal }: { signal?: AbortSignal | null } = {}) {
            return new Promise<boolean>((resolve) => {
                if (signal?.aborted) return resolve(false);
                let remaining = milliseconds;
                let timer: ReturnType<typeof setTimeout> | null = null;
                let previous = now();
                let previousPaused = paused;
                let previousRate = rate;
                let done = false;
                const finish = (completed: boolean) => {
                    if (done) return;
                    done = true;
                    if (timer !== null) clearTimeout(timer);
                    unsubscribe();
                    signal?.removeEventListener('abort', abort);
                    resolve(completed);
                };
                const update = () => {
                    if (timer !== null) clearTimeout(timer);
                    const time = now();
                    if (!previousPaused) remaining -= Math.max(0, time - previous) * previousRate;
                    previous = time;
                    previousPaused = paused;
                    previousRate = rate;
                    if (!paused) timer = setTimeout(() => finish(true), Math.max(0, remaining) / rate);
                };
                const abort = () => finish(false);
                const unsubscribe = control.subscribe(update);
                signal?.addEventListener('abort', abort, { once: true });
                update();
            });
        },
    };
    return control;
}

export const browserPlayback = createPlaybackControl();
