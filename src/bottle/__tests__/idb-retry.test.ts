import { afterEach, expect, it, vi } from 'vitest';
import { getDB } from '../idb.ts';
afterEach(() => vi.unstubAllGlobals());
it('retries opening the database after a failed open', async () => {
    const db = { close: vi.fn(), onclose: null, onversionchange: null };
    let attempts = 0;
    vi.stubGlobal('indexedDB', {
        open: () => {
            const req = { result: db, error: new Error('disk busy') } as unknown as IDBOpenDBRequest;
            const fails = ++attempts === 1;
            queueMicrotask(() => (fails ? req.onerror : req.onsuccess)?.call(req, new Event('x')));
            return req;
        },
    });
    await expect(getDB({ dbName: 'RetryAfterFailedOpen' })).rejects.toThrow('disk busy');
    await expect(getDB({ dbName: 'RetryAfterFailedOpen' })).resolves.toBe(db);
});
