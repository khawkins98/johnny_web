/**
 * log.ts — canonical dev-logging config + emitters.
 */

const config = { console: false, verbose: false };

export interface LoggingOptions {
    console?: boolean;
    verbose?: boolean;
}

/** Host hook: push the current diagnostics flags into the canonical logger. */
export const setLogging = ({ console: consoleEnabled, verbose }: LoggingOptions = {}): void => {
    if (consoleEnabled !== undefined) config.console = Boolean(consoleEnabled);
    if (verbose !== undefined) config.verbose = Boolean(verbose);
};

export const isConsoleLogging = (): boolean => config.console;
export const isVerboseLogging = (): boolean => config.verbose;

export const getTimestamp = (): string => new Date().toISOString().substring(11, 23);

export const debugLog = (...args: unknown[]): void => {
    if (config.console) console.log(`[DGDS] [${getTimestamp()}]`, ...args);
};

export const verboseLog = (...args: unknown[]): void => {
    if (config.verbose) console.log(`[DGDS:V] [${getTimestamp()}]`, ...args);
};
