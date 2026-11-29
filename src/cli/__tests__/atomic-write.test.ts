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
});
