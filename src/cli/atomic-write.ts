import { createHash } from 'node:crypto';
import {
    closeSync,
    linkSync,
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
    readonly readFileBytesSync: (targetPath: string) => Uint8Array;
    readonly readdirSync: (targetPath: string) => string[];
    readonly closeSync: (fd: number) => void;
    readonly lstatSync: (targetPath: string) => Pick<Stats, 'isFile'>;
    readonly linkSync: (existingPath: string, newPath: string) => void;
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
    readFileBytesSync: (targetPath) => readFileSync(targetPath),
    readdirSync,
    closeSync,
    lstatSync,
    linkSync,
    writeFileSync,
    renameSync,
    rmSync,
    isProcessAlive: isPidAlive,
};

let nonceCounter = 0;
const LOCK_FILENAME = '.extract.lock';
const RECLAIM_LOCK_FILENAME = '.extract.lock.reclaim';
const LOCK_INIT_PREFIX = '.lock-init-';
const RECLAIM_INIT_PREFIX = '.reclaim-init-';
const STALE_LOCK_PREFIX = '.stale-lock-';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const sha256Hex = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

interface StagedEntry {
    readonly name: string;
    readonly targetPath: string;
    readonly tmpPath: string;
    readonly backupPath: string;
    readonly data: ArrayBuffer;
    readonly sha256: string;
    staged: boolean;
    backedUp: boolean;
    published: boolean;
    unlinked: boolean;
}

const TRANSACTION_PHASES = ['backing-up', 'swapping', 'committed'] as const;
type TransactionPhase = (typeof TRANSACTION_PHASES)[number];
const isTransactionPhase = (value: string | undefined): value is TransactionPhase =>
    value === 'backing-up' || value === 'swapping' || value === 'committed';

interface TransactionTarget {
    readonly name: string;
    readonly existed: boolean;
    readonly sha256?: string;
}

type LockMetadata =
    | {
          readonly kind: 'legacy';
          readonly pid: number;
      }
    | {
          readonly kind: 'staging';
          readonly pid: number;
          readonly token: string;
      }
    | {
          readonly kind: 'transaction';
          readonly pid: number;
          readonly token: string;
          readonly phase: TransactionPhase;
          readonly targets: readonly TransactionTarget[];
      };

interface AcquiredLock {
    readonly token: string;
    readonly metadataWritten: boolean;
}

const SAFE_LOCK_TOKEN_RE = /^[A-Za-z0-9._-]+$/;
const ALLOWED_LOCK_FIELDS = new Set(['pid', 'token', 'createdAt', 'phase', 'targets']);

const isMissingPathError = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';

const isAlreadyExistsError = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'EEXIST';

const isSafeLockToken = (token: string): boolean =>
    token.length > 0 && token !== '.' && token !== '..' && SAFE_LOCK_TOKEN_RE.test(token);

const sanitizeTargetName = (name: string): string => {
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) {
        throw new Error(`Invalid destination filename: ${name}`);
    }
    const lowerName = name.toLowerCase();
    if (lowerName === LOCK_FILENAME || lowerName === RECLAIM_LOCK_FILENAME) {
        throw new Error(`Reserved destination filename: ${name}`);
    }
    return name;
};

const parseTransactionTargets = (rawTargets: string | undefined): readonly TransactionTarget[] | null => {
    if (!rawTargets) return null;
    try {
        const parsed: unknown = JSON.parse(rawTargets);
        if (!Array.isArray(parsed)) return null;
        const targets: TransactionTarget[] = [];
        const seenTargets = new Set<string>();
        for (const item of parsed) {
            if (typeof item !== 'object' || item === null) return null;
            const candidate = item as { name?: unknown; existed?: unknown; sha256?: unknown };
            if (typeof candidate.name !== 'string' || typeof candidate.existed !== 'boolean') return null;
            if (
                candidate.sha256 !== undefined &&
                (typeof candidate.sha256 !== 'string' || !SHA256_HEX_RE.test(candidate.sha256))
            ) {
                return null;
            }
            if (!candidate.existed && candidate.sha256 === undefined) {
                return null;
            }
            let safeName: string;
            try {
                safeName = sanitizeTargetName(candidate.name);
            } catch {
                return null;
            }
            if (safeName !== candidate.name) return null;
            const targetKey = safeName.toLowerCase();
            if (seenTargets.has(targetKey)) return null;
            seenTargets.add(targetKey);
            targets.push(
                candidate.sha256 !== undefined
                    ? { name: safeName, existed: candidate.existed, sha256: candidate.sha256 }
                    : { name: safeName, existed: candidate.existed },
            );
        }
        return targets;
    } catch {
        return null;
    }
};

