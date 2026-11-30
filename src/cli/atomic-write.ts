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
    readonly existed: boolean;
    staged: boolean;
    backedUp: boolean;
    published: boolean;
}

type TransactionPhase = 'swapping' | 'committed';

interface TransactionTarget {
    readonly name: string;
    readonly existed: boolean;
}

interface LockMetadata {
    readonly pid: number;
    readonly token: string | null;
    readonly phase: TransactionPhase | null;
    readonly targets: readonly TransactionTarget[] | null;
}

interface AcquiredLock {
    readonly token: string;
    readonly metadataWritten: boolean;
}

const isMissingPathError = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';

const isAlreadyExistsError = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'EEXIST';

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

const parseTransactionTargets = (rawTargets: string | undefined): readonly TransactionTarget[] | null => {
    if (!rawTargets) return null;
    try {
        const parsed: unknown = JSON.parse(rawTargets);
        if (!Array.isArray(parsed)) return null;
        const targets: TransactionTarget[] = [];
        for (const item of parsed) {
            if (typeof item !== 'object' || item === null) return null;
            const candidate = item as { name?: unknown; existed?: unknown };
            if (typeof candidate.name !== 'string' || typeof candidate.existed !== 'boolean') return null;
            if (sanitizeTargetName(candidate.name) !== candidate.name) return null;
            targets.push({ name: candidate.name, existed: candidate.existed });
        }
        return targets;
    } catch {
        return null;
    }
};

