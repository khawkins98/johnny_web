/**
 * log.ts — canonical dev-logging config + emitters.
 */

export type DgdsLogLevel = 'log' | 'warn' | 'error' | 'debug';
export type DgdsLogChannel = 'dgds' | 'verbose' | 'scene';

export interface DgdsLogEntry {
    readonly timestamp: string;
    readonly level: DgdsLogLevel;
    readonly channel: DgdsLogChannel;
    readonly message: string;
    readonly args: readonly unknown[];
}

export type DgdsLogSink = (entry: DgdsLogEntry) => void;

const config: { console: boolean; verbose: boolean; sink: DgdsLogSink | null } = {
    console: false,
    verbose: false,
    sink: null,
};

export interface LoggingOptions {
    console?: boolean;
    verbose?: boolean;
    sink?: DgdsLogSink | null;
}

/** Host hook: push the current diagnostics flags (and optional log sink) into the canonical logger. */
export const setLogging = ({ console: consoleEnabled, verbose, sink }: LoggingOptions = {}): void => {
    if (consoleEnabled !== undefined) config.console = Boolean(consoleEnabled);
    if (verbose !== undefined) config.verbose = Boolean(verbose);
    if (sink !== undefined) config.sink = sink;
};

export const isConsoleLogging = (): boolean => config.console;

export const getTimestamp = (): string => new Date().toISOString().substring(11, 23);

const safeStringifyFallback = (value: unknown): string => {
    try {
        return String(value);
    } catch {
        return typeof value === 'object' && value !== null ? '[unprintable object]' : '[unprintable value]';
    }
};

export const formatLogArg = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    if (typeof value === 'object' && value !== null) {
        try {
            return JSON.stringify(value) ?? safeStringifyFallback(value);
        } catch {
            return safeStringifyFallback(value);
        }
    }
    return safeStringifyFallback(value);
};

const emitEntry = (
    channel: DgdsLogChannel,
    timestamp: string,
    args: readonly unknown[],
    consoleArgs: readonly unknown[],
): void => {
    console.log(...consoleArgs);
    const sink = config.sink;
    if (!sink) return;
    try {
        sink(
            Object.freeze({
                timestamp,
                level: channel === 'verbose' ? 'debug' : 'log',
                channel,
                message: args.map(formatLogArg).join(' '),
                args: Object.freeze([...args]),
            }),
        );
    } catch {
        // Sink failures must never interrupt canonical DGDS execution.
    }
};

export const debugLog = (...args: unknown[]): void => {
    if (!config.console) return;
    const timestamp = getTimestamp();
    emitEntry('dgds', timestamp, args, [`[DGDS] [${timestamp}]`, ...args]);
};

export const verboseLog = (...args: unknown[]): void => {
    if (!config.verbose) return;
    const timestamp = getTimestamp();
    emitEntry('verbose', timestamp, args, [`[DGDS:V] [${timestamp}]`, ...args]);
};

export const emitSceneLog = (line: string, timestamp = getTimestamp()): void => {
    if (!config.console) return;
    emitEntry('scene', timestamp, [line], [line]);
};
