import {
    closeSync,
    lstatSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
    writeSync,
} from 'node:fs';
import type { PathLike, Stats } from 'node:fs';
import path from 'node:path';

export interface AtomicWriteSummary {
    readonly name: string;
    readonly targetPath: string;
    readonly byteLength: number;
}

export interface AtomicWriteFsOps {
    readonly mkdirSync: (targetPath: string, options: { recursive: boolean }) => void;
    readonly openSync: (targetPath: PathLike, flags: string) => number;
    readonly writeSync: (fd: number, data: string) => number;
    readonly readFileSync: (targetPath: string, encoding: BufferEncoding) => string;
    readonly closeSync: (fd: number) => void;
    readonly lstatSync: (targetPath: string) => Pick<Stats, 'isFile'>;
    readonly writeFileSync: (targetPath: string, data: Uint8Array) => void;
    readonly renameSync: (oldPath: string, newPath: string) => void;
    readonly rmSync: (targetPath: string, options: { force: boolean }) => void;
    readonly isProcessAlive: (pid: number) => boolean;
}

const isPidAlive = (pid: number): boolean => {
    if (pid === process.pid) return true;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        const code = typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
        // ESRCH means the PID does not exist; EPERM or other errors indicate a live process in another context.
        return code !== 'ESRCH';
    }
};

const defaultFsOps: AtomicWriteFsOps = {
    mkdirSync,
    openSync,
    writeSync,
    readFileSync,
    closeSync,
    lstatSync,
    writeFileSync,
    renameSync,
    rmSync,
    isProcessAlive: isPidAlive,
};

let nonceCounter = 0;
const LOCK_FILENAME = '.extract.lock';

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

const parseLockPid = (content: string): number | null => {
    const match = /^pid=(\d+)$/m.exec(content);
    if (!match) return null;
    const pid = Number.parseInt(match[1]!, 10);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
};

const tryReclaimStaleLock = (targetDir: string, lockPath: string, ops: AtomicWriteFsOps): boolean => {
    let stat: Pick<Stats, 'isFile'>;
    try {
        stat = ops.lstatSync(lockPath);
    } catch (error) {
        return isMissingPathError(error);
    }
    if (!stat.isFile()) return false;

    let pid: number | null;
    try {
        pid = parseLockPid(ops.readFileSync(lockPath, 'utf8'));
    } catch (error) {
        return isMissingPathError(error);
    }
    if (pid === null || ops.isProcessAlive(pid)) {
        return false;
    }

    const stalePath = path.join(targetDir, `.stale-lock-${process.pid}-${Date.now()}-${nonceCounter++}`);
    try {
        ops.renameSync(lockPath, stalePath);
    } catch (error) {
        // Another writer cleared the stale lock concurrently; retry exclusive creation once.
        return isMissingPathError(error);
    }
    try {
        ops.rmSync(stalePath, { force: true });
    } catch {
        // Ownership has moved off `lockPath`; ignore best-effort cleanup errors.
    }
    return true;
};

const acquireDirectoryLock = (targetDir: string, lockPath: string, ops: AtomicWriteFsOps): void => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
        let lockFd: number;
        try {
            lockFd = ops.openSync(lockPath, 'wx');
        } catch (error) {
            const code =
                typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
            if (code !== 'EEXIST') {
                throw error;
            }
            if (attempt === 0 && tryReclaimStaleLock(targetDir, lockPath, ops)) {
                continue;
            }
            throw new Error(
                `Another extraction is already writing to ${targetDir} (${lockPath} exists). Retry after it finishes or remove the stale lockfile.`,
                { cause: error },
            );
        }
        try {
            ops.writeSync(lockFd, `pid=${process.pid}\ncreatedAt=${new Date().toISOString()}\n`);
        } catch {
            // Best-effort lockfile metadata for stale-lock diagnostics and recovery.
        }
        try {
            ops.closeSync(lockFd);
        } catch {
            // Best-effort close of lockfile descriptor
        }
        return;
    }
};

