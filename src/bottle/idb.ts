import { browserLogger } from '../dgds/hosts/browser-logger.ts';

export interface IdbOptions {
    reset?: boolean;
    dbName?: string;
}

const DEFAULT_DB_NAME = 'BottleDGDS';
const dbPromises = new Map<string, Promise<IDBDatabase>>();

const deleteDatabase = (dbName: string): Promise<void> =>
    new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(dbName);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve(); // Ignore errors on delete
        req.onblocked = () => {
            browserLogger.warn('IndexedDB delete is blocked by another tab');
            resolve();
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
            await deleteDatabase(dbName);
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

export const saveFile = async (
    name: string,
    buffer: ArrayBuffer | ArrayBufferView,
    options?: { dbName?: string },
): Promise<void> => {
    const db = await getDB(options);
    return new Promise<void>((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        let settled = false;
        const finish = (err?: unknown) => {
            if (settled) return;
            settled = true;
            if (err !== undefined) reject(err);
            else resolve();
        };
        tx.oncomplete = () => finish();
        tx.onerror = () => finish(tx.error ?? new Error('IndexedDB transaction failed'));
        tx.onabort = () => finish(tx.error ?? new Error('IndexedDB transaction aborted'));
        const store = tx.objectStore('files');
        const req = store.put(buffer, name);
        req.onerror = () => finish(req.error ?? new Error('IndexedDB put failed'));
    });
};

export const loadFile = async (name: string, options?: { dbName?: string }): Promise<ArrayBuffer | undefined> => {
    const db = await getDB(options);
    return new Promise<ArrayBuffer | undefined>((resolve, reject) => {
        const tx = db.transaction('files', 'readonly');
        const store = tx.objectStore('files');
        const req = store.get(name);
        req.onsuccess = () => resolve(req.result as ArrayBuffer | undefined);
        req.onerror = () => reject(req.error);
    });
};