const parseLockMetadata = (content: string): LockMetadata | null => {
    if (!content.endsWith('\n')) return null;
    const trimmed = content.replace(/\r?\n$/, '');
    if (trimmed.length === 0) return null;

    const fields = new Map<string, string>();
    for (const line of trimmed.split(/\r?\n/)) {
        const separatorIndex = line.indexOf('=');
        if (separatorIndex <= 0) return null;
        const key = line.slice(0, separatorIndex);
        if (!ALLOWED_LOCK_FIELDS.has(key) || fields.has(key)) return null;
        fields.set(key, line.slice(separatorIndex + 1));
    }

    const rawPid = fields.get('pid');
    const rawCreatedAt = fields.get('createdAt');
    if (!rawPid || !/^\d+$/.test(rawPid) || !rawCreatedAt) return null;
    const pid = Number.parseInt(rawPid, 10);
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;

    const rawToken = fields.get('token');
    if (rawToken !== undefined && !isSafeLockToken(rawToken)) return null;

    const rawPhase = fields.get('phase');
    const rawTargets = fields.get('targets');
    if (rawPhase === undefined && rawTargets === undefined) {
        return rawToken === undefined ? { kind: 'legacy', pid } : { kind: 'staging', pid, token: rawToken };
    }

    if (rawToken === undefined || !isTransactionPhase(rawPhase)) return null;
    const targets = parseTransactionTargets(rawTargets);
    if (!targets) return null;
    return { kind: 'transaction', pid, token: rawToken, phase: rawPhase, targets };
};

const isUnsupportedLinkError = (error: unknown): boolean => {
    const code = typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
    return code === 'EPERM' || code === 'ENOSYS' || code === 'EOPNOTSUPP';
};

