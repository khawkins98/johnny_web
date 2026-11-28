import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDB, loadFile, saveFile } from '../idb.ts';

interface FakeIdbHarness {
    events: string[];
    storeData: Map<string, ArrayBuffer | ArrayBufferView>;
    closeCalls: number[];
    install: () => void;
}

const createFakeIndexedDB = (): FakeIdbHarness => {
    const events: string[] = [];
    const storeData = new Map<string, ArrayBuffer | ArrayBufferView>();
    const closeCalls: number[] = [];
    let handleCounter = 0;

    interface FakeRequest<T> {
        result: T;
        error: Error | null;
        onsuccess?: () => void;
        onerror?: () => void;
        onblocked?: () => void;
        onupgradeneeded?: (e: { target: { result: unknown } }) => void;
    }

    const makeRequest = <T>(run: (req: FakeRequest<T>) => void) => {
        const req: FakeRequest<T> = {
            result: undefined as T,
            error: null,
        };
        queueMicrotask(() => run(req));
        return req;
    };

    const fakeDb = (id: number) => ({
        objectStoreNames: { contains: () => true },
        createObjectStore: vi.fn(),
        close: () => {
            closeCalls.push(id);
            events.push(`close:${id}`);
        },
        transaction: () => ({
            objectStore: () => ({
                put: (value: ArrayBuffer | ArrayBufferView, key: string) =>
                    makeRequest<void>((req) => {
                        storeData.set(key, value);
                        req.onsuccess?.();
                    }),
                get: (key: string) =>
                    makeRequest<ArrayBuffer | undefined>((req) => {
                        req.result = storeData.get(key) as ArrayBuffer | undefined;
                        req.onsuccess?.();
                    }),
            }),
        }),
    });

    return {
        events,
        storeData,
        closeCalls,
        install() {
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
});
