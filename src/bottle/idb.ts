import { browserLogger } from '../dgds/hosts/browser-logger.ts';

interface IdbOptions {
    reset?: boolean;
    dbName?: string;
}

const DEFAULT_DB_NAME = 'BottleDGDS';
const dbPromises = new Map<string, Promise<IDBDatabase>>();

export class IdbResetBlockedError extends Error {
    constructor(
        message = 'IndexedDB reset is blocked by another open tab. Close other tabs and reload to finish resetting.',
    ) {
        super(message);
        this.name = 'IdbResetBlockedError';
    }
}

export const resolvePackageDbName = (game?: {
    readonly id?: string;
    readonly resources?: { readonly map?: string; readonly archive?: string; readonly storageDbName?: string };
}): string => {
    const explicit = game?.resources?.storageDbName;
    if (explicit) return explicit;
    if (game?.id) return `${DEFAULT_DB_NAME}:${game.id}`;
    return DEFAULT_DB_NAME;
};

const isArrayBufferLike = (value: unknown): value is ArrayBuffer =>
    value instanceof ArrayBuffer || Object.prototype.toString.call(value) === '[object ArrayBuffer]';

const toStandaloneArrayBuffer = (value: ArrayBuffer | ArrayBufferView): ArrayBuffer => {
    if (ArrayBuffer.isView(value)) {
        if ((value.buffer as { detached?: boolean } | undefined)?.detached) {
            throw new DOMException('ArrayBuffer is detached', 'DataCloneError');
        }
        return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice().buffer;
    }
    if (isArrayBufferLike(value) && (value as { detached?: boolean }).detached) {
        throw new DOMException('ArrayBuffer is detached', 'DataCloneError');
    }
    return value;
};

const normalizeLoadedBuffer = (raw: unknown): ArrayBuffer | undefined => {
    if (raw == null) return undefined;
    if (ArrayBuffer.isView(raw)) {
        return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice().buffer;
    }
    if (isArrayBufferLike(raw)) return raw;
    return undefined;
};

const abortReason = (signal?: AbortSignal): unknown => signal?.reason ?? new DOMException('Aborted', 'AbortError');

const deleteDatabase = (dbName: string): Promise<{ blocked: boolean }> =>
    new Promise<{ blocked: boolean }>((resolve) => {
        const req = indexedDB.deleteDatabase(dbName);
        let settled = false;
        const finish = (blocked: boolean) => {
            if (settled) return;
            settled = true;
            resolve({ blocked });
        };
        req.onsuccess = () => finish(false);
        req.onerror = () => finish(false); // Ignore non-blocking delete errors
        req.onblocked = () => {
            browserLogger.warn('IndexedDB delete is blocked by another tab');
            finish(true);
        };
    });

const openDatabase = (dbName: string): Promise<IDBDatabase> =>
    new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = (e) => {
            const db = (e.target as IDBOpenDBRequest).result;
            if (!db.objectStoreNames.contains('files')) {
                db.createObjectStore('files');
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('IndexedDB open blocked by another connection'));
    });

const trackDatabaseLifecycle = (dbName: string, entry: Promise<IDBDatabase>): Promise<IDBDatabase> => {
    entry.then(
        (db) => {
            const evict = () => {
                if (dbPromises.get(dbName) === entry) dbPromises.delete(dbName);
            };
            const prevOnClose = db.onclose;
            db.onclose = (event) => {
                evict();
                if (typeof prevOnClose === 'function') prevOnClose.call(db, event);
            };
            const prevOnVersionChange = db.onversionchange;
            db.onversionchange = (event) => {
                db.close?.();
                evict();
                if (typeof prevOnVersionChange === 'function') prevOnVersionChange.call(db, event);
            };
        },
        () => {
            if (dbPromises.get(dbName) === entry) dbPromises.delete(dbName);
        },
    );
    return entry;
};