const writeLockMetadataContent = (fd: number, payload: string, ops: AtomicWriteFsOps): boolean => {
    let written = false;
    try {
        ops.writeSync(fd, payload);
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

const createExclusiveLockFile = (
    targetDir: string,
    targetPath: string,
    initPrefix: string,
    token: string,
    ops: AtomicWriteFsOps,
): boolean => {
    const payload = `pid=${process.pid}\ntoken=${token}\ncreatedAt=${new Date().toISOString()}\n`;
    const initPath = path.join(targetDir, `${initPrefix}${token}-${nonceCounter++}`);
    const initFd = ops.openSync(initPath, 'wx');
    let written = false;
    try {
        ops.writeSync(initFd, payload);
        written = true;
    } finally {
        try {
            ops.closeSync(initFd);
        } catch {
            // Best-effort close of temp lock-init descriptor.
        }
        if (!written) {
            try {
                ops.rmSync(initPath, { force: true });
            } catch {
                // Best-effort cleanup of unwritten temp lock-init file.
            }
        }
    }

    try {
        // Publish via exclusive hard link so the lock file is never observable as zero bytes.
        ops.linkSync(initPath, targetPath);
        return true;
    } catch (error) {
        if (isUnsupportedLinkError(error)) {
            const fallbackFd = ops.openSync(targetPath, 'wx');
            return writeLockMetadataContent(fallbackFd, payload, ops);
        }
        throw error;
    } finally {
        try {
            ops.rmSync(initPath, { force: true });
        } catch {
            // Best-effort cleanup of temp lock-init file.
        }
    }
};

const updateLockPhase = (
    targetDir: string,
    lockPath: string,
    token: string,
    phase: TransactionPhase,
    targets: readonly TransactionTarget[],
    ops: AtomicWriteFsOps,
    pid: number = process.pid,
): void => {
    const payload = `pid=${pid}\ntoken=${token}\ncreatedAt=${new Date().toISOString()}\nphase=${phase}\ntargets=${JSON.stringify(targets)}\n`;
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

const lockContentionError = (targetDir: string, lockPath: string, cause?: unknown): Error =>
    new Error(
        `Another extraction is already writing to ${targetDir} (${lockPath} exists). Retry after it finishes; do not delete ${lockPath} while writes or recovery may be pending.`,
        cause !== undefined ? { cause } : undefined,
    );

const reclaimMutexContentionError = (
    targetDir: string,
    reclaimPath: string,
    lockPath: string,
    cause?: unknown,
): Error =>
    new Error(
        `Another extraction is already writing or recovering in ${targetDir} (${reclaimPath} exists). Confirm the reclaiming process has exited, delete only ${reclaimPath}, and retry with ${lockPath} intact so any pending journal recovery can run.`,
        cause !== undefined ? { cause } : undefined,
    );

const invalidLockJournalError = (targetDir: string, lockPath: string, cause?: unknown): Error =>
    new Error(
        `Another extraction is already writing to ${targetDir} or left a malformed lock/recovery journal (${lockPath}). Leaving ${lockPath} and any .bak-* files intact; verify no extraction is running and inspect or restore backups manually before removing ${lockPath}.`,
        cause !== undefined ? { cause } : undefined,
    );

const cleanupLockPhaseArtifacts = (targetDir: string, token: string, ops: AtomicWriteFsOps): void => {
    for (const phase of TRANSACTION_PHASES) {
        try {
            ops.rmSync(path.join(targetDir, `.lock-phase-${token}-${phase}`), { force: true });
        } catch {
            // Best-effort cleanup of temp lock-phase files.
        }
    }
};

const pathExists = (targetPath: string, ops: AtomicWriteFsOps): boolean => {
    try {
        ops.lstatSync(targetPath);
        return true;
    } catch (error) {
        if (isMissingPathError(error)) return false;
        throw error;
    }
};

const recoverAbandonedTransaction = (
    targetDir: string,
    lockPath: string,
    metadata: LockMetadata,
    ops: AtomicWriteFsOps,
): void => {
    if (metadata.kind === 'legacy') return;

    const { token } = metadata;
    if (metadata.kind === 'staging') {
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
            // Best-effort directory scan; no target files were touched before `backing-up`.
        }
        cleanupLockPhaseArtifacts(targetDir, token, ops);
        return;
    }

    const { phase, targets } = metadata;
    if (phase === 'committed') {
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
    } else if (phase === 'backing-up') {
        for (let index = targets.length - 1; index >= 0; index -= 1) {
            const target = targets[index]!;
            const targetPath = path.join(targetDir, target.name);
            const backupPath = path.join(targetDir, `.bak-${token}-${index}-${target.name}`);
            try {
                ops.renameSync(backupPath, targetPath);
            } catch (error) {
                if (!isMissingPathError(error)) throw error;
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
    } else {
        let promotedAny = false;
        const effectiveTargets = targets.map((target, index) => {
            if (target.existed) return target;
            const targetPath = path.join(targetDir, target.name);
            const backupPath = path.join(targetDir, `.bak-${token}-${index}-${target.name}`);
            const tmpPath = path.join(targetDir, `.tmp-${token}-${index}-${target.name}`);
            if (pathExists(backupPath, ops) || pathExists(tmpPath, ops)) {
                promotedAny = true;
                return { ...target, existed: true };
            }

            let targetStat: Pick<Stats, 'isFile'> | null = null;
            try {
                targetStat = ops.lstatSync(targetPath);
            } catch (error) {
                if (!isMissingPathError(error)) throw error;
            }
            if (!targetStat || !targetStat.isFile()) {
                promotedAny = true;
                return { ...target, existed: true };
            }

            if (target.sha256 !== undefined) {
                let targetBytes: Uint8Array | null = null;
                try {
                    targetBytes = ops.readFileBytesSync(targetPath);
                } catch (error) {
                    if (!isMissingPathError(error)) throw error;
                }
                if (!targetBytes || sha256Hex(targetBytes) !== target.sha256) {
                    promotedAny = true;
                    return { ...target, existed: true };
                }
            }
            return target;
        });
        if (promotedAny) {
            // Persist `existed: true` before consuming backups or unconsumed temp files so a second
            // reclaim or externally created file is never deleted.
            updateLockPhase(targetDir, lockPath, token, 'swapping', effectiveTargets, ops, metadata.pid);
        }

        for (let index = effectiveTargets.length - 1; index >= 0; index -= 1) {
            const target = effectiveTargets[index]!;
            const targetPath = path.join(targetDir, target.name);
            const backupPath = path.join(targetDir, `.bak-${token}-${index}-${target.name}`);
            try {
                ops.renameSync(backupPath, targetPath);
            } catch (error) {
                if (!isMissingPathError(error)) throw error;
                if (!target.existed) {
                    ops.rmSync(targetPath, { force: true });
                }
            }
        }
        if (effectiveTargets.some((target) => !target.existed)) {
            const finalizedTargets = effectiveTargets.map((target) => ({ ...target, existed: true }));
            updateLockPhase(targetDir, lockPath, token, 'swapping', finalizedTargets, ops, metadata.pid);
        }
        for (let index = 0; index < effectiveTargets.length; index += 1) {
            const target = effectiveTargets[index]!;
            try {
                ops.rmSync(path.join(targetDir, `.tmp-${token}-${index}-${target.name}`), { force: true });
            } catch {
                // Best-effort cleanup of abandoned staging files.
            }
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
        throw invalidLockJournalError(targetDir, lockPath, originalError);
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
    if (!metadata) {
        throw invalidLockJournalError(targetDir, lockPath, originalError);
    }
    if (ops.isProcessAlive(metadata.pid)) {
        throw lockContentionError(targetDir, lockPath, originalError);
    }

    // Recover the dead transaction while `.extract.lock` still records its state so an
    // interrupted recovery or failed preflight never loses transaction identity or backups.
    recoverAbandonedTransaction(targetDir, lockPath, metadata, ops);

    const stalePath = path.join(targetDir, `${STALE_LOCK_PREFIX}${process.pid}-${Date.now()}-${nonceCounter++}`);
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

const parseLeadingPidFromArtifact = (filename: string, prefix: string): number | null => {
    if (!filename.startsWith(prefix)) return null;
    const rest = filename.slice(prefix.length);
    const separatorIndex = rest.indexOf('-');
    if (separatorIndex <= 0) return null;
    const rawPid = rest.slice(0, separatorIndex);
    if (!/^\d+$/.test(rawPid)) return null;
    const pid = Number.parseInt(rawPid, 10);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
};

const cleanupDeadLockArtifacts = (targetDir: string, ops: AtomicWriteFsOps): void => {
    const reclaimPath = path.join(targetDir, RECLAIM_LOCK_FILENAME);
    try {
        const reclaimStat = ops.lstatSync(reclaimPath);
        if (reclaimStat.isFile()) {
            const parsed = parseLockMetadata(ops.readFileSync(reclaimPath, 'utf8'));
            if (parsed && !ops.isProcessAlive(parsed.pid)) {
                ops.rmSync(reclaimPath, { force: true });
            }
        }
    } catch {
        // Best-effort sweep of stranded dead reclaim mutex.
    }

    try {
        for (const entry of ops.readdirSync(targetDir)) {
            const ownerPid =
                parseLeadingPidFromArtifact(entry, STALE_LOCK_PREFIX) ??
                parseLeadingPidFromArtifact(entry, LOCK_INIT_PREFIX) ??
                parseLeadingPidFromArtifact(entry, RECLAIM_INIT_PREFIX);
            if (ownerPid !== null && !ops.isProcessAlive(ownerPid)) {
                try {
                    ops.rmSync(path.join(targetDir, entry), { force: true });
                } catch {
                    // Best-effort cleanup of stranded dead lock artifacts.
                }
            }
        }
    } catch {
        // Best-effort directory scan after lock acquisition.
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
    try {
        createExclusiveLockFile(targetDir, reclaimPath, RECLAIM_INIT_PREFIX, token, ops);
    } catch (error) {
        if (isAlreadyExistsError(error)) {
            throw reclaimMutexContentionError(targetDir, reclaimPath, lockPath, originalError);
        }
        throw error;
    }

    try {
        inspectAndClearStaleLock(targetDir, lockPath, ops, originalError);

        try {
            // Publish complete PID/token/timestamp before releasing `.extract.lock.reclaim`
            // so the next contender always sees complete owner metadata under the mutex.
            return createExclusiveLockFile(targetDir, lockPath, LOCK_INIT_PREFIX, token, ops);
        } catch (error) {
            if (isAlreadyExistsError(error)) {
                throw lockContentionError(targetDir, lockPath, error);
            }
            throw error;
        }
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
    let metadataWritten: boolean;
    try {
        metadataWritten = createExclusiveLockFile(targetDir, lockPath, LOCK_INIT_PREFIX, token, ops);
    } catch (error) {
        if (!isAlreadyExistsError(error)) {
            throw error;
        }
        metadataWritten = reclaimAndAcquireLock(targetDir, lockPath, token, ops, error);
    }
    cleanupDeadLockArtifacts(targetDir, ops);
    return { token, metadataWritten };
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
            if (!parsed || parsed.kind === 'legacy' || parsed.token !== token) {
                return;
            }
        } catch {
            return;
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
 * `.extract.lock.reclaim`. Lockfiles are materialized in temp files and published
 * atomically via `linkSync` so `.extract.lock` and `.extract.lock.reclaim` are
 * never observable empty, and any stranded dead-PID lock artifacts are swept after
 * acquisition. Preflights all destinations (rejecting path separators), stages
 * payloads into temp files, records `backing-up`/`swapping`/`committed` transaction
 * phases and payload SHA-256 digests in `.extract.lock`, backs up replaced targets,
 * and rolls back on any in-process error.
 *
 * Crash & fail-closed guarantees:
 * - Hard process termination (`SIGKILL` / process crash) cannot run the
 *   in-process rollback handler and leaves `.extract.lock` with `phase` + `targets` +
 *   exact token; when a later run reclaims the dead lock under `.extract.lock.reclaim`,
 *   `backing-up` restores any `.bak-*` files without unlinking destinations,
 *   `swapping` only unlinks a `!target.existed` destination when its required target
 *   `sha256` digest is present, no backup or unconsumed `.tmp-*` file exists, and
 *   its file digest matches the transaction's SHA-256 (durably persisting
 *   `existed: true` before consuming backups/temps and after unlinking), and
 *   `committed` cleans leftover backup/temp artifacts before removing `.extract.lock`.
 * - Payloads, journal files, and the containing directory are written and renamed
 *   without `fsync`; recovery targets process termination on an intact filesystem
 *   rather than abrupt power loss or storage-reordered crashes.
 * - If an in-process rollback itself fails to restore every target, `.extract.lock`
 *   and unconsumed `.tmp-*` evidence are preserved (and `swapping` targets updated to
 *   mark unpublished/unlinked entries `existed: true`) so the next run after process exit
 *   recovers surviving backups without deleting unrelated destinations.
 * - Once `phase=committed` is published, post-commit `.bak-*` removal is best-effort
 *   (outside target filenames) and individual `.bak-*` unlink failures leave backups
 *   harmlessly outside the target filenames once `.extract.lock` is released.
 * - Leftover `.extract.lock.reclaim` files, empty/malformed/incomplete lock journals,
 *   and live or reused owner PIDs intentionally fail closed (preserving backups and
 *   `.extract.lock` until the operator intervenes) so mutual exclusion is never
 *   weakened without OS `flock`.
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
                tmpPath: path.join(targetDir, `.tmp-${lock.token}-${index}-${safeName}`),
                backupPath: path.join(targetDir, `.bak-${lock.token}-${index}-${safeName}`),
                data,
                sha256: sha256Hex(new Uint8Array(data)),
                staged: false,
                backedUp: false,
                published: false,
                unlinked: false,
            });
            index += 1;
        }

        let currentPhase: TransactionPhase | null = null;
        try {
            for (const entry of staged) {
                // Mark before writing so partial temp files created before an I/O error are still unlinked.
                entry.staged = true;
                ops.writeFileSync(entry.tmpPath, Buffer.from(entry.data));
            }

            const backupTargets: readonly TransactionTarget[] = staged.map(({ name, sha256 }) => ({
                name,
                existed: true,
                sha256,
            }));
            updateLockPhase(targetDir, lockPath, lock.token, 'backing-up', backupTargets, ops);
            currentPhase = 'backing-up';

            for (const entry of staged) {
                try {
                    ops.renameSync(entry.targetPath, entry.backupPath);
                    entry.backedUp = true;
                } catch (error) {
                    if (!isMissingPathError(error)) throw error;
                }
            }

            const swapTargets: readonly TransactionTarget[] = staged.map(({ name, backedUp, sha256 }) => ({
                name,
                existed: backedUp,
                sha256,
            }));
            updateLockPhase(targetDir, lockPath, lock.token, 'swapping', swapTargets, ops);
            currentPhase = 'swapping';

            for (const entry of staged) {
                ops.renameSync(entry.tmpPath, entry.targetPath);
                entry.published = true;
            }

            updateLockPhase(targetDir, lockPath, lock.token, 'committed', swapTargets, ops);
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
                        entry.unlinked = true;
                    } catch (rollbackError) {
                        const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
                        rollbackErrors.push(`remove newly published ${entry.targetPath}: ${detail}`);
                    }
                }
            }
            if (rollbackErrors.length > 0) {
                keepLockForRecovery = true;
                if (currentPhase === 'swapping') {
                    try {
                        const recoveryTargets: readonly TransactionTarget[] = staged.map(
                            ({ name, backedUp, published, unlinked, sha256 }) => ({
                                name,
                                existed: backedUp || !published || unlinked,
                                sha256,
                            }),
                        );
                        updateLockPhase(targetDir, lockPath, lock.token, 'swapping', recoveryTargets, ops);
                    } catch {
                        // Keep existing swapping lock and unconsumed temp files for dead-lock recovery.
                    }
                }
                const primaryMessage = error instanceof Error ? error.message : String(error);
                throw new Error(
                    `${primaryMessage}; rollback incomplete (${rollbackErrors.join('; ')}); keeping ${lockPath} for recovery`,
                    { cause: error },
                );
            }
            for (const entry of staged) {
                if (!entry.staged) continue;
                try {
                    ops.rmSync(entry.tmpPath, { force: true });
                } catch {
                    // Best-effort cleanup of temp staging files
                }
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
