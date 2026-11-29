import {
    closeSync,
    lstatSync,
    mkdirSync,
    openSync,
    readdirSync,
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
    readonly readdirSync: (targetPath: string) => string[];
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
    readdirSync,
    closeSync,
    lstatSync,
    writeFileSync,
    renameSync,
    rmSync,
    isProcessAlive: isPidAlive,
};

let nonceCounter = 0;
const LOCK_FILENAME = '.extract.lock';
const RECLAIM_LOCK_FILENAME = '.extract.lock.reclaim';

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

interface LockMetadata {
    readonly pid: number;
    readonly token: string | null;
}

interface AcquiredLock {
    readonly token: string;
    readonly metadataWritten: boolean;
    readonly reclaimedPid: number | null;
}

const isMissingPathError = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';

const isAlreadyExistsError = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'EEXIST';

const parseLockMetadata = (content: string): LockMetadata | null => {
    const pidMatch = /^pid=(\d+)\r?\n/m.exec(content);
    const createdAtMatch = /^createdAt=[^\r\n]+\r?\n/m.exec(content);
    if (!pidMatch || !createdAtMatch) return null;
    const pid = Number.parseInt(pidMatch[1]!, 10);
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    const tokenMatch = /^token=([^\r\n]+)\r?\n/m.exec(content);
    return {
        pid,
        token: tokenMatch ? tokenMatch[1]! : null,
    };
};

const writeLockMetadata = (fd: number, token: string, ops: AtomicWriteFsOps): boolean => {
    let written = false;
    try {
        ops.writeSync(fd, `pid=${process.pid}\ntoken=${token}\ncreatedAt=${new Date().toISOString()}\n`);
        written = true;
    } catch {
        // Best-effort lockfile metadata for stale-lock diagnostics and recovery.
    } finally {
        try {
            ops.closeSync(fd);
        } catch {
            // Best-effort close of lockfile descriptor.
        }
    }
    return written;
};

const lockContentionError = (targetDir: string, lockDetail: string, cause?: unknown): Error =>
    new Error(
        `Another extraction is already writing to ${targetDir} (${lockDetail} exists). Retry after it finishes or remove the stale lockfile.`,
        cause !== undefined ? { cause } : undefined,
    );

const inspectAndClearStaleLock = (
    targetDir: string,
    lockPath: string,
    ops: AtomicWriteFsOps,
    originalError: unknown,
): number | null => {
    let lockExists = true;
    let stat: Pick<Stats, 'isFile'> | null = null;
    try {
        stat = ops.lstatSync(lockPath);
    } catch (error) {
        if (!isMissingPathError(error)) throw error;
        lockExists = false;
    }
    if (lockExists && stat && !stat.isFile()) {
        throw lockContentionError(targetDir, lockPath, originalError);
    }
    if (!lockExists) return null;

    let content = '';
    try {
        content = ops.readFileSync(lockPath, 'utf8');
    } catch (error) {
        if (!isMissingPathError(error)) throw error;
        lockExists = false;
    }
    if (!lockExists) return null;

    const metadata = parseLockMetadata(content);
    if (!metadata || ops.isProcessAlive(metadata.pid)) {
        throw lockContentionError(targetDir, lockPath, originalError);
    }

    const stalePath = path.join(targetDir, `.stale-lock-${process.pid}-${Date.now()}-${nonceCounter++}`);
    try {
        ops.renameSync(lockPath, stalePath);
    } catch (error) {
        if (!isMissingPathError(error)) throw error;
        return null;
    }
    try {
        ops.rmSync(stalePath, { force: true });
    } catch {
        // Ownership has moved off `lockPath`; ignore best-effort cleanup errors.
    }
    return metadata.pid;
};

const reclaimAndAcquireLock = (
    targetDir: string,
    lockPath: string,
    token: string,
    ops: AtomicWriteFsOps,
    originalError: unknown,
): { readonly metadataWritten: boolean; readonly reclaimedPid: number | null } => {
    const reclaimPath = path.join(targetDir, RECLAIM_LOCK_FILENAME);
    let reclaimFd: number;
    try {
        reclaimFd = ops.openSync(reclaimPath, 'wx');
    } catch (error) {
        if (isAlreadyExistsError(error)) {
            throw lockContentionError(targetDir, `${lockPath} / ${reclaimPath}`, originalError);
        }
        throw error;
    }
    writeLockMetadata(reclaimFd, token, ops);

    try {
        const reclaimedPid = inspectAndClearStaleLock(targetDir, lockPath, ops, originalError);

        let lockFd: number;
        try {
            lockFd = ops.openSync(lockPath, 'wx');
        } catch (error) {
            if (isAlreadyExistsError(error)) {
                throw lockContentionError(targetDir, lockPath, error);
            }
            throw error;
        }
        // Write PID/token/timestamp and close fd before releasing `.extract.lock.reclaim`
        // so the next contender always sees complete owner metadata under the mutex.
        return {
            metadataWritten: writeLockMetadata(lockFd, token, ops),
            reclaimedPid,
        };
    } finally {
        try {
            ops.rmSync(reclaimPath, { force: true });
        } catch {
            // Best-effort cleanup of stale-lock reclaim mutex.
        }
    }
};

