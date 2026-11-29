import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';

export interface AtomicWriteSummary {
    readonly name: string;
    readonly targetPath: string;
    readonly byteLength: number;
}

export interface AtomicWriteFsOps {
    readonly mkdirSync: (targetPath: string, options: { recursive: boolean }) => void;
    readonly lstatSync: (targetPath: string) => Pick<Stats, 'isFile'>;
    readonly writeFileSync: (targetPath: string, data: Uint8Array) => void;
    readonly renameSync: (oldPath: string, newPath: string) => void;
    readonly rmSync: (targetPath: string, options: { force: boolean }) => void;
}

const defaultFsOps: AtomicWriteFsOps = {
    mkdirSync,
    lstatSync,
    writeFileSync,
    renameSync,
    rmSync,
};

let nonceCounter = 0;

interface StagedEntry {
    readonly name: string;
    readonly targetPath: string;
    readonly tmpPath: string;
    readonly backupPath: string;
    readonly data: ArrayBuffer;
    staged: boolean;
    backedUp: boolean;
    published: boolean;
}

const isMissingPathError = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';

const sanitizeTargetName = (name: string): string => {
    const safeName = path.basename(name.replace(/\\/g, '/'));
    if (!safeName || safeName === '.' || safeName === '..') {
        throw new Error(`Invalid destination filename: ${name}`);
    }
    return safeName;
};

/**
 * Write a complete set of extracted files into `targetDir` with destination
 * preflighting, per-file staging, backup of existing targets, and full
 * rollback if any step fails so partial generations are never left behind.
 */
export const writeFilesAtomically = (
    targetDir: string,
    files: Record<string, ArrayBuffer>,
    fsOps: AtomicWriteFsOps = defaultFsOps,
): AtomicWriteSummary[] => {
    fsOps.mkdirSync(targetDir, { recursive: true });

    const nonce = `${process.pid}-${Date.now()}-${nonceCounter++}`;
    const staged: StagedEntry[] = [];
    const seenTargets = new Set<string>();
    let index = 0;

    for (const [rawName, data] of Object.entries(files)) {
        const safeName = sanitizeTargetName(rawName);
        const targetPath = path.join(targetDir, safeName);
        const targetKey = targetPath.toLowerCase();
        if (seenTargets.has(targetKey)) {
            throw new Error(`Duplicate destination path: ${targetPath}`);
        }
        seenTargets.add(targetKey);

        // Preflight every destination before staging or modifying any file.
        try {
            const stat = fsOps.lstatSync(targetPath);
            if (!stat.isFile()) {
                throw new Error(`Cannot overwrite non-file destination: ${targetPath}`);
            }
        } catch (error) {
            if (!isMissingPathError(error)) throw error;
        }

        staged.push({
            name: safeName,
            targetPath,
            tmpPath: path.join(targetDir, `.tmp-${nonce}-${index}-${safeName}`),
            backupPath: path.join(targetDir, `.bak-${nonce}-${index}-${safeName}`),
            data,
            staged: false,
            backedUp: false,
            published: false,
        });
        index += 1;
    }

    try {
        for (const entry of staged) {
            fsOps.writeFileSync(entry.tmpPath, Buffer.from(entry.data));
            entry.staged = true;
        }

        for (const entry of staged) {
            try {
                fsOps.renameSync(entry.targetPath, entry.backupPath);
                entry.backedUp = true;
            } catch (error) {
                if (!isMissingPathError(error)) throw error;
            }
        }

        for (const entry of staged) {
            fsOps.renameSync(entry.tmpPath, entry.targetPath);
            entry.published = true;
        }
    } catch (error) {
        for (let i = staged.length - 1; i >= 0; i -= 1) {
            const entry = staged[i]!;
            if (entry.backedUp) {
                try {
                    fsOps.renameSync(entry.backupPath, entry.targetPath);
                } catch {
                    // Best-effort rollback of prior targets
                }
            } else if (entry.published) {
                try {
                    fsOps.rmSync(entry.targetPath, { force: true });
                } catch {
                    // Best-effort removal of newly published files
                }
            }
        }
        for (const entry of staged) {
            if (!entry.staged) continue;
            try {
                fsOps.rmSync(entry.tmpPath, { force: true });
            } catch {
                // Best-effort cleanup of temp staging files
            }
        }
        throw error;
    }

    for (const entry of staged) {
        if (!entry.backedUp) continue;
        try {
            fsOps.rmSync(entry.backupPath, { force: true });
        } catch {
            // Backups are outside the target filenames once all files are committed
        }
    }

    return staged.map((entry) => ({
        name: entry.name,
        targetPath: entry.targetPath,
        byteLength: entry.data.byteLength,
    }));
};