const parseLockMetadata = (content: string): LockMetadata | null => {
    const pidMatch = /^pid=(\d+)\r?\n/m.exec(content);
    const createdAtMatch = /^createdAt=[^\r\n]+\r?\n/m.exec(content);
    if (!pidMatch || !createdAtMatch) return null;
    const pid = Number.parseInt(pidMatch[1]!, 10);
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    const tokenMatch = /^token=([^\r\n]+)\r?\n/m.exec(content);
    const phaseMatch = /^phase=(swapping|committed)\r?\n/m.exec(content);
    const targetsMatch = /^targets=([^\r\n]+)\r?\n/m.exec(content);
    return {
        pid,
        token: tokenMatch ? tokenMatch[1]! : null,
        phase: phaseMatch ? (phaseMatch[1] as TransactionPhase) : null,
        targets: parseTransactionTargets(targetsMatch?.[1]),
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

const updateLockPhase = (
    targetDir: string,
    lockPath: string,
    token: string,
    phase: TransactionPhase,
    targets: readonly TransactionTarget[],
    ops: AtomicWriteFsOps,
): void => {
    const payload = `pid=${process.pid}\ntoken=${token}\ncreatedAt=${new Date().toISOString()}\nphase=${phase}\ntargets=${JSON.stringify(targets)}\n`;
    const tmpLockPath = path.join(targetDir, `.lock-phase-${token}-${phase}`);
    try {
        ops.writeFileSync(tmpLockPath, Buffer.from(payload, 'utf8'));
        ops.renameSync(tmpLockPath, lockPath);
    } catch (error) {
        try {
            ops.rmSync(tmpLockPath, { force: true });
        } catch {
            // Best-effort cleanup of temp lock-phase file.
        }
        throw error;
    }
};

const lockContentionError = (targetDir: string, lockDetail: string, cause?: unknown): Error =>
    new Error(
        `Another extraction is already writing to ${targetDir} (${lockDetail} exists). Retry after it finishes, or delete the stale lockfile(s) if no extraction is running.`,
        cause !== undefined ? { cause } : undefined,
    );

const cleanupLockPhaseArtifacts = (targetDir: string, token: string, ops: AtomicWriteFsOps): void => {
    for (const phase of ['swapping', 'committed'] as const) {
        try {
            ops.rmSync(path.join(targetDir, `.lock-phase-${token}-${phase}`), { force: true });
        } catch {
            // Best-effort cleanup of temp lock-phase files.
        }
    }
};

const recoverAbandonedTransaction = (targetDir: string, metadata: LockMetadata, ops: AtomicWriteFsOps): void => {
    const { token, phase, targets } = metadata;
    if (!token) return;

    if (phase === 'committed' && targets) {
        for (let index = 0; index < targets.length; index += 1) {
            const target = targets[index]!;
            for (const artifactPrefix of ['.bak-', '.tmp-'] as const) {
                try {
                    ops.rmSync(path.join(targetDir, `${artifactPrefix}${token}-${index}-${target.name}`), {
                        force: true,
                    });
                } catch {
                    // Best-effort cleanup of already-committed transaction artifacts.
                }
            }
        }
    } else if (phase === 'swapping' && targets) {
        for (let index = targets.length - 1; index >= 0; index -= 1) {
            const target = targets[index]!;
            const targetPath = path.join(targetDir, target.name);
            const backupPath = path.join(targetDir, `.bak-${token}-${index}-${target.name}`);
            if (target.existed) {
                try {
                    ops.renameSync(backupPath, targetPath);
                } catch (error) {
                    if (!isMissingPathError(error)) throw error;
                }
            } else {
                ops.rmSync(targetPath, { force: true });
            }
        }
        for (let index = 0; index < targets.length; index += 1) {
            const target = targets[index]!;
            try {
                ops.rmSync(path.join(targetDir, `.tmp-${token}-${index}-${target.name}`), { force: true });
            } catch {
                // Best-effort cleanup of abandoned staging files.
            }
        }
    } else if (!phase) {
        try {
            const tmpPrefix = `.tmp-${token}-`;
            for (const entry of ops.readdirSync(targetDir)) {
                if (!entry.startsWith(tmpPrefix)) continue;
                try {
                    ops.rmSync(path.join(targetDir, entry), { force: true });
                } catch {
                    // Best-effort cleanup of abandoned preflight staging files.
                }
            }
        } catch {
            // Best-effort directory scan; no target files were touched before `swapping`.
        }
    }

    cleanupLockPhaseArtifacts(targetDir, token, ops);
};

const inspectAndClearStaleLock = (
    targetDir: string,
    lockPath: string,
    ops: AtomicWriteFsOps,
    originalError: unknown,
): void => {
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
    if (!lockExists) return;

    let content = '';
    try {
        content = ops.readFileSync(lockPath, 'utf8');
    } catch (error) {
        if (!isMissingPathError(error)) throw error;
        lockExists = false;
    }
    if (!lockExists) return;

    const metadata = parseLockMetadata(content);
    if (!metadata || ops.isProcessAlive(metadata.pid)) {
        throw lockContentionError(targetDir, lockPath, originalError);
    }

    // Recover the dead transaction while `.extract.lock` still records its state so an
    // interrupted recovery or failed preflight never loses transaction identity or backups.
    recoverAbandonedTransaction(targetDir, metadata, ops);

    const stalePath = path.join(targetDir, `.stale-lock-${process.pid}-${Date.now()}-${nonceCounter++}`);
    try {
        ops.renameSync(lockPath, stalePath);
    } catch (error) {
        if (!isMissingPathError(error)) throw error;
        return;
    }
    try {
        ops.rmSync(stalePath, { force: true });
    } catch {
        // Ownership has moved off `lockPath`; ignore best-effort cleanup errors.
    }
};

const reclaimAndAcquireLock = (
    targetDir: string,
    lockPath: string,
    token: string,
    ops: AtomicWriteFsOps,
    originalError: unknown,
): boolean => {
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
        inspectAndClearStaleLock(targetDir, lockPath, ops, originalError);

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
        return writeLockMetadata(lockFd, token, ops);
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
        };
    } catch (error) {
        if (!isAlreadyExistsError(error)) {
            throw error;
        }
        return {
            token,
            metadataWritten: reclaimAndAcquireLock(targetDir, lockPath, token, ops, error),
        };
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

/**
 * Write a complete set of extracted files into `targetDir` under an exclusive
 * directory lock (`.extract.lock`), serializing stale-lock recovery through
 * `.extract.lock.reclaim`. Preflights all destinations, stages payloads into
 * temp files, records `swapping`/`committed` transaction phases in `.extract.lock`,
 * backs up replaced targets, and rolls back on any in-process error.
 *
 * Crash & fail-closed guarantees:
 * - Hard termination (`SIGKILL` / power loss) mid-swap cannot run the in-process
 *   rollback handler and leaves `.extract.lock` with `phase` + `targets` + exact
 *   token; when a later run reclaims the dead lock under `.extract.lock.reclaim`,
 *   it restores backups (for `swapping`) or removes leftover backup/temp artifacts
 *   (for `committed`) before removing `.extract.lock`.
 * - If an in-process rollback itself fails to restore every target, `.extract.lock`
 *   is intentionally kept in `phase=swapping` so the next run after process exit
 *   recovers surviving backups instead of admitting a writer onto mixed generations.
 * - Once `phase=committed` is published, post-commit `.bak-*` removal is best-effort
 *   (outside target filenames) and individual `.bak-*` unlink failures leave backups
 *   harmlessly outside the target filenames once `.extract.lock` is released.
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
    let keepLockForRecovery = false;

    try {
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
            let existed = false;
            try {
                const stat = ops.lstatSync(targetPath);
                if (!stat.isFile()) {
                    throw new Error(`Cannot overwrite non-file destination: ${targetPath}`);
                }
                existed = true;
            } catch (error) {
                if (!isMissingPathError(error)) throw error;
            }

            staged.push({
                name: safeName,
                targetPath,
                tmpPath: path.join(targetDir, `.tmp-${lock.token}-${index}-${safeName}`),
                backupPath: path.join(targetDir, `.bak-${lock.token}-${index}-${safeName}`),
                data,
                existed,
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

            const transactionTargets: readonly TransactionTarget[] = staged.map(({ name, existed }) => ({
                name,
                existed,
            }));
            updateLockPhase(targetDir, lockPath, lock.token, 'swapping', transactionTargets, ops);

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

            updateLockPhase(targetDir, lockPath, lock.token, 'committed', transactionTargets, ops);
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
                keepLockForRecovery = true;
                const primaryMessage = error instanceof Error ? error.message : String(error);
                throw new Error(
                    `${primaryMessage}; rollback incomplete (${rollbackErrors.join('; ')}); keeping ${lockPath} for recovery`,
                    { cause: error },
                );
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
        if (!keepLockForRecovery) {
            releaseDirectoryLock(lockPath, lock.token, lock.metadataWritten, ops);
        }
    }
};
