import { createHash } from 'node:crypto';
import fs, { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupAllSandboxes, createTempSandbox } from '../../../test/e2e/support/cli-sandbox.ts';
import { writeFilesAtomically } from '../atomic-write.ts';

const toBuf = (text: string): ArrayBuffer => {
    const bytes = new TextEncoder().encode(text);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

interface AtomicWorkerOutcome {
    readonly ok: boolean;
    readonly error?: string;
    readonly names?: string[];
}

const runAtomicWriteWorker = (
    workerSource: string,
    workerData: Record<string, unknown>,
    onSignal?: (msg: unknown) => void,
): Promise<AtomicWorkerOutcome> =>
    new Promise((resolve, reject) => {
        const worker = new Worker(workerSource, { eval: true, workerData });
        worker.on('message', (msg: { kind?: string; result?: AtomicWorkerOutcome }) => {
            if (msg?.kind === 'result' && msg.result) {
                resolve(msg.result);
            } else {
                onSignal?.(msg);
            }
        });
        worker.on('error', reject);
        worker.on('exit', (code) => {
            if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
        });
    });

describe('writeFilesAtomically', () => {
    afterEach(() => {
        cleanupAllSandboxes();
    });

    it('creates and cleanly overwrites target files with zero leftover temp or backup files', () => {
        const sandbox = createTempSandbox('atomic-write-ok-');
        const outDir = sandbox.path('out');

        const firstSummary = writeFilesAtomically(outDir, {
            'RESOURCE.MAP': toBuf('map-v1'),
            'RESOURCE.001': toBuf('arc-v1'),
            'SCRANTIC.SCR': toBuf('snd-v1'),
        });
        expect(firstSummary.map((entry) => entry.name)).toEqual(['RESOURCE.MAP', 'RESOURCE.001', 'SCRANTIC.SCR']);
        expect(fs.readdirSync(outDir).sort()).toEqual(['RESOURCE.001', 'RESOURCE.MAP', 'SCRANTIC.SCR']);

        writeFilesAtomically(outDir, {
            'RESOURCE.MAP': toBuf('map-v2'),
            'RESOURCE.001': toBuf('arc-v2'),
            'SCRANTIC.SCR': toBuf('snd-v2'),
        });
        expect(fs.readFileSync(path.join(outDir, 'RESOURCE.MAP'), 'utf8')).toBe('map-v2');
        expect(fs.readFileSync(path.join(outDir, 'RESOURCE.001'), 'utf8')).toBe('arc-v2');
        expect(fs.readFileSync(path.join(outDir, 'SCRANTIC.SCR'), 'utf8')).toBe('snd-v2');
        expect(fs.readdirSync(outDir).sort()).toEqual(['RESOURCE.001', 'RESOURCE.MAP', 'SCRANTIC.SCR']);
    });

    it('preflights all destinations before staging or overwriting when a target is a directory', () => {
        const sandbox = createTempSandbox('atomic-write-dir-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(path.join(outDir, 'RESOURCE.001'), { recursive: true });
        fs.writeFileSync(path.join(outDir, 'RESOURCE.MAP'), 'old-map');
        fs.writeFileSync(path.join(outDir, 'SCRANTIC.SCR'), 'old-snd');

        expect(() =>
            writeFilesAtomically(outDir, {
                'RESOURCE.MAP': toBuf('new-map'),
                'RESOURCE.001': toBuf('new-arc'),
                'SCRANTIC.SCR': toBuf('new-snd'),
            }),
        ).toThrow(/Cannot overwrite non-file destination/i);

        expect(fs.readFileSync(path.join(outDir, 'RESOURCE.MAP'), 'utf8')).toBe('old-map');
        expect(fs.readFileSync(path.join(outDir, 'SCRANTIC.SCR'), 'utf8')).toBe('old-snd');
        expect(fs.lstatSync(path.join(outDir, 'RESOURCE.001')).isDirectory()).toBe(true);
        expect(fs.readdirSync(outDir).sort()).toEqual(['RESOURCE.001', 'RESOURCE.MAP', 'SCRANTIC.SCR']);
    });

    it('rolls back already-replaced targets and newly created files when a publish rename fails', () => {
        const sandbox = createTempSandbox('atomic-write-rollback-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'EXISTING_A.BIN'), 'original-A');
        fs.writeFileSync(path.join(outDir, 'EXISTING_C.BIN'), 'original-C');

        expect(() =>
            writeFilesAtomically(
                outDir,
                {
                    'EXISTING_A.BIN': toBuf('new-A'),
                    'NEW_B.BIN': toBuf('new-B'),
                    'EXISTING_C.BIN': toBuf('new-C'),
                },
                {
                    mkdirSync,
                    lstatSync,
                    writeFileSync,
                    rmSync,
                    renameSync: (oldPath, newPath) => {
                        if (path.basename(oldPath).startsWith('.tmp-') && path.basename(newPath) === 'NEW_B.BIN') {
                            throw Object.assign(new Error('simulated publish failure'), { code: 'EIO' });
                        }
                        renameSync(oldPath, newPath);
                    },
                },
            ),
        ).toThrow('simulated publish failure');

        expect(fs.readFileSync(path.join(outDir, 'EXISTING_A.BIN'), 'utf8')).toBe('original-A');
        expect(fs.readFileSync(path.join(outDir, 'EXISTING_C.BIN'), 'utf8')).toBe('original-C');
        expect(fs.existsSync(path.join(outDir, 'NEW_B.BIN'))).toBe(false);
        expect(fs.readdirSync(outDir).sort()).toEqual(['EXISTING_A.BIN', 'EXISTING_C.BIN']);
    });

    it('rejects case-only duplicate destination names during preflight without writing files', () => {
        const sandbox = createTempSandbox('atomic-write-case-dup-');
        const outDir = sandbox.path('out');

        expect(() =>
            writeFilesAtomically(outDir, {
                'RESOURCE.MAP': toBuf('upper'),
                'resource.map': toBuf('lower'),
            }),
        ).toThrow(/Duplicate destination path/i);
        expect(fs.readdirSync(outDir)).toEqual([]);
    });

    it('rejects an overlapping concurrent writer via directory lock without mixing generations', () => {
        const sandbox = createTempSandbox('atomic-write-lock-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'orig-A');
        fs.writeFileSync(path.join(outDir, 'B.BIN'), 'orig-B');

        let overlappingAttempted = false;
        writeFilesAtomically(
            outDir,
            {
                'A.BIN': toBuf('genA-1'),
                'B.BIN': toBuf('genA-2'),
            },
            {
                renameSync: (oldPath, newPath) => {
                    renameSync(oldPath, newPath);
                    if (path.basename(newPath) === 'A.BIN' && !overlappingAttempted) {
                        overlappingAttempted = true;
                        expect(() =>
                            writeFilesAtomically(outDir, {
                                'A.BIN': toBuf('genB-1'),
                                'B.BIN': toBuf('genB-2'),
                            }),
                        ).toThrow(/Another extraction is already writing/i);
                    }
                },
            },
        );

        expect(overlappingAttempted).toBe(true);
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('genA-1');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('genA-2');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('cleans up partial staging temp files when writeFileSync throws partway through a write', () => {
        const sandbox = createTempSandbox('atomic-write-partial-stage-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'keep-A');

        expect(() =>
            writeFilesAtomically(
                outDir,
                {
                    'A.BIN': toBuf('new-A'),
                },
                {
                    writeFileSync: (targetPath) => {
                        writeFileSync(targetPath, Buffer.from([0x7f]));
                        throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
                    },
                },
            ),
        ).toThrow('No space left on device');

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('keep-A');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN']);
    });

    it('surfaces rollback failure details with leftover backup path while preserving the original error as cause', () => {
        const sandbox = createTempSandbox('atomic-write-rollback-err-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'orig-A');
        fs.writeFileSync(path.join(outDir, 'B.BIN'), 'orig-B');

        const publishError = Object.assign(new Error('simulated publish crash'), { code: 'EIO' });
        let thrown: unknown;
        try {
            writeFilesAtomically(
                outDir,
                {
                    'A.BIN': toBuf('new-A'),
                    'B.BIN': toBuf('new-B'),
                },
                {
                    renameSync: (oldPath, newPath) => {
                        if (path.basename(oldPath).startsWith('.tmp-') && path.basename(newPath) === 'B.BIN') {
                            throw publishError;
                        }
                        if (path.basename(oldPath).startsWith('.bak-') && path.basename(newPath) === 'A.BIN') {
                            throw Object.assign(new Error('restore denied'), { code: 'EACCES' });
                        }
                        renameSync(oldPath, newPath);
                    },
                },
            );
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).cause).toBe(publishError);
        expect((thrown as Error).message).toMatch(/simulated publish crash/i);
        expect((thrown as Error).message).toMatch(/rollback incomplete/i);
        expect((thrown as Error).message).toMatch(/\.bak-.*-A\.BIN/);
        expect((thrown as Error).message).toMatch(/restore denied/i);
        expect((thrown as Error).message).toMatch(/keeping .*\.extract\.lock.* for recovery/i);

        const lockPath = path.join(outDir, '.extract.lock');
        expect(fs.existsSync(lockPath)).toBe(true);
        expect(fs.readFileSync(lockPath, 'utf8')).toContain('phase=swapping');

        // A later run reclaims the retained journaled lock and finishes restoring the surviving backup.
        writeFilesAtomically(outDir, { 'C.BIN': toBuf('gen2-C') }, { isProcessAlive: () => false });
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('orig-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('orig-B');
        expect(fs.readFileSync(path.join(outDir, 'C.BIN'), 'utf8')).toBe('gen2-C');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN', 'C.BIN']);
    });

    it('reclaims a stale lockfile from a dead PID while refusing live-PID and malformed locks', () => {
        const sandbox = createTempSandbox('atomic-write-stale-lock-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        const lockPath = path.join(outDir, '.extract.lock');

        // Dead PID lock is atomically reclaimed and removed after write completes.
        fs.writeFileSync(lockPath, 'pid=999999\ncreatedAt=2026-01-01T00:00:00.000Z\n');
        const summary = writeFilesAtomically(
            outDir,
            { 'A.BIN': toBuf('fresh-payload') },
            { isProcessAlive: () => false },
        );
        expect(summary).toHaveLength(1);
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('fresh-payload');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN']);

        // Live PID lock is still refused and preserved on disk.
        fs.writeFileSync(lockPath, `pid=${process.pid}\ncreatedAt=2026-01-01T00:00:00.000Z\n`);
        expect(() => writeFilesAtomically(outDir, { 'A.BIN': toBuf('should-not-overwrite') })).toThrow(
            /Another extraction is already writing/i,
        );
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('fresh-payload');
        expect(fs.existsSync(lockPath)).toBe(true);

        // Empty or unparseable lockfile is treated cautiously and refused.
        fs.writeFileSync(lockPath, '');
        expect(() => writeFilesAtomically(outDir, { 'A.BIN': toBuf('should-not-overwrite') })).toThrow(
            /Another extraction is already writing/i,
        );
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('fresh-payload');
        expect(fs.existsSync(lockPath)).toBe(true);
    });

    it('serializes staggered stale-lock TOCTOU races so only one contender acquires the directory', async () => {
        const sandbox = createTempSandbox('atomic-write-toctou-race-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        const lockPath = path.join(outDir, '.extract.lock');
        fs.writeFileSync(lockPath, 'pid=999999\ntoken=dead\ncreatedAt=2026-01-01T00:00:00.000Z\n');

        const sync = new Int32Array(new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT));
        const atomicWriteUrl = new URL('../atomic-write.ts', import.meta.url).href;

        let resolvePaused!: () => void;
        const contender2Paused = new Promise<void>((resolve) => {
            resolvePaused = resolve;
        });

        const contender2Promise = runAtomicWriteWorker(
            `
            import { linkSync } from 'node:fs';
            import path from 'node:path';
            import { parentPort, workerData } from 'node:worker_threads';
            const { writeFilesAtomically } = await import(workerData.atomicWriteUrl);
            const sync = new Int32Array(workerData.sab);
            const enc = (s) => { const b = new TextEncoder().encode(s); return b.buffer; };
            let paused = false;
            try {
                const summary = writeFilesAtomically(
                    workerData.outDir,
                    { 'A.BIN': enc('gen2-A'), 'B.BIN': enc('gen2-B') },
                    {
                        isProcessAlive: (pid) => pid === process.pid,
                        linkSync: (existingPath, newPath) => {
                            if (!paused && path.basename(String(newPath)) === '.extract.lock.reclaim') {
                                paused = true;
                                Atomics.store(sync, 0, 1);
                                Atomics.notify(sync, 0);
                                parentPort.postMessage({ kind: 'paused' });
                                if (Atomics.wait(sync, 1, 0, 5000) === 'timed-out') {
                                    throw new Error('Contender 2 timed out waiting for Contender 1');
                                }
                            }
                            return linkSync(existingPath, newPath);
                        },
                    },
                );
                parentPort.postMessage({ kind: 'result', result: { ok: true, names: summary.map((s) => s.name) } });
            } catch (error) {
                parentPort.postMessage({ kind: 'result', result: { ok: false, error: error instanceof Error ? error.message : String(error) } });
            } finally {
                Atomics.store(sync, 2, 1);
                Atomics.notify(sync, 2);
            }
            `,
            { atomicWriteUrl, outDir, sab: sync.buffer },
            (msg) => {
                if ((msg as { kind?: string })?.kind === 'paused') resolvePaused();
            },
        );

        await contender2Paused;
        // Both contenders observe the same dead lockfile on disk before Contender 1 reclaims it.
        expect(fs.readFileSync(lockPath, 'utf8')).toContain('pid=999999');

        const contender1Promise = runAtomicWriteWorker(
            `
            import { renameSync } from 'node:fs';
            import path from 'node:path';
            import { parentPort, workerData } from 'node:worker_threads';
            const { writeFilesAtomically } = await import(workerData.atomicWriteUrl);
            const sync = new Int32Array(workerData.sab);
            const enc = (s) => { const b = new TextEncoder().encode(s); return b.buffer; };
            let handedOff = false;
            try {
                const summary = writeFilesAtomically(
                    workerData.outDir,
                    { 'A.BIN': enc('gen1-A'), 'B.BIN': enc('gen1-B') },
                    {
                        isProcessAlive: (pid) => pid === process.pid,
                        renameSync: (oldPath, newPath) => {
                            renameSync(oldPath, newPath);
                            if (!handedOff && path.basename(oldPath).startsWith('.tmp-') && path.basename(newPath) === 'A.BIN') {
                                handedOff = true;
                                Atomics.store(sync, 1, 1);
                                Atomics.notify(sync, 1);
                                if (Atomics.wait(sync, 2, 0, 5000) === 'timed-out') {
                                    throw new Error('Contender 1 timed out waiting for Contender 2');
                                }
                            }
                        },
                    },
                );
                parentPort.postMessage({ kind: 'result', result: { ok: true, names: summary.map((s) => s.name) } });
            } catch (error) {
                Atomics.store(sync, 1, 1);
                Atomics.notify(sync, 1);
                parentPort.postMessage({ kind: 'result', result: { ok: false, error: error instanceof Error ? error.message : String(error) } });
            }
            `,
            { atomicWriteUrl, outDir, sab: sync.buffer },
        );

        const [res1, res2] = await Promise.all([contender1Promise, contender2Promise]);
        expect(res1).toEqual({ ok: true, names: ['A.BIN', 'B.BIN'] });
        expect(res2.ok).toBe(false);
        expect(res2.error).toMatch(/Another extraction is already writing/i);
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('gen1-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('gen1-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('rejects a second contender immediately when .extract.lock.reclaim is already held', () => {
        const sandbox = createTempSandbox('atomic-write-reclaim-mutex-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        const lockPath = path.join(outDir, '.extract.lock');
        fs.writeFileSync(lockPath, 'pid=999999\ntoken=dead\ncreatedAt=2026-01-01T00:00:00.000Z\n');

        let overlappingAttempted = false;
        const summary = writeFilesAtomically(
            outDir,
            { 'A.BIN': toBuf('gen1-A'), 'B.BIN': toBuf('gen1-B') },
            {
                isProcessAlive: () => false,
                readFileSync: (targetPath, encoding) => {
                    const content = readFileSync(targetPath, encoding);
                    if (path.basename(targetPath) === '.extract.lock' && !overlappingAttempted) {
                        overlappingAttempted = true;
                        expect(fs.existsSync(path.join(outDir, '.extract.lock.reclaim'))).toBe(true);
                        expect(() =>
                            writeFilesAtomically(
                                outDir,
                                { 'A.BIN': toBuf('gen2-A'), 'B.BIN': toBuf('gen2-B') },
                                { isProcessAlive: () => false },
                            ),
                        ).toThrow(/Another extraction is already writing/i);
                    }
                    return content;
                },
            },
        );

        expect(overlappingAttempted).toBe(true);
        expect(summary.map((entry) => entry.name)).toEqual(['A.BIN', 'B.BIN']);
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('gen1-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('gen1-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('aborts stale-lock recovery without retrying or deleting when a fast-path newcomer acquires .extract.lock', async () => {
        const sandbox = createTempSandbox('atomic-write-fastpath-race-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        const lockPath = path.join(outDir, '.extract.lock');
        fs.writeFileSync(lockPath, 'pid=999999\ntoken=dead\ncreatedAt=2026-01-01T00:00:00.000Z\n');

        const sync = new Int32Array(new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT));
        const atomicWriteUrl = new URL('../atomic-write.ts', import.meta.url).href;

        let resolveRenamed!: () => void;
        const staleRenamed = new Promise<void>((resolve) => {
            resolveRenamed = resolve;
        });

        const contender1Promise = runAtomicWriteWorker(
            `
            import { renameSync } from 'node:fs';
            import path from 'node:path';
            import { parentPort, workerData } from 'node:worker_threads';
            const { writeFilesAtomically } = await import(workerData.atomicWriteUrl);
            const sync = new Int32Array(workerData.sab);
            const enc = (s) => { const b = new TextEncoder().encode(s); return b.buffer; };
            let pausedAfterStaleRename = false;
            try {
                const summary = writeFilesAtomically(
                    workerData.outDir,
                    { 'A.BIN': enc('gen1-A'), 'B.BIN': enc('gen1-B') },
                    {
                        isProcessAlive: () => false,
                        renameSync: (oldPath, newPath) => {
                            renameSync(oldPath, newPath);
                            if (!pausedAfterStaleRename && path.basename(oldPath) === '.extract.lock') {
                                pausedAfterStaleRename = true;
                                parentPort.postMessage({ kind: 'stale_renamed' });
                                if (Atomics.wait(sync, 0, 0, 5000) === 'timed-out') {
                                    throw new Error('Contender 1 timed out waiting for fast-path Contender 3');
                                }
                            }
                        },
                    },
                );
                parentPort.postMessage({ kind: 'result', result: { ok: true, names: summary.map((s) => s.name) } });
            } catch (error) {
                parentPort.postMessage({ kind: 'result', result: { ok: false, error: error instanceof Error ? error.message : String(error) } });
            } finally {
                Atomics.store(sync, 1, 1);
                Atomics.notify(sync, 1);
            }
            `,
            { atomicWriteUrl, outDir, sab: sync.buffer },
            (msg) => {
                if ((msg as { kind?: string })?.kind === 'stale_renamed') resolveRenamed();
            },
        );

        await staleRenamed;
        expect(fs.existsSync(lockPath)).toBe(false);

        const contender3Promise = runAtomicWriteWorker(
            `
            import { renameSync } from 'node:fs';
            import path from 'node:path';
            import { parentPort, workerData } from 'node:worker_threads';
            const { writeFilesAtomically } = await import(workerData.atomicWriteUrl);
            const sync = new Int32Array(workerData.sab);
            const enc = (s) => { const b = new TextEncoder().encode(s); return b.buffer; };
            let pausedMidPublish = false;
            try {
                const summary = writeFilesAtomically(
                    workerData.outDir,
                    { 'A.BIN': enc('gen3-A'), 'B.BIN': enc('gen3-B') },
                    {
                        renameSync: (oldPath, newPath) => {
                            renameSync(oldPath, newPath);
                            if (!pausedMidPublish && path.basename(oldPath).startsWith('.tmp-') && path.basename(newPath) === 'A.BIN') {
                                pausedMidPublish = true;
                                Atomics.store(sync, 0, 1);
                                Atomics.notify(sync, 0);
                                if (Atomics.wait(sync, 1, 0, 5000) === 'timed-out') {
                                    throw new Error('Contender 3 timed out waiting for Contender 1 to reject');
                                }
                            }
                        },
                    },
                );
                parentPort.postMessage({ kind: 'result', result: { ok: true, names: summary.map((s) => s.name) } });
            } catch (error) {
                Atomics.store(sync, 0, 1);
                Atomics.notify(sync, 0);
                parentPort.postMessage({ kind: 'result', result: { ok: false, error: error instanceof Error ? error.message : String(error) } });
            }
            `,
            { atomicWriteUrl, outDir, sab: sync.buffer },
        );

        const [res1, res3] = await Promise.all([contender1Promise, contender3Promise]);
        expect(res1.ok).toBe(false);
        expect(res1.error).toMatch(/Another extraction is already writing/i);
        expect(res3).toEqual({ ok: true, names: ['A.BIN', 'B.BIN'] });
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('gen3-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('gen3-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('fails closed when leftover .extract.lock.reclaim exists and rejects it as a target filename', () => {
        const sandbox = createTempSandbox('atomic-write-leftover-reclaim-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        const lockPath = path.join(outDir, '.extract.lock');
        const reclaimPath = path.join(outDir, '.extract.lock.reclaim');
        fs.writeFileSync(lockPath, 'pid=999999\ntoken=dead\ncreatedAt=2026-01-01T00:00:00.000Z\n');
        fs.writeFileSync(reclaimPath, 'pid=999999\ntoken=dead\ncreatedAt=2026-01-01T00:00:00.000Z\n');

        expect(() =>
            writeFilesAtomically(outDir, { 'A.BIN': toBuf('blocked') }, { isProcessAlive: () => false }),
        ).toThrow(/Another extraction is already writing/i);
        expect(fs.existsSync(lockPath)).toBe(true);
        expect(fs.existsSync(reclaimPath)).toBe(true);

        fs.rmSync(lockPath, { force: true });
        fs.rmSync(reclaimPath, { force: true });

        expect(() => writeFilesAtomically(outDir, { '.extract.lock.reclaim': toBuf('reserved') })).toThrow(
            /Reserved destination filename/i,
        );
        expect(fs.readdirSync(outDir)).toEqual([]);
    });

    it('restores surviving backups on dead swapping recovery without deleting unrelated .bak files or unreplaced targets', () => {
        const sandbox = createTempSandbox('atomic-write-recover-subset-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });

        const deadToken = '999999-1-1';
        const lockPath = path.join(outDir, '.extract.lock');
        fs.writeFileSync(
            lockPath,
            `pid=999999\ntoken=${deadToken}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=${JSON.stringify(
                [
                    { name: 'A.BIN', existed: true },
                    { name: 'B.BIN', existed: true },
                ],
            )}\n`,
        );
        fs.writeFileSync(path.join(outDir, `.bak-${deadToken}-0-A.BIN`), 'orig-A');
        fs.writeFileSync(path.join(outDir, `.bak-${deadToken}-1-B.BIN`), 'orig-B');
        fs.writeFileSync(path.join(outDir, `.tmp-${deadToken}-0-A.BIN`), 'crashed-A');
        fs.writeFileSync(path.join(outDir, `.tmp-${deadToken}-1-B.BIN`), 'crashed-B');
        fs.writeFileSync(path.join(outDir, '.bak-999999-manual'), 'keep-manual');

        // A partial follow-up writing only A.BIN must still restore B.BIN's surviving backup and preserve .bak-999999-manual.
        writeFilesAtomically(outDir, { 'A.BIN': toBuf('gen2-A') }, { isProcessAlive: () => false });

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('gen2-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('orig-B');
        expect(fs.readFileSync(path.join(outDir, '.bak-999999-manual'), 'utf8')).toBe('keep-manual');
        expect(fs.readdirSync(outDir).sort()).toEqual(['.bak-999999-manual', 'A.BIN', 'B.BIN']);
    });

    it('recovers abandoned backups during lock reclaim even when the retry later fails preflight', () => {
        const sandbox = createTempSandbox('atomic-write-recover-preflight-');
        const outDir = sandbox.path('out');
        const blockingDir = path.join(outDir, 'A.BIN');
        fs.mkdirSync(blockingDir, { recursive: true });

        const deadToken = '999999-2-1';
        const lockPath = path.join(outDir, '.extract.lock');
        fs.writeFileSync(
            lockPath,
            `pid=999999\ntoken=${deadToken}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=${JSON.stringify(
                [{ name: 'B.BIN', existed: true }],
            )}\n`,
        );
        fs.writeFileSync(path.join(outDir, `.bak-${deadToken}-0-B.BIN`), 'orig-B');
        fs.writeFileSync(path.join(outDir, `.tmp-${deadToken}-0-B.BIN`), 'crashed-B');

        // Failed preflight still leaves B.BIN restored and all abandoned lock/staging artifacts removed.
        expect(() =>
            writeFilesAtomically(outDir, { 'A.BIN': toBuf('gen2-A') }, { isProcessAlive: () => false }),
        ).toThrow(/Cannot overwrite non-file destination/i);
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('orig-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);

        // Ordinary retry after removing obstruction needs no recreated stale lock and leaves a clean directory.
        fs.rmSync(blockingDir, { recursive: true, force: true });
        writeFilesAtomically(outDir, { 'A.BIN': toBuf('gen2-A') });
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('gen2-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('orig-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('cleans leftover committed transaction backups without reverting committed target files', () => {
        const sandbox = createTempSandbox('atomic-write-recover-committed-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });

        const deadToken = '999999-3-1';
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'gen1-A');
        fs.writeFileSync(path.join(outDir, 'B.BIN'), 'gen1-B');
        fs.writeFileSync(path.join(outDir, `.bak-${deadToken}-1-B.BIN`), 'orig-B');
        fs.writeFileSync(
            path.join(outDir, '.extract.lock'),
            `pid=999999\ntoken=${deadToken}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=committed\ntargets=${JSON.stringify(
                [
                    { name: 'A.BIN', existed: true },
                    { name: 'B.BIN', existed: true },
                ],
            )}\n`,
        );

        writeFilesAtomically(outDir, { 'C.BIN': toBuf('gen2-C') }, { isProcessAlive: () => false });

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('gen1-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('gen1-B');
        expect(fs.readFileSync(path.join(outDir, 'C.BIN'), 'utf8')).toBe('gen2-C');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN', 'C.BIN']);
    });

    it('restores prior targets and deletes newly created partial files when crashing mid-publish', () => {
        const sandbox = createTempSandbox('atomic-write-recover-newfile-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });

        const deadToken = '999999-4-1';
        const newBSha = createHash('sha256').update('new-B').digest('hex');
        fs.writeFileSync(path.join(outDir, `.bak-${deadToken}-0-A.BIN`), 'orig-A');
        fs.writeFileSync(path.join(outDir, `.tmp-${deadToken}-0-A.BIN`), 'new-A');
        fs.writeFileSync(path.join(outDir, 'NEW_B.BIN'), 'new-B');
        fs.writeFileSync(
            path.join(outDir, '.extract.lock'),
            `pid=999999\ntoken=${deadToken}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=${JSON.stringify(
                [
                    { name: 'A.BIN', existed: true },
                    { name: 'NEW_B.BIN', existed: false, sha256: newBSha },
                ],
            )}\n`,
        );

        writeFilesAtomically(outDir, { 'C.BIN': toBuf('clean-C') }, { isProcessAlive: () => false });

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('orig-A');
        expect(fs.existsSync(path.join(outDir, 'NEW_B.BIN'))).toBe(false);
        expect(fs.readFileSync(path.join(outDir, 'C.BIN'), 'utf8')).toBe('clean-C');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'C.BIN']);
    });

    it('cleans leftover .lock-phase temp files during dead-lock recovery in pre-swap and swapping phases', () => {
        const sandbox = createTempSandbox('atomic-write-lock-phase-cleanup-');

        // Pre-swap crash between writing .lock-phase-<token>-swapping and renaming over .extract.lock.
        const preSwapDir = sandbox.path('preswap');
        fs.mkdirSync(preSwapDir, { recursive: true });
        const preSwapToken = '999999-5-1';
        fs.writeFileSync(
            path.join(preSwapDir, '.extract.lock'),
            `pid=999999\ntoken=${preSwapToken}\ncreatedAt=2026-01-01T00:00:00.000Z\n`,
        );
        fs.writeFileSync(path.join(preSwapDir, `.lock-phase-${preSwapToken}-swapping`), 'partial-phase');
        fs.writeFileSync(path.join(preSwapDir, `.tmp-${preSwapToken}-0-A.BIN`), 'stale-tmp');
        fs.writeFileSync(path.join(preSwapDir, '.lock-phase-unrelated-swapping'), 'keep-unrelated');

        writeFilesAtomically(preSwapDir, { 'A.BIN': toBuf('fresh-A') }, { isProcessAlive: () => false });
        expect(fs.readFileSync(path.join(preSwapDir, 'A.BIN'), 'utf8')).toBe('fresh-A');
        expect(fs.readdirSync(preSwapDir).sort()).toEqual(['.lock-phase-unrelated-swapping', 'A.BIN']);

        // Mid-commit crash leaving .lock-phase-<token>-committed while .extract.lock still records swapping.
        const swappingDir = sandbox.path('swapping');
        fs.mkdirSync(swappingDir, { recursive: true });
        const swappingToken = '999999-6-1';
        fs.writeFileSync(
            path.join(swappingDir, '.extract.lock'),
            `pid=999999\ntoken=${swappingToken}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=${JSON.stringify(
                [{ name: 'A.BIN', existed: true }],
            )}\n`,
        );
        fs.writeFileSync(path.join(swappingDir, `.bak-${swappingToken}-0-A.BIN`), 'orig-A');
        fs.writeFileSync(path.join(swappingDir, `.lock-phase-${swappingToken}-committed`), 'partial-phase');

        writeFilesAtomically(swappingDir, { 'B.BIN': toBuf('fresh-B') }, { isProcessAlive: () => false });
        expect(fs.readFileSync(path.join(swappingDir, 'A.BIN'), 'utf8')).toBe('orig-A');
        expect(fs.readFileSync(path.join(swappingDir, 'B.BIN'), 'utf8')).toBe('fresh-B');
        expect(fs.readdirSync(swappingDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('fails closed and preserves .extract.lock and backups when a dead journal has invalid, truncated, or unsafe transaction metadata', () => {
        const sandbox = createTempSandbox('atomic-write-invalid-journal-');
        const token = '999999-7-1';
        const cases: ReadonlyArray<{ label: string; content: string }> = [
            {
                label: 'existed=false target missing sha256 digest',
                content: `pid=999999\ntoken=${token}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=[{"name":"B.BIN","existed":false}]\n`,
            },
            {
                label: 'invalid sha256 digest in target',
                content: `pid=999999\ntoken=${token}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=[{"name":"A.BIN","existed":false,"sha256":"not-hex"}]\n`,
            },
            {
                label: 'truncated target list without trailing newline',
                content: `pid=999999\ntoken=${token}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=[{"name":"A.BIN"`,
            },
            {
                label: 'phase=swapping missing targets field',
                content: `pid=999999\ntoken=${token}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\n`,
            },
            {
                label: 'malformed JSON targets',
                content: `pid=999999\ntoken=${token}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=not-json\n`,
            },
            {
                label: 'unknown phase value',
                content: `pid=999999\ntoken=${token}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swap\ntargets=[{"name":"A.BIN","existed":true}]\n`,
            },
            {
                label: 'targets without phase',
                content: `pid=999999\ntoken=${token}\ncreatedAt=2026-01-01T00:00:00.000Z\ntargets=[{"name":"A.BIN","existed":true}]\n`,
            },
            {
                label: 'phase without token',
                content: `pid=999999\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=[{"name":"A.BIN","existed":true}]\n`,
            },
            {
                label: 'unsafe traversal token',
                content: `pid=999999\ntoken=../escape\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=[{"name":"A.BIN","existed":true}]\n`,
            },
            {
                label: 'slash token',
                content: `pid=999999\ntoken=a/b\ncreatedAt=2026-01-01T00:00:00.000Z\n`,
            },
        ];

        for (const [index, testCase] of cases.entries()) {
            const outDir = sandbox.path(`case-${index}`);
            fs.mkdirSync(outDir, { recursive: true });
            const lockPath = path.join(outDir, '.extract.lock');
            const backupName = `.bak-${token}-0-A.BIN`;
            fs.writeFileSync(lockPath, testCase.content);
            fs.writeFileSync(path.join(outDir, backupName), 'orig-A');
            fs.writeFileSync(path.join(outDir, 'B.BIN'), 'partial-B');

            let thrown: unknown;
            try {
                writeFilesAtomically(outDir, { 'C.BIN': toBuf('gen2-C') }, { isProcessAlive: () => false });
            } catch (error) {
                thrown = error;
            }
            expect(thrown, testCase.label).toBeInstanceOf(Error);
            expect((thrown as Error).message, testCase.label).toMatch(/malformed lock\/recovery journal/i);
            expect(fs.readFileSync(lockPath, 'utf8'), testCase.label).toBe(testCase.content);
            expect(fs.readFileSync(path.join(outDir, backupName), 'utf8'), testCase.label).toBe('orig-A');
            expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8'), testCase.label).toBe('partial-B');
            expect(fs.existsSync(path.join(outDir, 'C.BIN')), testCase.label).toBe(false);
        }
    });

    it('guides operator to delete only stranded .extract.lock.reclaim and keep .extract.lock intact for recovery', () => {
        const sandbox = createTempSandbox('atomic-write-reclaim-guidance-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        const deadToken = '999999-8-1';
        const lockPath = path.join(outDir, '.extract.lock');
        const reclaimPath = path.join(outDir, '.extract.lock.reclaim');

        fs.writeFileSync(
            lockPath,
            `pid=999999\ntoken=${deadToken}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=${JSON.stringify(
                [{ name: 'A.BIN', existed: true }],
            )}\n`,
        );
        fs.writeFileSync(reclaimPath, 'pid=999999\ntoken=reclaim\ncreatedAt=2026-01-01T00:00:00.000Z\n');
        fs.writeFileSync(path.join(outDir, `.bak-${deadToken}-0-A.BIN`), 'orig-A');

        let thrown: unknown;
        try {
            writeFilesAtomically(outDir, { 'B.BIN': toBuf('gen2-B') }, { isProcessAlive: () => false });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toMatch(/delete only .*\.extract\.lock\.reclaim/i);
        expect((thrown as Error).message).toMatch(/keep.* intact|with .*\.extract\.lock intact/i);
        expect(fs.existsSync(lockPath)).toBe(true);
        expect(fs.existsSync(reclaimPath)).toBe(true);

        // Following the instruction: remove only `.extract.lock.reclaim` while keeping `.extract.lock` intact.
        fs.rmSync(reclaimPath, { force: true });
        writeFilesAtomically(outDir, { 'B.BIN': toBuf('gen2-B') }, { isProcessAlive: () => false });

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('orig-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('gen2-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('restores a surviving backup even when the swapping journal recorded existed=false before swap', () => {
        const sandbox = createTempSandbox('atomic-write-recover-backup-over-existed-false-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });

        const deadToken = '999999-9-1';
        const partialSha = createHash('sha256').update('partial-A').digest('hex');
        fs.writeFileSync(
            path.join(outDir, '.extract.lock'),
            `pid=999999\ntoken=${deadToken}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=${JSON.stringify(
                [{ name: 'A.BIN', existed: false, sha256: partialSha }],
            )}\n`,
        );
        fs.writeFileSync(path.join(outDir, `.bak-${deadToken}-0-A.BIN`), 'prior-A');
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'partial-A');

        writeFilesAtomically(outDir, { 'B.BIN': toBuf('gen2-B') }, { isProcessAlive: () => false });

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('prior-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('gen2-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('preserves a restored destination across a second reclaim when journal retirement is interrupted', () => {
        const sandbox = createTempSandbox('atomic-write-double-reclaim-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });

        const deadToken = '999999-10-1';
        const lockPath = path.join(outDir, '.extract.lock');
        const partialSha = createHash('sha256').update('partial-A').digest('hex');
        fs.writeFileSync(
            lockPath,
            `pid=999999\ntoken=${deadToken}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=${JSON.stringify(
                [{ name: 'A.BIN', existed: false, sha256: partialSha }],
            )}\n`,
        );
        fs.writeFileSync(path.join(outDir, `.bak-${deadToken}-0-A.BIN`), 'prior-A');
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'partial-A');

        // Reclaim #1 restores the backup, promotes existed=true in the journal, and is interrupted before moving `.extract.lock`.
        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'UNRELATED.BIN': toBuf('unrelated') },
                {
                    isProcessAlive: () => false,
                    renameSync: (oldPath, newPath) => {
                        if (
                            path.basename(oldPath) === '.extract.lock' &&
                            path.basename(newPath).startsWith('.stale-lock-')
                        ) {
                            throw Object.assign(new Error('interrupted retiring stale lock'), { code: 'EIO' });
                        }
                        renameSync(oldPath, newPath);
                    },
                },
            ),
        ).toThrow('interrupted retiring stale lock');

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('prior-A');
        expect(fs.existsSync(lockPath)).toBe(true);
        expect(fs.readFileSync(lockPath, 'utf8')).toContain('"existed":true');

        // Reclaim #2 for an unrelated file succeeds and preserves the already-restored `A.BIN`.
        writeFilesAtomically(outDir, { 'UNRELATED.BIN': toBuf('unrelated') }, { isProcessAlive: () => false });
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('prior-A');
        expect(fs.readFileSync(path.join(outDir, 'UNRELATED.BIN'), 'utf8')).toBe('unrelated');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'UNRELATED.BIN']);
    });

    const crashWorkerAfterJournalRename = (
        outDir: string,
        entries: Record<string, string>,
        phase: 'backing-up' | 'swapping',
    ): Promise<void> => {
        const atomicWriteUrl = new URL('../atomic-write.ts', import.meta.url).href;
        return new Promise((resolve, reject) => {
            let terminated = false;
            const worker = new Worker(
                `
                import { renameSync } from 'node:fs';
                import path from 'node:path';
                import { parentPort, workerData } from 'node:worker_threads';
                const { writeFilesAtomically } = await import(workerData.atomicWriteUrl);
                const sync = new Int32Array(new SharedArrayBuffer(4));
                const enc = (s) => { const b = new TextEncoder().encode(s); return b.buffer; };
                const files = Object.fromEntries(Object.entries(workerData.entries).map(([k, v]) => [k, enc(v)]));
                writeFilesAtomically(workerData.outDir, files, {
                    renameSync: (oldPath, newPath) => {
                        renameSync(oldPath, newPath);
                        if (
                            path.basename(oldPath).startsWith('.lock-phase-') &&
                            path.basename(oldPath).endsWith('-' + workerData.phase) &&
                            path.basename(newPath) === '.extract.lock'
                        ) {
                            parentPort.postMessage({ kind: 'crashed' });
                            Atomics.wait(sync, 0, 0, 10000);
                        }
                    },
                });
                `,
                { eval: true, workerData: { atomicWriteUrl, outDir, entries, phase } },
            );
            worker.on('message', (msg: { kind?: string }) => {
                if (msg?.kind === 'crashed') {
                    terminated = true;
                    void worker.terminate().then(() => resolve(), reject);
                }
            });
            worker.on('error', reject);
            worker.on('exit', (code) => {
                if (!terminated && code !== 0) reject(new Error(`Worker exited unexpectedly with code ${code}`));
            });
        });
    };

    it('preserves manually recovered files across pre-backup crash and interrupted reclaim', async () => {
        const sandbox = createTempSandbox('atomic-write-pre-backup-crash-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });

        await crashWorkerAfterJournalRename(outDir, { 'A.BIN': 'staged-A' }, 'backing-up');

        const lockPath = path.join(outDir, '.extract.lock');
        expect(fs.readFileSync(lockPath, 'utf8')).toContain('phase=backing-up');
        expect(fs.existsSync(path.join(outDir, 'A.BIN'))).toBe(false);
        expect(fs.readdirSync(outDir).some((name) => name.startsWith('.tmp-'))).toBe(true);

        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'manual recovery');

        // Reclaim #1 recovers backing-up (preserving manual A.BIN) and fails retiring `.extract.lock`.
        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'B.BIN': toBuf('fresh-B') },
                {
                    isProcessAlive: () => false,
                    renameSync: (oldPath, newPath) => {
                        if (
                            path.basename(oldPath) === '.extract.lock' &&
                            path.basename(newPath).startsWith('.stale-lock-')
                        ) {
                            throw Object.assign(new Error('interrupted retiring stale lock'), { code: 'EIO' });
                        }
                        renameSync(oldPath, newPath);
                    },
                },
            ),
        ).toThrow('interrupted retiring stale lock');

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('manual recovery');
        expect(fs.existsSync(lockPath)).toBe(true);

        // Reclaim #2 succeeds without deleting `A.BIN` and writes `B.BIN`.
        writeFilesAtomically(outDir, { 'B.BIN': toBuf('fresh-B') }, { isProcessAlive: () => false });
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('manual recovery');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('fresh-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('preserves manually written identical bytes after a pre-publish crash in phase=swapping and interrupted reclaim', async () => {
        const sandbox = createTempSandbox('atomic-write-pre-publish-swapping-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });

        await crashWorkerAfterJournalRename(outDir, { 'A.BIN': 'same-payload' }, 'swapping');

        const lockPath = path.join(outDir, '.extract.lock');
        expect(fs.readFileSync(lockPath, 'utf8')).toContain('phase=swapping');
        expect(fs.existsSync(path.join(outDir, 'A.BIN'))).toBe(false);
        expect(fs.readdirSync(outDir).some((name) => name.startsWith('.tmp-'))).toBe(true);

        // Manual destination happens to have the identical digest to the staged payload.
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'same-payload');

        // Reclaim #1 sees unconsumed `.tmp-*`, promotes `existed: true` durably, cleans `.tmp-*`, and fails lock retirement.
        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'B.BIN': toBuf('fresh-B') },
                {
                    isProcessAlive: () => false,
                    renameSync: (oldPath, newPath) => {
                        if (
                            path.basename(oldPath) === '.extract.lock' &&
                            path.basename(newPath).startsWith('.stale-lock-')
                        ) {
                            throw Object.assign(new Error('interrupted retiring stale lock'), { code: 'EIO' });
                        }
                        renameSync(oldPath, newPath);
                    },
                },
            ),
        ).toThrow('interrupted retiring stale lock');

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('same-payload');
        expect(fs.readdirSync(outDir).some((name) => name.startsWith('.tmp-'))).toBe(false);
        expect(fs.readFileSync(lockPath, 'utf8')).toContain('"existed":true');

        // Reclaim #2 sees durable `existed: true` even without `.tmp-*` and preserves `A.BIN`.
        writeFilesAtomically(outDir, { 'B.BIN': toBuf('fresh-B') }, { isProcessAlive: () => false });
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('same-payload');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('fresh-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN']);
    });

    it('unlinks only confirmed-published partial targets mid-publish and protects post-reclaim replacements', () => {
        const sandbox = createTempSandbox('atomic-write-mid-publish-digest-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });

        const deadToken = '999999-11-1';
        const shaA = createHash('sha256').update('published-A').digest('hex');
        const shaB = createHash('sha256').update('staged-B').digest('hex');
        const lockPath = path.join(outDir, '.extract.lock');
        fs.writeFileSync(
            lockPath,
            `pid=999999\ntoken=${deadToken}\ncreatedAt=2026-01-01T00:00:00.000Z\nphase=swapping\ntargets=${JSON.stringify(
                [
                    { name: 'A.BIN', existed: false, sha256: shaA },
                    { name: 'B.BIN', existed: false, sha256: shaB },
                ],
            )}\n`,
        );
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'published-A');
        fs.writeFileSync(path.join(outDir, `.tmp-${deadToken}-1-B.BIN`), 'staged-B');
        fs.writeFileSync(path.join(outDir, 'B.BIN'), 'manual recovery');

        // Reclaim #1 unlinks confirmed-published A.BIN, preserves unpublished B.BIN, persists existed=true for both, then interrupts.
        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'C.BIN': toBuf('fresh-C') },
                {
                    isProcessAlive: () => false,
                    renameSync: (oldPath, newPath) => {
                        if (
                            path.basename(oldPath) === '.extract.lock' &&
                            path.basename(newPath).startsWith('.stale-lock-')
                        ) {
                            throw Object.assign(new Error('interrupted retiring stale lock'), { code: 'EIO' });
                        }
                        renameSync(oldPath, newPath);
                    },
                },
            ),
        ).toThrow('interrupted retiring stale lock');

        expect(fs.existsSync(path.join(outDir, 'A.BIN'))).toBe(false);
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('manual recovery');
        expect(fs.readFileSync(lockPath, 'utf8')).toContain('"name":"A.BIN","existed":true');

        // Operator recreates A.BIN before Reclaim #2; durable existed=true protects it.
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'post-reclaim A');
        writeFilesAtomically(outDir, { 'C.BIN': toBuf('fresh-C') }, { isProcessAlive: () => false });

        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('post-reclaim A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('manual recovery');
        expect(fs.readFileSync(path.join(outDir, 'C.BIN'), 'utf8')).toBe('fresh-C');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN', 'C.BIN']);
    });

    it('preserves unconsumed temp evidence and unpublished targets across an incomplete in-process rollback', () => {
        const sandbox = createTempSandbox('atomic-write-incomplete-rollback-unpublished-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'A.BIN'), 'orig-A');

        expect(() =>
            writeFilesAtomically(
                outDir,
                {
                    'A.BIN': toBuf('new-A'),
                    'B.BIN': toBuf('new-B'),
                },
                {
                    renameSync: (oldPath, newPath) => {
                        if (path.basename(oldPath).startsWith('.tmp-') && path.basename(newPath) === 'B.BIN') {
                            throw Object.assign(new Error('publish B failed'), { code: 'EIO' });
                        }
                        if (path.basename(oldPath).startsWith('.bak-') && path.basename(newPath) === 'A.BIN') {
                            throw Object.assign(new Error('restore A failed'), { code: 'EACCES' });
                        }
                        renameSync(oldPath, newPath);
                    },
                },
            ),
        ).toThrow(/rollback incomplete/i);

        expect(fs.existsSync(path.join(outDir, '.extract.lock'))).toBe(true);
        expect(fs.readdirSync(outDir).some((name) => name.startsWith('.tmp-') && name.endsWith('-B.BIN'))).toBe(true);

        fs.writeFileSync(path.join(outDir, 'B.BIN'), 'manual B');

        writeFilesAtomically(outDir, { 'C.BIN': toBuf('fresh-C') }, { isProcessAlive: () => false });
        expect(fs.readFileSync(path.join(outDir, 'A.BIN'), 'utf8')).toBe('orig-A');
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('manual B');
        expect(fs.readFileSync(path.join(outDir, 'C.BIN'), 'utf8')).toBe('fresh-C');
        expect(fs.readdirSync(outDir).sort()).toEqual(['A.BIN', 'B.BIN', 'C.BIN']);
    });

    it('never leaves an empty .extract.lock if killed before linkSync and sweeps dead .lock-init files', async () => {
        const sandbox = createTempSandbox('atomic-write-link-lock-');
        const outDir = sandbox.path('out');
        fs.mkdirSync(outDir, { recursive: true });

        const atomicWriteUrl = new URL('../atomic-write.ts', import.meta.url).href;
        await new Promise<void>((resolve, reject) => {
            let terminated = false;
            const worker = new Worker(
                `
                import { linkSync } from 'node:fs';
                import path from 'node:path';
                import { parentPort, workerData } from 'node:worker_threads';
                const { writeFilesAtomically } = await import(workerData.atomicWriteUrl);
                const sync = new Int32Array(new SharedArrayBuffer(4));
                const enc = (s) => { const b = new TextEncoder().encode(s); return b.buffer; };
                writeFilesAtomically(workerData.outDir, { 'A.BIN': enc('blocked') }, {
                    linkSync: (existingPath, newPath) => {
                        if (path.basename(String(newPath)) === '.extract.lock') {
                            parentPort.postMessage({ kind: 'before_link' });
                            Atomics.wait(sync, 0, 0, 10000);
                        }
                        linkSync(existingPath, newPath);
                    },
                });
                `,
                { eval: true, workerData: { atomicWriteUrl, outDir } },
            );
            worker.on('message', (msg: { kind?: string }) => {
                if (msg?.kind === 'before_link') {
                    terminated = true;
                    void worker.terminate().then(() => resolve(), reject);
                }
            });
            worker.on('error', reject);
            worker.on('exit', (code) => {
                if (!terminated && code !== 0) reject(new Error(`Worker exited unexpectedly with code ${code}`));
            });
        });

        expect(fs.existsSync(path.join(outDir, '.extract.lock'))).toBe(false);
        expect(fs.readdirSync(outDir).some((name) => name.startsWith('.lock-init-'))).toBe(true);

        writeFilesAtomically(outDir, { 'B.BIN': toBuf('fresh-B') }, { isProcessAlive: () => false });
        expect(fs.readFileSync(path.join(outDir, 'B.BIN'), 'utf8')).toBe('fresh-B');
        expect(fs.readdirSync(outDir).sort()).toEqual(['B.BIN']);
    });

    it('sweeps dead reclaim/stale/init artifacts on fast-path acquisition while keeping live reclaim mutex', () => {
        const sandbox = createTempSandbox('atomic-write-fastpath-sweep-');
        const deadDir = sandbox.path('dead');
        fs.mkdirSync(deadDir, { recursive: true });
        fs.writeFileSync(
            path.join(deadDir, '.extract.lock.reclaim'),
            'pid=999999\ntoken=dead-reclaim\ncreatedAt=2026-01-01T00:00:00.000Z\n',
        );
        fs.writeFileSync(path.join(deadDir, '.stale-lock-999999-1-0'), 'pid=999999\n');
        fs.writeFileSync(path.join(deadDir, '.lock-init-999999-1-0'), 'pid=999999\n');

        writeFilesAtomically(deadDir, { 'A.BIN': toBuf('fresh-A') }, { isProcessAlive: (pid) => pid === process.pid });
        expect(fs.readFileSync(path.join(deadDir, 'A.BIN'), 'utf8')).toBe('fresh-A');
        expect(fs.readdirSync(deadDir).sort()).toEqual(['A.BIN']);

        const liveDir = sandbox.path('live');
        fs.mkdirSync(liveDir, { recursive: true });
        fs.writeFileSync(
            path.join(liveDir, '.extract.lock.reclaim'),
            `pid=${process.pid}\ntoken=live-reclaim\ncreatedAt=2026-01-01T00:00:00.000Z\n`,
        );

        writeFilesAtomically(liveDir, { 'A.BIN': toBuf('fresh-A') }, { isProcessAlive: (pid) => pid === process.pid });
        expect(fs.readFileSync(path.join(liveDir, 'A.BIN'), 'utf8')).toBe('fresh-A');
        expect(fs.readdirSync(liveDir).sort()).toEqual(['.extract.lock.reclaim', 'A.BIN']);
    });

    it('rejects destination filenames containing path separators without touching disk', () => {
        const sandbox = createTempSandbox('atomic-write-separators-');
        const outDir = sandbox.path('out');

        expect(() => writeFilesAtomically(outDir, { 'sub/dir/A.BIN': toBuf('x') })).toThrow(
            /Invalid destination filename/i,
        );
        expect(() => writeFilesAtomically(outDir, { '..\\A.BIN': toBuf('x') })).toThrow(
            /Invalid destination filename/i,
        );
        expect(fs.readdirSync(outDir)).toEqual([]);
    });
});