export const getDB = ({ reset = false, dbName = DEFAULT_DB_NAME }: IdbOptions = {}): Promise<IDBDatabase> => {
    if (reset) {
        const existing = dbPromises.get(dbName);
        dbPromises.delete(dbName);
        const next = (async () => {
            if (existing) {
                try {
                    const db = await existing;
                    db.close?.();
                } catch {
                    // Ignore failed previous open before deleting database.
                }
            }
            const { blocked } = await deleteDatabase(dbName);
            if (blocked) {
                throw new IdbResetBlockedError();
            }
            return openDatabase(dbName);
        })();
        dbPromises.set(dbName, next);
        return trackDatabaseLifecycle(dbName, next);
    }

    let existing = dbPromises.get(dbName);
    if (!existing) {
        existing = openDatabase(dbName);
        dbPromises.set(dbName, existing);
        trackDatabaseLifecycle(dbName, existing);
    }
    return existing;
};

export const saveFiles = async (
    entries: ReadonlyArray<readonly [string, ArrayBuffer | ArrayBufferView]>,
    options?: { dbName?: string; signal?: AbortSignal },
): Promise<void> => {
    const signal = options?.signal;
    if (signal?.aborted) throw abortReason(signal);
    if (entries.length === 0) return;
    const db = await getDB(options);
    if (signal?.aborted) throw abortReason(signal);
    return new Promise<void>((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        let settled = false;
        const onAbort = () => {
            try {
                tx.abort();
            } catch {
                // Transaction is already committing or finished; let oncomplete/onerror settle truthfully.
                return;
            }
            finish(abortReason(signal));
        };
        const finish = (err?: unknown) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            if (err !== undefined) reject(err);
            else resolve();
        };
        if (signal) {
            if (signal.aborted) {
                onAbort();
                return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
        }
        tx.oncomplete = () => finish();
        tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
        tx.onabort = () =>
            finish(signal?.aborted ? abortReason(signal) : (tx.error ?? new Error('IndexedDB transaction aborted')));
        try {
            const store = tx.objectStore('files');
            for (const [name, buffer] of entries) {
                const normalized = toStandaloneArrayBuffer(buffer);
                const req = store.put(normalized, name);
                req.onerror = () => finish(req.error ?? new Error('IndexedDB put failed'));
            }
        } catch (err) {
            finish(err);
            try {
                tx.abort();
            } catch {
                // Ignore if transaction cannot abort after synchronous error.
            }
        }
    });
};

export const saveFile = (
    name: string,
    buffer: ArrayBuffer | ArrayBufferView,
    options?: { dbName?: string; signal?: AbortSignal },
): Promise<void> => saveFiles([[name, buffer]], options);

export const loadFiles = async (
    names: readonly string[],
    options?: { dbName?: string },
): Promise<Array<ArrayBuffer | undefined>> => {
    if (names.length === 0) return [];
    const db = await getDB(options);
    return new Promise<Array<ArrayBuffer | undefined>>((resolve, reject) => {
        const tx = db.transaction('files', 'readonly');
        const results = new Array<ArrayBuffer | undefined>(names.length);
        let settled = false;
        const finish = (err?: unknown) => {
            if (settled) return;
            settled = true;
            if (err !== undefined) reject(err);
            else resolve(results);
        };
        tx.oncomplete = () => finish();
        tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
        tx.onabort = () => finish(tx.error ?? new Error('IndexedDB transaction aborted'));
        try {
            const store = tx.objectStore('files');
            names.forEach((name, index) => {
                const req = store.get(name);
                req.onsuccess = () => {
                    results[index] = normalizeLoadedBuffer(req.result);
                };
                req.onerror = () => finish(req.error ?? new Error('IndexedDB get failed'));
            });
        } catch (err) {
            finish(err);
            try {
                tx.abort();
            } catch {
                // Ignore if transaction cannot abort after synchronous error.
            }
        }
    });
};

export const loadFile = async (name: string, options?: { dbName?: string }): Promise<ArrayBuffer | undefined> => {
    const [result] = await loadFiles([name], options);
    return result;
};
