import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDB, loadFile, loadFiles, saveFile, saveFiles } from '../idb.ts';

interface FakeIdbHarness {
    events: string[];
    txEvents: string[];
    storeData: Map<string, ArrayBuffer | ArrayBufferView>;
    closeCalls: number[];
    handles: Map<number, FakeDbHandle>;
    lastTx: FakeTransaction | null;
    deferTxCompletion: boolean;
    abortThrows: Error | null;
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
    const storeData = new Map<string, ArrayBuffer | ArrayBufferView>();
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
        storeData,
        closeCalls,
        handles,
        lastTx: null,
        deferTxCompletion: false,
        abortThrows: null,
        install() {
            const fakeDb = (id: number): FakeDbHandle => {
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
                        const snapshot = new Map(storeData);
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
                                storeData.clear();
                                for (const [k, v] of snapshot) storeData.set(k, v);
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
                                        storeData.set(key, value);
                                        req.onsuccess?.();
                                        finishRequest();
                                    });
                                },
                                get: (key: string) => {
                                    pendingRequests++;
                                    return makeRequest<ArrayBuffer | undefined>((req) => {
                                        if (aborted) return;
                                        const source = mode === 'readonly' ? snapshot : storeData;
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
                        events.push(`delete:${name}`);
                        storeData.clear();
                        req.onsuccess?.();
                    }),
                open: (name: string, version: number) =>
                    makeRequest<IDBDatabase>((req) => {
                        const id = ++handleCounter;
                        events.push(`open:${name}:${version}:${id}`);
                        const db = fakeDb(id);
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
});
