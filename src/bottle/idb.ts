let dbPromise: Promise<IDBDatabase> | null = null;

export const getDB = (): Promise<IDBDatabase> => {
    if (!dbPromise) {
        dbPromise = (async () => {
            if (window.location.search.includes('reset')) {
                await new Promise<void>((resolve) => {
                    const req = indexedDB.deleteDatabase('BottleDGDS');
                    req.onsuccess = () => resolve();
                    req.onerror = () => resolve(); // Ignore errors on delete
                    req.onblocked = () => {
                        console.warn('IndexedDB delete is blocked by another tab');
                        resolve();
                    };
                });
                window.history.replaceState(null, '', window.location.pathname);
            }

            return new Promise<IDBDatabase>((resolve, reject) => {
                const req = indexedDB.open('BottleDGDS', 1);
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
        })();
    }
    return dbPromise;
};

export const saveFile = async (name: string, buffer: ArrayBuffer | ArrayBufferView): Promise<void> => {
    const db = await getDB();
    return new Promise<void>((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        const store = tx.objectStore('files');
        const req = store.put(buffer, name);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
    });
};

export const loadFile = async (name: string): Promise<ArrayBuffer | undefined> => {
    const db = await getDB();
    return new Promise<ArrayBuffer | undefined>((resolve, reject) => {
        const tx = db.transaction('files', 'readonly');
        const store = tx.objectStore('files');
        const req = store.get(name);
        req.onsuccess = () => resolve(req.result as ArrayBuffer | undefined);
        req.onerror = () => reject(req.error);
    });
};
