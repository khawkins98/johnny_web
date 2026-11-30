import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getDB,
    IdbResetBlockedError,
    IdbResetFailedError,
    loadFile,
    loadFiles,
    resolvePackageDbName,
    saveFile,
    saveFiles,
} from '../idb.ts';
import { defineGamePackage } from '../game-package.ts';
import { johnnyCastaway } from '../../games/johnny/manifest.ts';

interface FakeIdbHarness {
    events: string[];
    txEvents: string[];
    storeData: Map<string, ArrayBuffer | ArrayBufferView>;
    storesByDbName: Map<string, Map<string, ArrayBuffer | ArrayBufferView>>;
    closeCalls: number[];
    handles: Map<number, FakeDbHandle>;
    lastTx: FakeTransaction | null;
    deferTxCompletion: boolean;
    abortThrows: Error | null;
    blockNextDelete: boolean;
    failNextDelete: Error | null;
    install: () => void;
}

interface FakeTransaction {
    error: Error | null;
    oncomplete?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    abort: () => void;
    objectStore: () => {
        put: (value: ArrayBuffer | ArrayBufferView, key: string) => FakeRequest<void>;
        get: (key: string) => FakeRequest<ArrayBuffer | undefined>;
    };
}

interface FakeRequest<T> {
    result: T;
    error: Error | null;
    onsuccess?: () => void;
    onerror?: () => void;
    onblocked?: () => void;
    onupgradeneeded?: (e: { target: { result: unknown } }) => void;
}

interface FakeDbHandle {
    objectStoreNames: { contains: () => boolean };
    createObjectStore: ReturnType<typeof vi.fn>;
    onclose: ((ev: Event) => void) | null;
    onversionchange: ((ev: Event) => void) | null;
    close: () => void;
    transaction: (storeNames?: string | string[], mode?: IDBTransactionMode) => FakeTransaction;
}

const isDetachedBuffer = (value: ArrayBuffer | ArrayBufferView): boolean => {
    const buffer = value instanceof ArrayBuffer ? value : value.buffer;
    return buffer instanceof ArrayBuffer && buffer.detached;
};

