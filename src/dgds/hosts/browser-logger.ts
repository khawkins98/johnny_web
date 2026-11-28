import { formatLogArg, getTimestamp } from '../scripting/log.ts';
import type { DgdsLogEntry, DgdsLogLevel } from '../scripting/log.ts';

export type BrowserLogLevel = DgdsLogLevel;

export interface BrowserLogEntry {
    readonly id: number;
    readonly timestamp: string;
    readonly level: BrowserLogLevel;
    readonly source: string;
    readonly message: string;
    readonly args: readonly unknown[];
}

export interface BrowserLogEmitOptions {
    level: BrowserLogLevel;
    source?: string;
    timestamp?: string;
    message?: string;
    args?: readonly unknown[];
    console?: boolean;
}

export type BrowserLogListener = (entry: BrowserLogEntry) => void;
export type BrowserLogClearListener = () => void;

export interface BrowserLoggerOptions {
    maxEntries?: number;
    forwardToConsole?: boolean;
}

export interface BrowserLogger {
    emit: (options: BrowserLogEmitOptions) => BrowserLogEntry;
    emitDgds: (entry: DgdsLogEntry) => BrowserLogEntry;
    log: (...args: unknown[]) => BrowserLogEntry;
    warn: (...args: unknown[]) => BrowserLogEntry;
    error: (...args: unknown[]) => BrowserLogEntry;
    debug: (...args: unknown[]) => BrowserLogEntry;
    getEntries: () => readonly BrowserLogEntry[];
    clear: () => void;
    subscribe: (listener: BrowserLogListener) => () => void;
    subscribeClear: (listener: BrowserLogClearListener) => () => void;
}

export type BrowserLogSource = Pick<BrowserLogger, 'getEntries' | 'subscribe'> &
    Partial<Pick<BrowserLogger, 'subscribeClear'>>;

const DEFAULT_MAX_ENTRIES = 500;

export const createBrowserLogger = ({
    maxEntries = DEFAULT_MAX_ENTRIES,
    forwardToConsole = true,
}: BrowserLoggerOptions = {}): BrowserLogger => {
    const capacity = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : DEFAULT_MAX_ENTRIES;
    const entries: BrowserLogEntry[] = [];
    const listeners = new Set<BrowserLogListener>();
    const clearListeners = new Set<BrowserLogClearListener>();
    let nextId = 1;

    const emit = (options: BrowserLogEmitOptions): BrowserLogEntry => {
        const args = options.args ?? (options.message !== undefined ? [options.message] : []);
        const frozenArgs = Object.freeze([...args]);
        const message = options.message ?? frozenArgs.map(formatLogArg).join(' ');
        const entry: BrowserLogEntry = Object.freeze({
            id: nextId++,
            timestamp: options.timestamp ?? getTimestamp(),
            level: options.level,
            source: options.source ?? 'host',
            message,
            args: frozenArgs,
        });

        if (capacity > 0) {
            entries.push(entry);
            if (entries.length > capacity) {
                entries.splice(0, entries.length - capacity);
            }
        }

        if (forwardToConsole && options.console !== false) {
            console[options.level](...frozenArgs);
        }

        for (const listener of [...listeners]) {
            try {
                listener(entry);
            } catch {
                // Subscriber errors must not propagate into callers.
            }
        }

        return entry;
    };

    const emitDgds = (entry: DgdsLogEntry): BrowserLogEntry =>
        emit({
            level: entry.level,
            source: entry.channel === 'dgds' ? 'dgds' : `dgds:${entry.channel}`,
            timestamp: entry.timestamp,
            message: entry.message,
            args: entry.args,
            // log.ts already writes directly to console.log; avoid double console output.
            console: false,
        });

    const clear = (): void => {
        entries.length = 0;
        for (const listener of [...clearListeners]) {
            try {
                listener();
            } catch {
                // Subscriber errors must not propagate into callers.
            }
        }
    };

    const subscribe = (listener: BrowserLogListener): (() => void) => {
        listeners.add(listener);
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            listeners.delete(listener);
        };
    };

    const subscribeClear = (listener: BrowserLogClearListener): (() => void) => {
        clearListeners.add(listener);
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            clearListeners.delete(listener);
        };
    };

    return Object.freeze({
        emit,
        emitDgds,
        log: (...args: unknown[]) => emit({ level: 'log', args }),
        warn: (...args: unknown[]) => emit({ level: 'warn', args }),
        error: (...args: unknown[]) => emit({ level: 'error', args }),
        debug: (...args: unknown[]) => emit({ level: 'debug', args }),
        getEntries: () => [...entries],
        clear,
        subscribe,
        subscribeClear,
    });
};

export const browserLogger = createBrowserLogger();