const sanitizeTargetName = (name: string): string => {
    const safeName = path.basename(name.replace(/\\/g, '/'));
    if (!safeName || safeName === '.' || safeName === '..') {
        throw new Error(`Invalid destination filename: ${name}`);
    }
    if (safeName.toLowerCase() === LOCK_FILENAME) {
        throw new Error(`Reserved destination filename: ${safeName}`);
    }
    return safeName;
};

/**
 * Write a complete set of extracted files into `targetDir` under an exclusive
 * directory lock (`.extract.lock`). Preflights all destinations, stages payloads
 * into temp files, backs up replaced targets, and rolls back on any error so
 * overlapping or failed extractions never leave mixed-generation files behind.
 *
 * Note: Individual POSIX renames still occur sequentially while the directory
 * lock is held; concurrent uncoordinated readers are not isolated as a single
 * filesystem snapshot during the brief swap window.
 */
export const writeFilesAtomically = (
    targetDir: string,
    files: Record<string, ArrayBuffer>,
    fsOps: Partial<AtomicWriteFsOps> = {},
): AtomicWriteSummary[] => {
    const ops: AtomicWriteFsOps = { ...defaultFsOps, ...fsOps };
    ops.mkdirSync(targetDir, { recursive: true });

    const lockPath = path.join(targetDir, LOCK_FILENAME);
    acquireDirectoryLock(targetDir, lockPath, ops);

    try {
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
                const stat = ops.lstatSync(targetPath);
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
                // Mark before writing so partial temp files created before an I/O error are still unlinked.
                entry.staged = true;
                ops.writeFileSync(entry.tmpPath, Buffer.from(entry.data));
            }

            for (const entry of staged) {
                try {
                    ops.renameSync(entry.targetPath, entry.backupPath);
                    entry.backedUp = true;
                } catch (error) {
                    if (!isMissingPathError(error)) throw error;
                }
            }

            for (const entry of staged) {
                ops.renameSync(entry.tmpPath, entry.targetPath);
                entry.published = true;
            }
        } catch (error) {
            const rollbackErrors: string[] = [];
            for (let i = staged.length - 1; i >= 0; i -= 1) {
                const entry = staged[i]!;
                if (entry.backedUp) {
                    try {
                        ops.renameSync(entry.backupPath, entry.targetPath);
                    } catch (rollbackError) {
                        const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
                        rollbackErrors.push(`restore ${entry.targetPath} from ${entry.backupPath}: ${detail}`);
                    }
                } else if (entry.published) {
                    try {
                        ops.rmSync(entry.targetPath, { force: true });
                    } catch (rollbackError) {
                        const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
                        rollbackErrors.push(`remove newly published ${entry.targetPath}: ${detail}`);
                    }
                }
            }
            for (const entry of staged) {
                if (!entry.staged) continue;
                try {
                    ops.rmSync(entry.tmpPath, { force: true });
                } catch {
                    // Best-effort cleanup of temp staging files
                }
            }
            if (rollbackErrors.length > 0) {
                const primaryMessage = error instanceof Error ? error.message : String(error);
                throw new Error(`${primaryMessage}; rollback incomplete (${rollbackErrors.join('; ')})`, {
                    cause: error,
                });
            }
            throw error;
        }

        for (const entry of staged) {
            if (!entry.backedUp) continue;
            try {
                ops.rmSync(entry.backupPath, { force: true });
            } catch {
                // Backups are outside the target filenames once all files are committed
            }
        }

        return staged.map((entry) => ({
            name: entry.name,
            targetPath: entry.targetPath,
            byteLength: entry.data.byteLength,
        }));
    } finally {
        try {
            ops.rmSync(lockPath, { force: true });
        } catch {
            // Best-effort removal of directory lockfile
        }
    }
};