const createFakeIndexedDB = (): FakeIdbHarness => {
    const events: string[] = [];
    const txEvents: string[] = [];
    const storesByDbName = new Map<string, Map<string, ArrayBuffer | ArrayBufferView>>();
    const getStore = (dbName: string): Map<string, ArrayBuffer | ArrayBufferView> => {
        let map = storesByDbName.get(dbName);
        if (!map) {
            map = new Map();
            storesByDbName.set(dbName, map);
        }
        return map;
    };
    const closeCalls: number[] = [];
    const handles = new Map<number, FakeDbHandle>();
    let handleCounter = 0;

    const makeRequest = <T>(run: (req: FakeRequest<T>) => void) => {
        const req: FakeRequest<T> = {
            result: undefined as T,
            error: null,
        };
        queueMicrotask(() => run(req));
        return req;
    };

    const harness: FakeIdbHarness = {
        events,
        txEvents,
        storeData: getStore('BottleDGDS'),
        storesByDbName,
        closeCalls,
        handles,
        lastTx: null,
        deferTxCompletion: false,
        abortThrows: null,
        blockNextDelete: false,
        failNextDelete: null,
        install() {
            const fakeDb = (id: number, dbName: string): FakeDbHandle => {
                const dbStore = getStore(dbName);
                const db: FakeDbHandle = {
                    objectStoreNames: { contains: () => true },
                    createObjectStore: vi.fn(),
                    onclose: null,
                    onversionchange: null,
                    close: () => {
                        closeCalls.push(id);
                        events.push(`close:${id}`);
                    },
                    transaction: (_storeNames, mode = 'readwrite') => {
                        const snapshot = new Map(dbStore);
                        let aborted = false;
                        let pendingRequests = 0;
                        txEvents.push(`tx:${mode}`);
                        const finishRequest = () => {
                            pendingRequests--;
                            if (pendingRequests === 0 && !harness.deferTxCompletion && !aborted) {
                                queueMicrotask(() => {
                                    if (!aborted) tx.oncomplete?.();
                                });
                            }
                        };
                        const tx: FakeTransaction = {
                            error: null,
                            abort: () => {
                                if (harness.abortThrows) throw harness.abortThrows;
                                if (aborted) return;
                                aborted = true;
                                dbStore.clear();
                                for (const [k, v] of snapshot) dbStore.set(k, v);
                                events.push('tx:abort');
                                queueMicrotask(() => tx.onabort?.());
                            },
                            objectStore: () => ({
                                put: (value: ArrayBuffer | ArrayBufferView, key: string) => {
                                    if (isDetachedBuffer(value)) {
                                        throw new DOMException('ArrayBuffer is detached', 'DataCloneError');
                                    }
                                    pendingRequests++;
                                    return makeRequest<void>((req) => {
                                        if (aborted) return;
                                        dbStore.set(key, value);
                                        req.onsuccess?.();
                                        finishRequest();
                                    });
                                },
                                get: (key: string) => {
                                    pendingRequests++;
                                    return makeRequest<ArrayBuffer | undefined>((req) => {
                                        if (aborted) return;
                                        const source = mode === 'readonly' ? snapshot : dbStore;
                                        req.result = source.get(key) as ArrayBuffer | undefined;
                                        txEvents.push(`get:${key}`);
                                        req.onsuccess?.();
                                        finishRequest();
                                    });
                                },
                            }),
                        };
                        harness.lastTx = tx;
                        return tx;
                    },
                };
                handles.set(id, db);
                return db;
            };

            vi.stubGlobal('indexedDB', {
                deleteDatabase: (name: string) =>
                    makeRequest<undefined>((req) => {
                        if (harness.blockNextDelete) {
                            events.push(`delete-blocked:${name}`);
                            req.onblocked?.();
                            return;
                        }
                        if (harness.failNextDelete) {
                            const err = harness.failNextDelete;
                            harness.failNextDelete = null;
                            req.error = err;
                            events.push(`delete-error:${name}`);
                            req.onerror?.();
                            return;
                        }
                        events.push(`delete:${name}`);
                        getStore(name).clear();
                        req.onsuccess?.();
                    }),
                open: (name: string, version: number) =>
                    makeRequest<IDBDatabase>((req) => {
                        const id = ++handleCounter;
                        const dbStore = getStore(name);
                        harness.storeData = dbStore;
                        events.push(`open:${name}:${version}:${id}`);
                        const db = fakeDb(id, name);
                        req.result = db as unknown as IDBDatabase;
                        req.onupgradeneeded?.({ target: { result: db } });
                        req.onsuccess?.();
                    }),
            });
        },
    };
    return harness;
};

