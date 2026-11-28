import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatLogArg, setLogging } from '../../scripting/log.ts';
import { debugLog, sceneLog, verboseLog } from '../../scripting/scripting-log.ts';
import { createBrowserLogger, type BrowserLogEntry } from '../browser-logger.ts';

describe('browserLogger', () => {
    afterEach(() => {
        setLogging({ console: false, verbose: false, sink: null });
        vi.restoreAllMocks();
    });

    it('records entries with monotonic IDs, timestamps, levels, and snapshot copies', () => {
        const logger = createBrowserLogger({ forwardToConsole: false });
        const first = logger.log('hello', 42);
        const second = logger.warn('caution');
        const third = logger.error('boom');
        const fourth = logger.debug('trace');

        expect(first.id).toBe(1);
        expect(second.id).toBe(2);
        expect(third.id).toBe(3);
        expect(fourth.id).toBe(4);
        expect(first.level).toBe('log');
        expect(second.level).toBe('warn');
        expect(third.level).toBe('error');
        expect(fourth.level).toBe('debug');
        expect(first.source).toBe('host');
        expect(first.message).toBe('hello 42');
        expect(first.timestamp).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
        expect(Object.isFrozen(first)).toBe(true);
        expect(Object.isFrozen(first.args)).toBe(true);

        const snapshot = logger.getEntries() as BrowserLogEntry[];
        expect(snapshot).toHaveLength(4);
        snapshot.pop();
        expect(logger.getEntries()).toHaveLength(4);
    });

    it('safely formats Error, null, undefined, objects, and circular values', () => {
        const logger = createBrowserLogger({ forwardToConsole: false });
        const circular: { self?: unknown } = {};
        circular.self = circular;

        const entry = logger.warn(new Error('disk full'), null, undefined, { ok: true }, circular);
        expect(entry.message).toContain('Error: disk full');
        expect(entry.message).toContain('null');
        expect(entry.message).toContain('undefined');
        expect(entry.message).toContain('{"ok":true}');
        expect(entry.message).toContain('[object Object]');
    });

    it('never throws when formatting circular Object.create(null), BigInt null-prototype objects, or throwing toJSON/toString objects', () => {
        const logger = createBrowserLogger({ forwardToConsole: false });

        const circularNullProto = Object.create(null) as { self?: unknown };
        circularNullProto.self = circularNullProto;

        const bigIntNullProto = Object.create(null) as { count?: bigint };
        bigIntNullProto.count = 9007199254740993n;

        const poisonObject = {
            toJSON() {
                throw new Error('no json');
            },
            toString() {
                throw new Error('no string');
            },
        };

        const unprintableFn = Object.assign(() => {}, {
            toString() {
                throw new Error('no fn string');
            },
        });

        expect(formatLogArg(circularNullProto)).toBe('[unprintable object]');
        expect(formatLogArg(bigIntNullProto)).toBe('[unprintable object]');
        expect(formatLogArg(poisonObject)).toBe('[unprintable object]');
        expect(formatLogArg(unprintableFn)).toBe('[unprintable value]');

        const entry = logger.warn(circularNullProto, bigIntNullProto, poisonObject, unprintableFn);
        expect(entry.message).toBe(
            '[unprintable object] [unprintable object] [unprintable object] [unprintable value]',
        );
    });

    it('enforces bounded FIFO capacity and handles zero capacity', () => {
        const logger = createBrowserLogger({ maxEntries: 3, forwardToConsole: false });
        logger.log('one');
        logger.log('two');
        logger.log('three');
        logger.log('four');

        expect(logger.getEntries().map((e) => e.message)).toEqual(['two', 'three', 'four']);

        const zeroLogger = createBrowserLogger({ maxEntries: 0, forwardToConsole: false });
        const emitted = zeroLogger.log('ephemeral');
        expect(emitted.message).toBe('ephemeral');
        expect(zeroLogger.getEntries()).toEqual([]);
    });

    it('isolates subscriber errors, supports idempotent unsubscribe, and notifies clear listeners', () => {
        const logger = createBrowserLogger({ forwardToConsole: false });
        const received: string[] = [];
        const cleared = vi.fn();

        const unsubBad = logger.subscribe(() => {
            throw new Error('listener boom');
        });
        const unsubGood = logger.subscribe((entry) => {
            received.push(entry.message);
        });
        const unsubBadClear = logger.subscribeClear(() => {
            throw new Error('clear boom');
        });
        const unsubGoodClear = logger.subscribeClear(cleared);

        logger.log('first');
        expect(received).toEqual(['first']);

        unsubGood();
        unsubGood(); // idempotent
        logger.log('second');
        expect(received).toEqual(['first']);

        logger.clear();
        expect(logger.getEntries()).toEqual([]);
        expect(cleared).toHaveBeenCalledOnce();

        unsubBad();
        unsubBadClear();
        unsubGoodClear();
        unsubGoodClear(); // idempotent
        logger.clear();
        expect(cleared).toHaveBeenCalledOnce();
    });

    it('forwards to console without mutating console methods and suppresses console output for emitDgds', () => {
        const origLog = console.log;
        const origWarn = console.warn;
        const origError = console.error;
        const origDebug = console.debug;

        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

        const logger = createBrowserLogger({ forwardToConsole: true });
        logger.log('a', 1);
        logger.warn('b');
        logger.error('c');
        logger.debug('d');

        expect(logSpy).toHaveBeenCalledWith('a', 1);
        expect(warnSpy).toHaveBeenCalledWith('b');
        expect(errorSpy).toHaveBeenCalledWith('c');
        expect(debugSpy).toHaveBeenCalledWith('d');

        logger.emitDgds({
            timestamp: '12:00:00.000',
            level: 'log',
            channel: 'dgds',
            message: 'from sink',
            args: ['from sink'],
        });
        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(logger.getEntries().at(-1)).toMatchObject({
            source: 'dgds',
            message: 'from sink',
            timestamp: '12:00:00.000',
        });

        logSpy.mockRestore();
        warnSpy.mockRestore();
        errorSpy.mockRestore();
        debugSpy.mockRestore();

        expect(console.log).toBe(origLog);
        expect(console.warn).toBe(origWarn);
        expect(console.error).toBe(origError);
        expect(console.debug).toBe(origDebug);
    });

    it('receives debugLog, verboseLog, and sceneLog via canonical setLogging sink without double console logging', () => {
        const logger = createBrowserLogger({ forwardToConsole: true });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

        setLogging({
            console: true,
            verbose: true,
            sink: (entry) => logger.emitDgds(entry),
        });

        debugLog('runtime ready', { tick: 1 });
        verboseLog('sprite draw', 5);
        sceneLog({ gagId: 7, runs: 2 }, 'START', '1:2');

        // Preserves sink when sink is omitted in subsequent setLogging updates
        setLogging({ console: true, verbose: false });
        debugLog('after flag update');

        expect(logSpy).toHaveBeenCalledTimes(4);
        const entries = logger.getEntries();
        expect(entries).toHaveLength(4);
        expect(entries[0]).toMatchObject({ level: 'log', source: 'dgds', message: 'runtime ready {"tick":1}' });
        expect(entries[1]).toMatchObject({ level: 'debug', source: 'dgds:verbose', message: 'sprite draw 5' });
        expect(entries[2]).toMatchObject({ level: 'log', source: 'dgds:scene' });
        expect(entries[2]!.message).toContain('[Gag 7 ]');
        expect(entries[3]).toMatchObject({ level: 'log', source: 'dgds', message: 'after flag update' });
    });
});
