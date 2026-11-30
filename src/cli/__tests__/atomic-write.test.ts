import fs, { renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupAllSandboxes, createTempSandbox } from '../../../test/e2e/support/cli-sandbox.ts';
import { writeFilesAtomically } from '../atomic-write.ts';

const toBuf = (text: string): ArrayBuffer => {
    const bytes = new TextEncoder().encode(text);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

const read = (dir: string, name: string): string => fs.readFileSync(path.join(dir, name), 'utf8');
const listing = (dir: string): string[] => fs.readdirSync(dir).sort();
const CONTENTION = /Another extraction is already writing/i;

const makeOutDir = (prefix: string, existing: Record<string, string> = {}): string => {
    const outDir = createTempSandbox(prefix).path('out');
    fs.mkdirSync(outDir, { recursive: true });
    for (const [name, text] of Object.entries(existing)) fs.writeFileSync(path.join(outDir, name), text);
    return outDir;
};

/** Writes a directory lock with the given owner entries (`entryName -> content`). */
const writeLock = (outDir: string, entries: Record<string, string>): string => {
    const lockPath = path.join(outDir, '.extract.lock');
    fs.mkdirSync(lockPath);
    for (const [name, content] of Object.entries(entries)) fs.writeFileSync(path.join(lockPath, name), content);
    return lockPath;
};
const ownerFile = (pid: number | string, token: string, eol = '\n'): string =>
    [`pid=${pid}`, `token=${token}`, 'createdAt=2026-01-01T00:00:00.000Z', ''].join(eol);

describe('writeFilesAtomically', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        cleanupAllSandboxes();
    });

    it('creates and cleanly overwrites target files with zero leftover temp, backup or lock files', () => {
        const outDir = createTempSandbox('atomic-write-ok-').path('out');

        const summary = writeFilesAtomically(outDir, {
            'RESOURCE.MAP': toBuf('map-v1'),
            'RESOURCE.001': toBuf('arc-v1'),
            'SCRANTIC.SCR': toBuf('snd-v1'),
        });
        expect(summary).toEqual([
            { name: 'RESOURCE.MAP', targetPath: path.join(outDir, 'RESOURCE.MAP'), byteLength: 6 },
            { name: 'RESOURCE.001', targetPath: path.join(outDir, 'RESOURCE.001'), byteLength: 6 },
            { name: 'SCRANTIC.SCR', targetPath: path.join(outDir, 'SCRANTIC.SCR'), byteLength: 6 },
        ]);
        expect(listing(outDir)).toEqual(['RESOURCE.001', 'RESOURCE.MAP', 'SCRANTIC.SCR']);

        writeFilesAtomically(outDir, {
            'RESOURCE.MAP': toBuf('map-v2'),
            'RESOURCE.001': toBuf('arc-v2'),
            'SCRANTIC.SCR': toBuf('snd-v2'),
        });
        expect(read(outDir, 'RESOURCE.MAP')).toBe('map-v2');
        expect(read(outDir, 'RESOURCE.001')).toBe('arc-v2');
        expect(read(outDir, 'SCRANTIC.SCR')).toBe('snd-v2');
        expect(listing(outDir)).toEqual(['RESOURCE.001', 'RESOURCE.MAP', 'SCRANTIC.SCR']);
    });

    it.each([
        ['a directory', (target: string) => fs.mkdirSync(target)],
        ['a symlink', (target: string) => fs.symlinkSync('RESOURCE.MAP', target)],
        ['a dangling symlink', (target: string) => fs.symlinkSync('MISSING.BIN', target)],
    ])('rejects %s destination before touching any file', (_label, makeTarget) => {
        const outDir = makeOutDir('atomic-write-nonfile-', { 'RESOURCE.MAP': 'old-map', 'SCRANTIC.SCR': 'old-snd' });
        makeTarget(path.join(outDir, 'RESOURCE.001'));
        const before = listing(outDir);

        expect(() =>
            writeFilesAtomically(outDir, {
                'RESOURCE.MAP': toBuf('new-map'),
                'RESOURCE.001': toBuf('new-arc'),
                'SCRANTIC.SCR': toBuf('new-snd'),
            }),
        ).toThrow(/Cannot overwrite non-file destination/i);

        expect(read(outDir, 'RESOURCE.MAP')).toBe('old-map');
        expect(read(outDir, 'SCRANTIC.SCR')).toBe('old-snd');
        expect(listing(outDir)).toEqual(before);
    });

    it.each([
        [{ 'RESOURCE.MAP': 'upper', 'resource.map': 'lower' }, /Duplicate destination path/i],
        [{ '.extract.lock': 'x' }, /Invalid destination filename/i],
        [{ '.EXTRACT.LOCK': 'x' }, /Invalid destination filename/i],
        [{ '.tmp-deadbeef-0-A.BIN': 'x' }, /Invalid destination filename/i],
        [{ '.BAK-1-A.BIN': 'x' }, /Invalid destination filename/i],
        [{ '.Lock-Stage-abc': 'x' }, /Invalid destination filename/i],
        [{ 'sub/dir/A.BIN': 'x' }, /Invalid destination filename/i],
        [{ '..\\A.BIN': 'x' }, /Invalid destination filename/i],
        [{ '..': 'x' }, /Invalid destination filename/i],
        [{ '': 'x' }, /Invalid destination filename/i],
        [{ 'A\0.BIN': 'x' }, /Invalid destination filename/i],
    ])('rejects invalid names %j without touching disk', (files, expected) => {
        const outDir = makeOutDir('atomic-write-names-', { 'KEEP.BIN': 'keep' });
        const payload = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, toBuf(text)]));

        expect(() => writeFilesAtomically(outDir, payload)).toThrow(expected);
        expect(listing(outDir)).toEqual(['KEEP.BIN']);
        expect(read(outDir, 'KEEP.BIN')).toBe('keep');
    });

    it('cleans up partial staging temp files when a write fails mid-staging', () => {
        const outDir = makeOutDir('atomic-write-stage-', { 'A.BIN': 'keep-A' });
        let writes = 0;

        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('new-A'), 'B.BIN': toBuf('new-B') },
                {
                    writeFileSync: (targetPath, data) => {
                        writes += 1;
                        if (writes === 2) {
                            writeFileSync(targetPath, Buffer.from([0x7f]));
                            throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
                        }
                        writeFileSync(targetPath, data);
                    },
                },
            ),
        ).toThrow('No space left on device');

        expect(read(outDir, 'A.BIN')).toBe('keep-A');
        expect(listing(outDir)).toEqual(['A.BIN']);
    });

    it('rolls back replaced targets and removes newly created files when a publish rename fails', () => {
        const outDir = makeOutDir('atomic-write-rollback-', {
            'EXISTING_A.BIN': 'original-A',
            'EXISTING_C.BIN': 'original-C',
        });

        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'EXISTING_A.BIN': toBuf('new-A'), 'NEW_B.BIN': toBuf('new-B'), 'EXISTING_C.BIN': toBuf('new-C') },
                {
                    renameSync: (oldPath, newPath) => {
                        if (path.basename(oldPath).startsWith('.tmp-') && path.basename(newPath) === 'EXISTING_C.BIN') {
                            throw Object.assign(new Error('simulated publish failure'), { code: 'EIO' });
                        }
                        renameSync(oldPath, newPath);
                    },
                },
            ),
        ).toThrow('simulated publish failure');

        expect(read(outDir, 'EXISTING_A.BIN')).toBe('original-A');
        expect(read(outDir, 'EXISTING_C.BIN')).toBe('original-C');
        expect(listing(outDir)).toEqual(['EXISTING_A.BIN', 'EXISTING_C.BIN']);
    });

    it('surfaces rollback failure with cause and paths, keeps the backup, releases the lock and allows a retry', () => {
        const outDir = makeOutDir('atomic-write-rollback-err-', { 'A.BIN': 'orig-A', 'B.BIN': 'orig-B' });
        const publishError = Object.assign(new Error('simulated publish crash'), { code: 'EIO' });
        let thrown: unknown;
        try {
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('new-A'), 'B.BIN': toBuf('new-B') },
                {
                    renameSync: (oldPath, newPath) => {
                        const [from, to] = [path.basename(oldPath), path.basename(newPath)];
                        if (from.startsWith('.tmp-') && to === 'B.BIN') throw publishError;
                        if (from.startsWith('.bak-') && to === 'A.BIN') {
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
        const message = (thrown as Error).message;
        expect((thrown as Error).cause).toBe(publishError);
        expect(message).toMatch(/simulated publish crash/i);
        expect(message).toMatch(/rollback incomplete/i);
        expect(message).toMatch(/\.bak-.*-A\.BIN/);
        expect(message).toMatch(/restore denied/i);
        expect(message).toMatch(/re-run pnpm run extract/i);

        expect(read(outDir, 'B.BIN')).toBe('orig-B');
        const backup = listing(outDir).find((name) => name.startsWith('.bak-') && name.endsWith('-A.BIN'));
        expect(backup && read(outDir, backup)).toBe('orig-A');
        expect(listing(outDir)).toEqual([backup, 'A.BIN', 'B.BIN']);

        // The lock was released, so a fresh run rewrites every target and leaves the old backup alone.
        writeFilesAtomically(outDir, { 'A.BIN': toBuf('retry-A'), 'B.BIN': toBuf('retry-B') });
        expect(read(outDir, 'A.BIN')).toBe('retry-A');
        expect(read(outDir, 'B.BIN')).toBe('retry-B');
        expect(listing(outDir)).toEqual([backup, 'A.BIN', 'B.BIN']);
    });

    it('warns and still returns the summary when removing a backup fails after publication', () => {
        const outDir = makeOutDir('atomic-write-bak-cleanup-', { 'A.BIN': 'orig-A', 'B.BIN': 'orig-B' });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const attempted: string[] = [];

        const summary = writeFilesAtomically(
            outDir,
            { 'A.BIN': toBuf('new-A'), 'B.BIN': toBuf('new-B') },
            {
                rmSync: (targetPath, options) => {
                    if (path.basename(targetPath).startsWith('.bak-')) attempted.push(path.basename(targetPath));
                    if (/^\.bak-.*-A\.BIN$/.test(path.basename(targetPath))) throw new Error('EBUSY');
                    rmSync(targetPath, options);
                },
            },
        );

        expect(summary.map((entry) => entry.name)).toEqual(['A.BIN', 'B.BIN']);
        expect(attempted).toHaveLength(2);
        expect(read(outDir, 'A.BIN')).toBe('new-A');
        expect(read(outDir, 'B.BIN')).toBe('new-B');
        const leftover = listing(outDir).filter((name) => name.startsWith('.bak-'));
        expect(leftover).toHaveLength(1);
        expect(read(outDir, leftover[0]!)).toBe('orig-A');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(leftover[0]!));
        expect(listing(outDir)).toEqual([leftover[0], 'A.BIN', 'B.BIN']);
    });

    it('refuses an overlapping writer while the lock is held without mixing generations', () => {
        const outDir = makeOutDir('atomic-write-lock-', { 'A.BIN': 'orig-A', 'B.BIN': 'orig-B' });
        let overlappingAttempted = false;

        writeFilesAtomically(
            outDir,
            { 'A.BIN': toBuf('genA-1'), 'B.BIN': toBuf('genA-2') },
            {
                renameSync: (oldPath, newPath) => {
                    renameSync(oldPath, newPath);
                    if (path.basename(newPath) === 'A.BIN' && !overlappingAttempted) {
                        overlappingAttempted = true;
                        expect(() =>
                            writeFilesAtomically(outDir, { 'A.BIN': toBuf('genB-1'), 'B.BIN': toBuf('genB-2') }),
                        ).toThrow(CONTENTION);
                    }
                },
            },
        );

        expect(overlappingAttempted).toBe(true);
        expect(read(outDir, 'A.BIN')).toBe('genA-1');
        expect(read(outDir, 'B.BIN')).toBe('genA-2');
        expect(listing(outDir)).toEqual(['A.BIN', 'B.BIN']);
    });

    it('reclaims a dead-PID lock (CRLF owner file) and sweeps only that run’s temp files', () => {
        const outDir = makeOutDir('atomic-write-stale-', {
            '.tmp-deadbeef-0-A.BIN': 'half-written',
            '.tmp-cafe-0-A.BIN': 'someone-else',
        });
        writeLock(outDir, { 'owner-deadbeef': ownerFile(999999, 'deadbeef', '\r\n') });

        const summary = writeFilesAtomically(outDir, { 'A.BIN': toBuf('fresh') }, { isProcessAlive: () => false });

        expect(summary).toHaveLength(1);
        expect(read(outDir, 'A.BIN')).toBe('fresh');
        expect(listing(outDir)).toEqual(['.tmp-cafe-0-A.BIN', 'A.BIN']);
    });

    it('reclaims an empty lock directory left by an interrupted release', () => {
        const outDir = makeOutDir('atomic-write-empty-lock-');
        writeLock(outDir, {});

        writeFilesAtomically(outDir, { 'A.BIN': toBuf('fresh') });
        expect(listing(outDir)).toEqual(['A.BIN']);
    });

    it('never displaces a newer live owner that re-acquires the lock during a dead-PID reclaim', () => {
        const outDir = makeOutDir('atomic-write-race-', { 'A.BIN': 'keep' });
        const lockPath = writeLock(outDir, { 'owner-deadbeef': ownerFile(999999, 'deadbeef') });
        const winner = ownerFile(process.pid, 'abc123');
        let thirdWriter: unknown;

        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('slow-contender') },
                {
                    isProcessAlive: () => {
                        // A faster contender reclaims and re-locks between our inspection and our reclaim...
                        fs.rmSync(lockPath, { recursive: true });
                        writeLock(outDir, { 'owner-abc123': winner });
                        // ...and a third writer arriving at this boundary must still see the live owner.
                        try {
                            writeFilesAtomically(outDir, { 'A.BIN': toBuf('third-writer') });
                        } catch (error) {
                            thirdWriter = error;
                        }
                        return false;
                    },
                },
            ),
        ).toThrow(CONTENTION);

        expect(thirdWriter).toBeInstanceOf(Error);
        expect((thirdWriter as Error).message).toMatch(CONTENTION);
        expect(read(outDir, 'A.BIN')).toBe('keep');
        expect(fs.readdirSync(lockPath)).toEqual(['owner-abc123']);
        expect(read(lockPath, 'owner-abc123')).toBe(winner);
        expect(listing(outDir)).toEqual(['.extract.lock', 'A.BIN']);
    });

    it.each([
        ['a live owner PID', { 'owner-abc': ownerFile(process.pid, 'abc') }],
        ['a duplicate pid', { 'owner-abc': `pid=999999\npid=${process.pid}\ntoken=abc\ncreatedAt=x\n` }],
        ['a non-decimal pid', { 'owner-abc': ownerFile('9e5', 'abc') }],
        ['a padded pid', { 'owner-abc': ownerFile(' 999999', 'abc') }],
        ['a malformed line', { 'owner-abc': `${ownerFile(999999, 'abc')}garbage\n` }],
        ['a missing createdAt', { 'owner-abc': 'pid=999999\ntoken=abc\n' }],
        ['an invalid createdAt', { 'owner-abc': 'pid=999999\ntoken=abc\ncreatedAt=not-a-date\n' }],
        ['an out-of-range pid', { 'owner-abc': ownerFile('9'.repeat(309), 'abc') }],
        ['a pid above 2^31-1', { 'owner-abc': ownerFile(2 ** 31, 'abc') }],
        ['a token mismatch', { 'owner-abc': ownerFile(999999, 'def') }],
        ['an empty owner file', { 'owner-abc': '' }],
        ['two owner entries', { 'owner-abc': ownerFile(999999, 'abc'), 'owner-def': ownerFile(999999, 'def') }],
        ['an unexpected entry', { 'notes.txt': 'hello' }],
    ])('fails closed on %s and preserves the lock', (_label, entries) => {
        const outDir = makeOutDir('atomic-write-refuse-', { 'A.BIN': 'keep' });
        const lockPath = writeLock(outDir, entries);

        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('should-not-overwrite') },
                { isProcessAlive: (pid) => pid === process.pid },
            ),
        ).toThrow(/Another extraction is already writing.*delete .*\.extract\.lock/i);
        expect(read(outDir, 'A.BIN')).toBe('keep');
        expect(fs.readdirSync(lockPath).sort()).toEqual(Object.keys(entries).sort());
        expect(listing(outDir)).toEqual(['.extract.lock', 'A.BIN']);
    });

    it('fails closed on a regular-file .extract.lock from an older version', () => {
        const outDir = makeOutDir('atomic-write-legacy-lock-', { 'A.BIN': 'keep', '.extract.lock': 'pid=999999\n' });

        expect(() =>
            writeFilesAtomically(outDir, { 'A.BIN': toBuf('should-not-overwrite') }, { isProcessAlive: () => false }),
        ).toThrow(/Another extraction is already writing.*delete .*\.extract\.lock/i);
        expect(read(outDir, '.extract.lock')).toBe('pid=999999\n');
        expect(listing(outDir)).toEqual(['.extract.lock', 'A.BIN']);
    });

    it('keeps the contention error and warns when the lock staging directory cannot be removed', () => {
        const outDir = makeOutDir('atomic-write-stage-cleanup-', { 'A.BIN': 'keep' });
        writeLock(outDir, { 'owner-abc': ownerFile(process.pid, 'abc') });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('x') },
                {
                    rmSync: (targetPath, options) => {
                        if (path.basename(targetPath).startsWith('.lock-stage-')) {
                            throw Object.assign(new Error('cleanup denied'), { code: 'EACCES' });
                        }
                        rmSync(targetPath, options);
                    },
                },
            ),
        ).toThrow(/Another extraction is already writing.*held by live pid/i);
        expect(warn).toHaveBeenCalledWith(
            expect.stringMatching(/lock staging directory .*\.lock-stage-.*cleanup denied/),
        );
        expect(read(outDir, 'A.BIN')).toBe('keep');
    });

    it('never deletes a pre-existing lock staging directory it did not create', () => {
        const outDir = makeOutDir('atomic-write-stage-exists-', { 'A.BIN': 'keep' });
        let stageDir = '';

        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('x') },
                {
                    mkdirSync: (targetPath, options) => {
                        if (path.basename(targetPath).startsWith('.lock-stage-')) {
                            stageDir = targetPath; // someone else already owns this staging directory
                            fs.mkdirSync(targetPath);
                            fs.writeFileSync(path.join(targetPath, 'theirs'), 'not ours');
                        }
                        fs.mkdirSync(targetPath, options);
                    },
                },
            ),
        ).toThrow(expect.objectContaining({ code: 'EEXIST' }));
        expect(read(stageDir, 'theirs')).toBe('not ours');
        expect(read(outDir, 'A.BIN')).toBe('keep');
        expect(fs.existsSync(path.join(outDir, '.extract.lock'))).toBe(false);
    });

    it('returns the summary and keeps the next owner when rmdir reports EEXIST during the release handoff', () => {
        const outDir = makeOutDir('atomic-write-handoff-', { 'A.BIN': 'old' });
        const lockPath = path.join(outDir, '.extract.lock');
        const nextOwner = ownerFile(process.pid, 'feed');

        const summary = writeFilesAtomically(
            outDir,
            { 'A.BIN': toBuf('new') },
            {
                rmdirSync: (targetPath) => {
                    // The next run publishes its lock between our owner unlink and our rmdir.
                    fs.rmdirSync(targetPath);
                    writeLock(outDir, { 'owner-feed': nextOwner });
                    throw Object.assign(new Error('directory not empty'), { code: 'EEXIST' });
                },
            },
        );

        expect(summary.map((entry) => entry.name)).toEqual(['A.BIN']);
        expect(read(outDir, 'A.BIN')).toBe('new');
        expect(fs.readdirSync(lockPath)).toEqual(['owner-feed']);
        expect(read(lockPath, 'owner-feed')).toBe(nextOwner);
    });

    it('throws a lock-path error with cause when release fails after publication', () => {
        const outDir = makeOutDir('atomic-write-release-err-', { 'A.BIN': 'old' });
        const releaseError = Object.assign(new Error('i/o error'), { code: 'EIO' });
        let thrown: unknown;
        try {
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('new') },
                {
                    rmdirSync: () => {
                        throw releaseError;
                    },
                },
            );
        } catch (error) {
            thrown = error;
        }

        expect((thrown as Error).message).toMatch(/Could not release .*\.extract\.lock: i\/o error/);
        expect((thrown as Error).cause).toBe(releaseError);
        expect(read(outDir, 'A.BIN')).toBe('new');
    });

    it('warns about a failed release without masking the error already unwinding', () => {
        const outDir = makeOutDir('atomic-write-release-unwind-', { 'A.BIN': 'old' });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('new') },
                {
                    writeFileSync: () => {
                        throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
                    },
                    rmdirSync: () => {
                        throw Object.assign(new Error('i/o error'), { code: 'EIO' });
                    },
                },
            ),
        ).toThrow('No space left on device');
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/Could not release .*\.extract\.lock: i\/o error/));
        expect(read(outDir, 'A.BIN')).toBe('old');
    });
});