describe('bottle idb store', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('opens and caches the database without inspecting window.location.search or calling history.replaceState', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const replaceState = vi.fn();
        vi.stubGlobal('window', {
            location: { search: '?reset', pathname: '/' },
            history: { replaceState },
        });

        const dbName = 'BottleTestCacheDB';
        const first = await getDB({ dbName });
        const second = await getDB({ dbName });

        expect(first).toBe(second);
        expect(replaceState).not.toHaveBeenCalled();
        expect(harness.events).toEqual([`open:${dbName}:1:1`]);
    });

    it('closes any open handle and deletes the database before opening when reset is true', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const dbName = 'BottleTestResetDB';

        await saveFile('WORLD.MAP', new Uint8Array([1, 2, 3]).buffer, { dbName });
        expect(await loadFile('WORLD.MAP', { dbName })).toBeInstanceOf(ArrayBuffer);

        await getDB({ reset: true, dbName });

        expect(harness.events).toEqual([`open:${dbName}:1:1`, 'close:1', `delete:${dbName}`, `open:${dbName}:1:2`]);
        expect(harness.closeCalls).toEqual([1]);
        expect(await loadFile('WORLD.MAP', { dbName })).toBeUndefined();
    });

    it('waits for tx.oncomplete in saveFile, rejects on tx.onabort/onerror, and evicts dbPromises on close/versionchange', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const dbName = 'BottleTestDurabilityDB';

        // 1. saveFile does not resolve on putReq.onsuccess alone until tx.oncomplete fires
        harness.deferTxCompletion = true;
        let resolved = false;
        const savePromise = saveFile('DATA.PAK', new Uint8Array([9, 8]).buffer, { dbName }).then(() => {
            resolved = true;
        });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(resolved).toBe(false);
        harness.lastTx!.oncomplete?.();
        await savePromise;
        expect(resolved).toBe(true);

        // 2. tx.onabort rejects saveFile cleanly
        const abortPromise = saveFile('ABORT.PAK', new Uint8Array([1]).buffer, { dbName });
        await Promise.resolve();
        await Promise.resolve();
        harness.lastTx!.error = new Error('Transaction aborted');
        harness.lastTx!.onabort?.();
        await expect(abortPromise).rejects.toThrow('Transaction aborted');

        // 3. db.onclose and db.onversionchange evict stale cached db handle
        const firstHandle = harness.handles.get(1)!;
        firstHandle.onclose?.(new Event('close'));
        const secondDb = await getDB({ dbName });
        expect(secondDb).toBe(harness.handles.get(2));

        const secondHandle = harness.handles.get(2)!;
        secondHandle.onversionchange?.(new Event('versionchange'));
        expect(harness.closeCalls).toContain(2);
        const thirdDb = await getDB({ dbName });
        expect(thirdDb).toBe(harness.handles.get(3));
    });

    it('saveFiles commits multiple entries atomically and aborts/rolls back when AbortSignal aborts', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const dbName = 'BottleTestAtomicDB';

        await saveFiles(
            [
                ['A.MAP', new Uint8Array([1, 2]).buffer],
                ['B.001', new Uint8Array([3, 4]).buffer],
            ],
            { dbName },
        );
        expect(new Uint8Array((await loadFile('A.MAP', { dbName }))!)).toEqual(new Uint8Array([1, 2]));
        expect(new Uint8Array((await loadFile('B.001', { dbName }))!)).toEqual(new Uint8Array([3, 4]));

        // Defer transaction completion and abort mid-transaction: rolls back staged puts cleanly.
        harness.deferTxCompletion = true;
        const controller = new AbortController();
        const abortedWrite = saveFiles(
            [
                ['A.MAP', new Uint8Array([9, 9]).buffer],
                ['NEW.SCR', new Uint8Array([7]).buffer],
            ],
            { dbName, signal: controller.signal },
        );
        await vi.waitFor(() => {
            expect(harness.storeData.has('NEW.SCR')).toBe(true);
        });
        controller.abort(new DOMException('Superseded import', 'AbortError'));
        await expect(abortedWrite).rejects.toThrow('Superseded import');
        harness.deferTxCompletion = false;
        expect(harness.events).toContain('tx:abort');
        expect(harness.storeData.has('NEW.SCR')).toBe(false);
        expect(new Uint8Array((await loadFile('A.MAP', { dbName }))!)).toEqual(new Uint8Array([1, 2]));
    });

    it('saveFiles aborts and preserves existing entries when a later put throws synchronously', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const dbName = 'BottleTestSyncThrowRollbackDB';

        await saveFile('A.MAP', new Uint8Array([1, 2]).buffer, { dbName });

        const toDetach = new Uint8Array([9, 9]).buffer;
        structuredClone(toDetach, { transfer: [toDetach] });
        expect(toDetach.detached).toBe(true);

        const controller = new AbortController();
        await expect(
            saveFiles(
                [
                    ['A.MAP', new Uint8Array([42]).buffer],
                    ['B.001', toDetach],
                ],
                { dbName, signal: controller.signal },
            ),
        ).rejects.toMatchObject({ name: 'DataCloneError' });

        expect(harness.events.filter((e) => e === 'tx:abort')).toHaveLength(1);
        expect(new Uint8Array((await loadFile('A.MAP', { dbName }))!)).toEqual(new Uint8Array([1, 2]));
        expect(await loadFile('B.001', { dbName })).toBeUndefined();

        // AbortSignal listener must have been detached when saveFiles settled on sync failure.
        controller.abort();
        expect(harness.events.filter((e) => e === 'tx:abort')).toHaveLength(1);
    });

    it('loadFiles reads all keys from one readonly snapshot transaction even if overwritten mid-read', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const dbName = 'BottleTestAtomicReadDB';

        await saveFiles(
            [
                ['A.MAP', new Uint8Array([1, 1]).buffer],
                ['B.001', new Uint8Array([1, 2]).buffer],
                ['C.SCR', new Uint8Array([1, 3]).buffer],
            ],
            { dbName },
        );

        harness.txEvents.length = 0;
        harness.deferTxCompletion = true;
        const readPromise = loadFiles(['A.MAP', 'B.001', 'C.SCR'], { dbName });
        await Promise.resolve();
        expect(harness.txEvents.filter((e) => e === 'tx:readonly')).toHaveLength(1);
        const readTx = harness.lastTx!;

        // Simulate another tab committing a newer generation before the readonly tx requests finish.
        harness.storeData.set('A.MAP', new Uint8Array([2, 1]).buffer);
        harness.storeData.set('B.001', new Uint8Array([2, 2]).buffer);
        harness.storeData.set('C.SCR', new Uint8Array([2, 3]).buffer);

        await vi.waitFor(() => {
            expect(harness.txEvents.filter((e) => e.startsWith('get:'))).toHaveLength(3);
        });
        readTx.oncomplete?.();
        const [a, b, c] = await readPromise;
        expect(harness.txEvents.filter((e) => e === 'tx:readonly')).toHaveLength(1);
        expect(new Uint8Array(a!)).toEqual(new Uint8Array([1, 1]));
        expect(new Uint8Array(b!)).toEqual(new Uint8Array([1, 2]));
        expect(new Uint8Array(c!)).toEqual(new Uint8Array([1, 3]));
    });

    it('saveFiles resolves when AbortSignal fires after the transaction has already begun committing', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const dbName = 'BottleTestLateAbortCommitDB';

        harness.deferTxCompletion = true;
        harness.abortThrows = new DOMException('Transaction is already committing', 'InvalidStateError');
        const controller = new AbortController();
        const writePromise = saveFiles([['A.MAP', new Uint8Array([7, 8]).buffer]], {
            dbName,
            signal: controller.signal,
        });

        await vi.waitFor(() => {
            expect(harness.storeData.has('A.MAP')).toBe(true);
        });
        controller.abort(new DOMException('Too late to cancel', 'AbortError'));
        harness.deferTxCompletion = false;
        harness.lastTx!.oncomplete?.();

        await expect(writePromise).resolves.toBeUndefined();
        expect(harness.events).not.toContain('tx:abort');
        expect(new Uint8Array((await loadFile('A.MAP', { dbName }))!)).toEqual(new Uint8Array([7, 8]));
    });

    it('normalizes ArrayBufferView subarrays with non-zero byteOffset to standalone ArrayBuffers on write and read', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const dbName = 'BottleTestViewNormalizeDB';

        const backing = new Uint8Array([99, 17, 19, 88]);
        const slice = backing.subarray(1, 3);
        await saveFile('VIEW.BIN', slice, { dbName });

        const storedRaw = harness.storesByDbName.get(dbName)!.get('VIEW.BIN');
        expect(storedRaw).toBeInstanceOf(ArrayBuffer);
        expect(new Uint8Array(storedRaw as ArrayBuffer)).toEqual(new Uint8Array([17, 19]));

        const loaded = await loadFile('VIEW.BIN', { dbName });
        expect(loaded).toBeInstanceOf(ArrayBuffer);
        const view = new DataView(loaded!);
        expect(view.byteLength).toBe(2);
        expect(view.getUint8(0)).toBe(17);
        expect(view.getUint8(1)).toBe(19);

        // Legacy typed-array views already present in storage are also normalized at read time.
        const legacyBacking = new Uint8Array([11, 22, 33, 44]);
        harness.storesByDbName.get(dbName)!.set('LEGACY.BIN', legacyBacking.subarray(1, 3));
        const loadedLegacy = await loadFile('LEGACY.BIN', { dbName });
        expect(loadedLegacy).toBeInstanceOf(ArrayBuffer);
        expect(new Uint8Array(loadedLegacy!)).toEqual(new Uint8Array([22, 33]));
    });

    it('isolates packages by dbName while preserving legacy BottleDGDS for Johnny Castaway', async () => {
        const harness = createFakeIndexedDB();
        harness.install();

        const gameA = defineGamePackage({
            id: 'game-alpha',
            title: 'Game Alpha',
            version: '1.0',
            resources: { map: 'RESOURCE.MAP', archive: 'RESOURCE.001' },
        });
        const gameB = defineGamePackage({
            id: 'game-beta',
            title: 'Game Beta',
            version: '1.0',
            resources: { map: 'RESOURCE.MAP', archive: 'RESOURCE.001' },
        });

        expect(resolvePackageDbName(johnnyCastaway)).toBe('BottleDGDS');
        const dbA = resolvePackageDbName(gameA);
        const dbB = resolvePackageDbName(gameB);
        expect(dbA).toBe('BottleDGDS:game-alpha');
        expect(dbB).toBe('BottleDGDS:game-beta');

        await saveFile('RESOURCE.MAP', new Uint8Array([1]).buffer, { dbName: dbA });
        await saveFile('RESOURCE.MAP', new Uint8Array([2]).buffer, { dbName: dbB });

        expect(new Uint8Array((await loadFile('RESOURCE.MAP', { dbName: dbA }))!)).toEqual(new Uint8Array([1]));
        expect(new Uint8Array((await loadFile('RESOURCE.MAP', { dbName: dbB }))!)).toEqual(new Uint8Array([2]));

        await getDB({ reset: true, dbName: dbA });
        expect(await loadFile('RESOURCE.MAP', { dbName: dbA })).toBeUndefined();
        expect(new Uint8Array((await loadFile('RESOURCE.MAP', { dbName: dbB }))!)).toEqual(new Uint8Array([2]));
    });

    it('surfaces IdbResetBlockedError when reset is blocked and recovers cleanly once unblocked', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const dbName = 'BottleTestBlockedResetDB';

        try {
            await getDB({ dbName });
            harness.events.length = 0;
            harness.blockNextDelete = true;

            await expect(getDB({ reset: true, dbName })).rejects.toBeInstanceOf(IdbResetBlockedError);
            expect(harness.events).toEqual(['close:1', `delete-blocked:${dbName}`]);
            expect(warnSpy).toHaveBeenCalledWith('IndexedDB delete is blocked by another tab');

            // Blocked promise was evicted so a subsequent reset succeeds once unblocked.
            harness.blockNextDelete = false;
            const recoveredDb = await getDB({ reset: true, dbName });
            expect(recoveredDb).toBe(harness.handles.get(2));
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('rejects getDB({reset: true}) with IdbResetFailedError when deleteDatabase errors, never opening the old DB until retry', async () => {
        const harness = createFakeIndexedDB();
        harness.install();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const dbName = 'BottleTestFailedResetDB';

        try {
            await saveFile('RESOURCE.MAP', new Uint8Array([9, 8, 7]).buffer, { dbName });
            harness.events.length = 0;
            harness.failNextDelete = new DOMException('Disk I/O error', 'UnknownError');

            await expect(getDB({ reset: true, dbName })).rejects.toBeInstanceOf(IdbResetFailedError);
            // delete failed -> close happened, delete-error happened, but open was NOT called again
            expect(harness.events).toEqual(['close:1', `delete-error:${dbName}`]);
            expect(warnSpy).toHaveBeenCalledWith('IndexedDB delete failed:', expect.any(DOMException));
            // Previous files remain untouched in backing store while delete failed
            expect(new Uint8Array(harness.storesByDbName.get(dbName)!.get('RESOURCE.MAP') as ArrayBuffer)).toEqual(
                new Uint8Array([9, 8, 7]),
            );

            // Failed promise was evicted so a subsequent reset retries cleanly and deletes the old data.
            const recoveredDb = await getDB({ reset: true, dbName });
            expect(recoveredDb).toBe(harness.handles.get(2));
            expect(await loadFile('RESOURCE.MAP', { dbName })).toBeUndefined();
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('closes a late-opened IDBDatabase handle if onsuccess fires after open already settled via onblocked', async () => {
        const close = vi.fn();
        let capturedReq: FakeRequest<IDBDatabase> | null = null;
        vi.stubGlobal('indexedDB', {
            open: () => {
                const req: FakeRequest<IDBDatabase> = {
                    result: {
                        objectStoreNames: { contains: () => true },
                        createObjectStore: vi.fn(),
                        onclose: null,
                        onversionchange: null,
                        close,
                    } as unknown as IDBDatabase,
                    error: null,
                };
                capturedReq = req;
                queueMicrotask(() => req.onblocked?.());
                return req;
            },
        });

        await expect(getDB({ dbName: 'BottleTestLateOpenAfterBlockedDB' })).rejects.toThrow(/blocked/i);
        expect(close).not.toHaveBeenCalled();

        capturedReq!.onsuccess?.();
        expect(close).toHaveBeenCalledTimes(1);
    });
});