const acquireDirectoryLock = (targetDir: string, lockPath: string, ops: AtomicWriteFsOps): AcquiredLock => {
    const token = `${process.pid}-${Date.now()}-${nonceCounter++}`;
    try {
        const lockFd = ops.openSync(lockPath, 'wx');
        return {
            token,
            metadataWritten: writeLockMetadata(lockFd, token, ops),
            reclaimedPid: null,
        };
    } catch (error) {
        if (!isAlreadyExistsError(error)) {
            throw error;
        }
        const reclaimed = reclaimAndAcquireLock(targetDir, lockPath, token, ops, error);
        return {
            token,
            metadataWritten: reclaimed.metadataWritten,
            reclaimedPid: reclaimed.reclaimedPid,
        };
    }
};

const sweepReclaimedOrphans = (targetDir: string, deadPid: number, ops: AtomicWriteFsOps): void => {
    try {
        const tmpPrefix = `.tmp-${deadPid}-`;
        const bakPrefix = `.bak-${deadPid}-`;
        for (const entry of ops.readdirSync(targetDir)) {
            if (!entry.startsWith(tmpPrefix) && !entry.startsWith(bakPrefix)) continue;
            try {
                ops.rmSync(path.join(targetDir, entry), { force: true });
            } catch {
                // Best-effort cleanup of crashed-process orphan files.
            }
        }
    } catch {
        // Best-effort directory scan; target files are already committed.
    }
};

const releaseDirectoryLock = (
    lockPath: string,
    token: string,
    metadataWritten: boolean,
    ops: AtomicWriteFsOps,
): void => {
    if (metadataWritten) {
        try {
            const parsed = parseLockMetadata(ops.readFileSync(lockPath, 'utf8'));
            if (parsed?.token && parsed.token !== token) {
                return;
            }
        } catch (error) {
            if (isMissingPathError(error)) return;
        }
    }
    try {
        ops.rmSync(lockPath, { force: true });
    } catch {
        // Best-effort removal of directory lockfile
    }
};

const sanitizeTargetName = (name: string): string => {
    const safeName = path.basename(name.replace(/\\/g, '/'));
    if (!safeName || safeName === '.' || safeName === '..') {
        throw new Error(`Invalid destination filename: ${name}`);
    }
    const lowerName = safeName.toLowerCase();
    if (lowerName === LOCK_FILENAME || lowerName === RECLAIM_LOCK_FILENAME) {
        throw new Error(`Reserved destination filename: ${safeName}`);
    }
    return safeName;
};

/**
 * Write a complete set of extracted files into `targetDir` under an exclusive
 * directory lock (`.extract.lock`), serializing stale-lock recovery through
 * `.extract.lock.reclaim`. Preflights all destinations, stages payloads into
 * temp files, backs up replaced targets, and rolls back on any in-process error.
 *
 * Crash & fail-closed guarantees:
 * - Hard termination (`SIGKILL` / power loss) mid-swap cannot run the in-process
 *   rollback handler and leaves `.extract.lock` plus `.tmp-`/`.bak-` files until a
 *   subsequent run reclaims the dead-PID lock and sweeps its orphaned `.tmp-`/`.bak-`
 *   entries after committing the replacement files.
 * - Leftover `.extract.lock.reclaim` files, empty/incomplete lockfiles, and live or
 *   reused owner PIDs intentionally fail closed (requiring operator removal) so
 *   mutual exclusion is never weakened without OS `flock`.
 * - Individual POSIX renames still occur sequentially while `.extract.lock` is held;
 *   concurrent uncoordinated readers do not observe a single atomic directory snapshot.
 */
export const writeFilesAtomically = (
    targetDir: string,
    files: Record<string, ArrayBuffer>,
    fsOps: Partial<AtomicWriteFsOps> = {},
): AtomicWriteSummary[] => {
    const ops: AtomicWriteFsOps = { ...defaultFsOps, ...fsOps };
    ops.mkdirSync(targetDir, { recursive: true });

    const lockPath = path.join(targetDir, LOCK_FILENAME);
    const lock = acquireDirectoryLock(targetDir, lockPath, ops);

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
        if (lock.reclaimedPid !== null) {
            sweepReclaimedOrphans(targetDir, lock.reclaimedPid, ops);
        }

        return staged.map((entry) => ({
            name: entry.name,
            targetPath: entry.targetPath,
            byteLength: entry.data.byteLength,
        }));
    } finally {
        releaseDirectoryLock(lockPath, lock.token, lock.metadataWritten, ops);
    }
};
