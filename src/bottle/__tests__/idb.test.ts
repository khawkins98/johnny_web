import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDB, loadFile, saveFile, saveFiles } from '../idb.ts';

interface FakeIdbHarness {
    events: string[];
    storeData: Map<string, ArrayBuffer | ArrayBufferView>;
    closeCalls: number[];
    handles: Map<number, FakeDbHandle>;
    lastTx: FakeTransaction | null;
    deferTxCompletion: boolean;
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
    transaction: () => FakeTransaction;
}

const createFakeIndexedDB = (): FakeIdbHarness => {
    const events: string[] = [];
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
        storeData,
        closeCalls,
        handles,
        lastTx: null,
        deferTxCompletion: false,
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
                    transaction: () => {
                        const snapshot = new Map(storeData);
                        let aborted = false;
                        const tx: FakeTransaction = {
                            error: null,
                            abort: () => {
                                if (aborted) return;
                                aborted = true;
                                storeData.clear();
                                for (const [k, v] of snapshot) storeData.set(k, v);
                                events.push('tx:abort');
                                queueMicrotask(() => tx.onabort?.());
                            },
                            objectStore: () => ({
                                put: (value: ArrayBuffer | ArrayBufferView, key: string) =>
                                    makeRequest<void>((req) => {
                                        if (aborted) return;
                                        storeData.set(key, value);
                                        req.onsuccess?.();
                                        if (!harness.deferTxCompletion && !aborted) {
                                            queueMicrotask(() => {
                                                if (!aborted) tx.oncomplete?.();
                                            });
                                        }
                                    }),
                                get: (key: string) =>
                                    makeRequest<ArrayBuffer | undefined>((req) => {
                                        req.result = storeData.get(key) as ArrayBuffer | undefined;
                                        req.onsuccess?.();
                                    }),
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
        expect(harness.events).toContain('tx:abort');
        expect(harness.storeData.has('NEW.SCR')).toBe(false);
        expect(new Uint8Array((await loadFile('A.MAP', { dbName }))!)).toEqual(new Uint8Array([1, 2]));
    });
});
