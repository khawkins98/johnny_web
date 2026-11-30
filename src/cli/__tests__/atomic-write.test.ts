import fs, { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupAllSandboxes, createTempSandbox } from '../../../test/e2e/support/cli-sandbox.ts';
import { writeFilesAtomically } from '../atomic-write.ts';

const toBuf = (text: string): ArrayBuffer => {
    const bytes = new TextEncoder().encode(text);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

const read = (dir: string, name: string): string => fs.readFileSync(path.join(dir, name), 'utf8');
const listing = (dir: string): string[] => fs.readdirSync(dir).sort();

const makeOutDir = (prefix: string, existing: Record<string, string> = {}): string => {
    const outDir = createTempSandbox(prefix).path('out');
    fs.mkdirSync(outDir, { recursive: true });
    for (const [name, text] of Object.entries(existing)) fs.writeFileSync(path.join(outDir, name), text);
    return outDir;
};

describe('writeFilesAtomically', () => {
    afterEach(() => {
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

    it('rejects a directory destination before touching any file', () => {
        const outDir = makeOutDir('atomic-write-dir-', { 'RESOURCE.MAP': 'old-map', 'SCRANTIC.SCR': 'old-snd' });
        fs.mkdirSync(path.join(outDir, 'RESOURCE.001'));

        expect(() =>
            writeFilesAtomically(outDir, {
                'RESOURCE.MAP': toBuf('new-map'),
                'RESOURCE.001': toBuf('new-arc'),
                'SCRANTIC.SCR': toBuf('new-snd'),
            }),
        ).toThrow(/Cannot overwrite non-file destination/i);

        expect(read(outDir, 'RESOURCE.MAP')).toBe('old-map');
        expect(read(outDir, 'SCRANTIC.SCR')).toBe('old-snd');
        expect(fs.lstatSync(path.join(outDir, 'RESOURCE.001')).isDirectory()).toBe(true);
        expect(listing(outDir)).toEqual(['RESOURCE.001', 'RESOURCE.MAP', 'SCRANTIC.SCR']);
    });

    it.each([
        [{ 'RESOURCE.MAP': 'upper', 'resource.map': 'lower' }, /Duplicate destination path/i],
        [{ '.extract.lock': 'x' }, /Invalid destination filename/i],
        [{ '.EXTRACT.LOCK': 'x' }, /Invalid destination filename/i],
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

    it('surfaces rollback failure details, keeps the backup and lock, and preserves the original error as cause', () => {
        const outDir = makeOutDir('atomic-write-rollback-err-', { 'A.BIN': 'orig-A', 'B.BIN': 'orig-B' });
        const publishError = Object.assign(new Error('simulated publish crash'), { code: 'EIO' });
        let thrown: unknown;
        try {
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('new-A'), 'B.BIN': toBuf('new-B') },
                {
                    renameSync: (oldPath, newPath) => {
                        if (path.basename(oldPath).startsWith('.tmp-') && path.basename(newPath) === 'B.BIN')
                            throw publishError;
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
        const message = (thrown as Error).message;
        expect((thrown as Error).cause).toBe(publishError);
        expect(message).toMatch(/simulated publish crash/i);
        expect(message).toMatch(/rollback incomplete/i);
        expect(message).toMatch(/\.bak-.*-A\.BIN/);
        expect(message).toMatch(/restore denied/i);
        expect(message).toMatch(/keeping .*\.extract\.lock.* for recovery/i);

        expect(read(outDir, 'B.BIN')).toBe('orig-B');
        const files = listing(outDir);
        expect(files).toContain('.extract.lock');
        const backup = files.find((name) => name.startsWith('.bak-') && name.endsWith('-A.BIN'));
        expect(backup && read(outDir, backup)).toBe('orig-A');
        expect(files.some((name) => name.startsWith('.tmp-'))).toBe(false);

        // The retained lock blocks a silent overwrite of the mixed state.
        expect(() => writeFilesAtomically(outDir, { 'A.BIN': toBuf('x') })).toThrow(
            /Another extraction is already writing/i,
        );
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
                        ).toThrow(/Another extraction is already writing/i);
                    }
                },
            },
        );

        expect(overlappingAttempted).toBe(true);
        expect(read(outDir, 'A.BIN')).toBe('genA-1');
        expect(read(outDir, 'B.BIN')).toBe('genA-2');
        expect(listing(outDir)).toEqual(['A.BIN', 'B.BIN']);
    });

    it('reclaims a dead-PID lock and sweeps that run’s temp files, leaving unrelated files alone', () => {
        const outDir = makeOutDir('atomic-write-stale-', {
            '.extract.lock': 'pid=999999\ntoken=deadbeef\ncreatedAt=2026-01-01T00:00:00.000Z\n',
            '.tmp-deadbeef-0-A.BIN': 'half-written',
            '.tmp-cafe-0-A.BIN': 'someone-else',
        });

        const summary = writeFilesAtomically(outDir, { 'A.BIN': toBuf('fresh') }, { isProcessAlive: () => false });

        expect(summary).toHaveLength(1);
        expect(read(outDir, 'A.BIN')).toBe('fresh');
        expect(listing(outDir)).toEqual(['.tmp-cafe-0-A.BIN', 'A.BIN']);
    });

    it('puts back a lock that another contender re-acquired during our dead-PID reclaim', () => {
        const outDir = makeOutDir('atomic-write-race-', { 'A.BIN': 'keep', '.extract.lock': 'pid=999999\n' });
        const lockPath = path.join(outDir, '.extract.lock');
        const winnerLock = `pid=${process.pid}\ntoken=abc123\n`;

        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('loser') },
                {
                    isProcessAlive: () => {
                        // A faster contender reclaims and re-locks between our read and our rename.
                        fs.writeFileSync(lockPath, winnerLock);
                        return false;
                    },
                },
            ),
        ).toThrow(/Another extraction is already writing.*changed during reclaim/i);
        expect(read(outDir, '.extract.lock')).toBe(winnerLock);
        expect(read(outDir, 'A.BIN')).toBe('keep');
        expect(listing(outDir)).toEqual(['.extract.lock', 'A.BIN']);
    });

    it.each([
        ['a live owner PID', `pid=${process.pid}\ncreatedAt=2026-01-01T00:00:00.000Z\n`],
        ['an empty lock', ''],
        ['a malformed lock', 'garbage\n'],
        ['a non-numeric PID', 'pid=abc\n'],
    ])('fails closed on %s and preserves the lock', (_label, lockContent) => {
        const outDir = makeOutDir('atomic-write-refuse-', { 'A.BIN': 'keep', '.extract.lock': lockContent });

        expect(() =>
            writeFilesAtomically(
                outDir,
                { 'A.BIN': toBuf('should-not-overwrite') },
                { isProcessAlive: (pid) => pid === process.pid },
            ),
        ).toThrow(/Another extraction is already writing.*delete .*\.extract\.lock/i);
        expect(read(outDir, 'A.BIN')).toBe('keep');
        expect(read(outDir, '.extract.lock')).toBe(lockContent);
        expect(listing(outDir)).toEqual(['.extract.lock', 'A.BIN']);
    });
});
