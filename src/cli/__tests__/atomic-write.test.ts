import fs, { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupAllSandboxes, createTempSandbox } from '../../../test/e2e/support/cli-sandbox.ts';
import { writeFilesAtomically } from '../atomic-write.ts';

const toBuf = (text: string): ArrayBuffer => {
    const bytes = new TextEncoder().encode(text);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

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
});
