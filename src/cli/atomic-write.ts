import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';

export interface AtomicWriteSummary {
    readonly name: string;
    readonly targetPath: string;
    readonly byteLength: number;
}

/** Injectable filesystem seams for the staging/publish steps (tests simulate I/O failures here). */
export interface AtomicWriteFsOps {
    readonly mkdirSync: (targetPath: string, options: { recursive: boolean }) => void;
    readonly lstatSync: (targetPath: string) => Pick<Stats, 'isFile'>;
    readonly writeFileSync: (targetPath: string, data: Uint8Array) => void;
    readonly renameSync: (oldPath: string, newPath: string) => void;
    readonly rmSync: (targetPath: string, options: { force: boolean; recursive?: boolean }) => void;
    readonly rmdirSync: (targetPath: string) => void;
    readonly isProcessAlive: (pid: number) => boolean;
}

const LOCK_FILENAME = '.extract.lock';
const RESERVED_PREFIXES = ['.tmp-', '.bak-', '.lock-stage-'];
const OWNER_ENTRY_RE = /^owner-([0-9a-f]+)$/;
/** `rmdir` codes meaning "already gone" or "someone else's lock is in there now" (POSIX allows either). */
const RMDIR_BENIGN_CODES = ['ENOENT', 'ENOTEMPTY', 'EEXIST'];

const errorCode = (error: unknown): string | undefined =>
    typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** Runs `fn`, returning what it threw (or undefined on success). */
const failureOf = (fn: () => void): unknown => {
    try {
        fn();
        return undefined;
    } catch (error) {
        return error ?? new Error('unknown error');
    }
};
const ignoring = (codes: readonly string[], fn: () => void): void => {
    const error = failureOf(fn);
    if (error && !codes.includes(errorCode(error) ?? '')) throw error;
};
const warnOnFailure = (what: string, fn: () => void): void => {
    const error = failureOf(fn);
    if (error) console.warn(`⚠  Could not ${what}: ${messageOf(error)}`);
};

const isPidAlive = (pid: number): boolean => {
    if (pid === process.pid) return true;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return errorCode(error) !== 'ESRCH'; // EPERM etc. means the process exists in another context.
    }
};

const defaultFsOps: AtomicWriteFsOps = {
    mkdirSync,
    lstatSync,
    writeFileSync,
    renameSync,
    rmSync,
    rmdirSync,
    isProcessAlive: isPidAlive,
};

const validateNames = (names: readonly string[]): void => {
    const seen = new Set<string>();
    for (const name of names) {
        const lower = name.toLowerCase();
        const reserved = lower === LOCK_FILENAME || RESERVED_PREFIXES.some((prefix) => lower.startsWith(prefix));
        if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name) || reserved) {
            throw new Error(`Invalid destination filename: ${JSON.stringify(name)}`);
        }
        if (seen.has(lower)) throw new Error(`Duplicate destination path: ${name}`);
        seen.add(lower);
    }
};

/** Strictly parses an owner file (`pid`, `token`, ISO `createdAt`, one each); null if anything is off. */
const parseOwner = (content: string): { pid: number; token: string } | null => {
    const lines = content.split(/\r?\n/);
    while (lines.at(-1) === '') lines.pop();
    const fields = new Map<string, string>();
    for (const line of lines) {
        const match = /^(pid|token|createdAt)=(.+)$/.exec(line);
        if (!match || fields.has(match[1]!)) return null;
        fields.set(match[1]!, match[2]!);
    }
    const pid = fields.get('pid') ?? '';
    const token = fields.get('token') ?? '';
    const createdAt = fields.get('createdAt') ?? '';
    if (!/^[1-9]\d*$/.test(pid) || Number(pid) > 0x7fffffff || !/^[0-9a-f]+$/.test(token)) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(createdAt)) return null;
    return { pid: Number(pid), token };
};

class LockContentionError extends Error {}

/**
 * Takes `.extract.lock`: a directory holding one `owner-<token>` file, staged off-path and published
 * by one rename, so a held lock is never moved aside. Reclaiming a dead owner removes only its observed
 * entry; a newer owner has a different entry, so the retry rename fails safely. Returns the dead token.
 */
const acquireLock = (targetDir: string, lockPath: string, token: string, ops: AtomicWriteFsOps): string | undefined => {
    const stageDir = path.join(targetDir, `.lock-stage-${token}`);
    const contention = (detail: string) =>
        new LockContentionError(
            `Another extraction is already writing to ${targetDir} (${detail}). ` +
                `If no extraction is running, delete ${lockPath} and retry.`,
        );
    const tryPublish = (): boolean => {
        const error = failureOf(() => renameSync(stageDir, lockPath));
        if (error && !['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM'].includes(errorCode(error) ?? '')) throw error;
        return !error;
    };
    /** Returns the dead owner's entry, null if the lock is absent or empty; throws if it must be refused. */
    const inspect = (): { entryPath: string; token: string } | null => {
        let stat: Stats | undefined;
        ignoring(['ENOENT'], () => (stat = lstatSync(lockPath)));
        if (!stat) return null;
        if (!stat.isDirectory()) throw contention('not a lock directory; it may be from an older version');
        const entries = readdirSync(lockPath);
        if (entries.length === 0) return null;
        const match = entries.length === 1 ? OWNER_ENTRY_RE.exec(entries[0]!) : null;
        const entryPath = path.join(lockPath, entries[0]!);
        if (!match || !lstatSync(entryPath).isFile()) throw contention('malformed lock');
        const owner = parseOwner(readFileSync(entryPath, 'utf8'));
        if (!owner || owner.token !== match[1]) throw contention('malformed lock');
        if (ops.isProcessAlive(owner.pid)) throw contention(`held by live pid ${owner.pid}`);
        return { entryPath, token: owner.token };
    };

    ops.mkdirSync(stageDir, { recursive: false }); // exclusive: never adopt or later delete a stage we did not create
    try {
        const content = `pid=${process.pid}\ntoken=${token}\ncreatedAt=${new Date().toISOString()}\n`;
        writeFileSync(path.join(stageDir, `owner-${token}`), content, { flag: 'wx' });
        if (tryPublish()) return undefined;
        let dead = null as { entryPath: string; token: string } | null;
        const inspectError = failureOf(() => (dead = inspect()));
        if (inspectError instanceof LockContentionError) throw inspectError;
        if (inspectError) throw contention(`unreadable lock: ${messageOf(inspectError)}`);
        if (dead) rmSync(dead.entryPath, { force: true });
        ignoring(RMDIR_BENIGN_CODES, () => ops.rmdirSync(lockPath));
        if (!tryPublish()) throw contention('lock re-acquired by another run');
        return dead?.token;
    } catch (error) {
        const removeStage = () => ops.rmSync(stageDir, { recursive: true, force: true });
        warnOnFailure(`remove lock staging directory ${stageDir}`, removeStage);
        throw error;
    }
};

const releaseLock = (lockPath: string, token: string, unwinding: boolean, ops: AtomicWriteFsOps): void => {
    const release = () => {
        rmSync(path.join(lockPath, `owner-${token}`), { force: true });
        ignoring(RMDIR_BENIGN_CODES, () => ops.rmdirSync(lockPath));
    };
    if (unwinding) {
        warnOnFailure(`release ${lockPath}`, release); // never mask the error already unwinding
        return;
    }
    const error = failureOf(release);
    if (error) throw new Error(`Could not release ${lockPath}: ${messageOf(error)}`, { cause: error });
};

/** Best-effort removal of a dead run's `.tmp-<token>-*` files, done while holding the new lock. */
const sweepStaleTemps = (targetDir: string, staleToken: string): void => {
    warnOnFailure(`scan ${targetDir} for stale temp files`, () => {
        for (const leftover of readdirSync(targetDir)) {
            if (!leftover.startsWith(`.tmp-${staleToken}-`)) continue;
            const leftoverPath = path.join(targetDir, leftover);
            warnOnFailure(`remove stale temp file ${leftoverPath}`, () => rmSync(leftoverPath, { force: true }));
        }
    });
};

/**
 * Writes `files` into `targetDir` for the local `pnpm run extract` CLI: single-writer publication
 * with in-process rollback.
 *
 * - Names are validated (no separators, `.`/`..`, `.extract.lock`, internal `.tmp-`/`.bak-`/
 *   `.lock-stage-` prefixes, or case-insensitive duplicates) and every existing destination must
 *   be a regular file (not a directory or symlink) before any destination is touched.
 * - `.extract.lock` refuses a live or malformed owner and reclaims a dead one (then makes a
 *   best-effort sweep of its `.tmp-*` files, warning on failure). Only writers that take the lock are excluded: other readers may see missing or
 *   mixed-generation files during the sequential renames.
 * - Payloads are staged as `.tmp-*`, existing targets moved to `.bak-*`, then temps renamed into
 *   place. A write, backup or publish failure restores the backups and removes files this run published. If
 *   rollback itself fails, the error lists what was left (surviving `.bak-*` files are kept for
 *   inspection) and the lock is released.
 * - There is no `fsync` and no crash journal. After a crash or failed rollback, re-run
 *   `pnpm run extract`: it is idempotent and rewrites every target.
 */
export const writeFilesAtomically = (
    targetDir: string,
    files: Record<string, ArrayBuffer>,
    fsOps: Partial<AtomicWriteFsOps> = {},
): AtomicWriteSummary[] => {
    const ops: AtomicWriteFsOps = { ...defaultFsOps, ...fsOps };
    validateNames(Object.keys(files));
    ops.mkdirSync(targetDir, { recursive: true });

    const token = randomBytes(8).toString('hex');
    const lockPath = path.join(targetDir, LOCK_FILENAME);
    const staleToken = acquireLock(targetDir, lockPath, token, ops);
    let failed = true;
    try {
        if (staleToken) sweepStaleTemps(targetDir, staleToken);
        const entries = Object.entries(files).map(([name, data], index) => {
            const targetPath = path.join(targetDir, name);
            let existed = false;
            try {
                existed = ops.lstatSync(targetPath).isFile();
                if (!existed) throw new Error(`Cannot overwrite non-file destination: ${targetPath}`);
            } catch (error) {
                if (errorCode(error) !== 'ENOENT') throw error;
            }
            const tmpPath = path.join(targetDir, `.tmp-${token}-${index}-${name}`);
            const backupPath = path.join(targetDir, `.bak-${token}-${index}-${name}`);
            return { name, data, targetPath, tmpPath, backupPath, existed, backedUp: false, published: false };
        });

        try {
            for (const entry of entries) ops.writeFileSync(entry.tmpPath, new Uint8Array(entry.data));
            for (const entry of entries) {
                if (!entry.existed) continue;
                ops.renameSync(entry.targetPath, entry.backupPath);
                entry.backedUp = true;
            }
            for (const entry of entries) {
                ops.renameSync(entry.tmpPath, entry.targetPath);
                entry.published = true;
            }
        } catch (error) {
            const failures: string[] = [];
            const attempt = (action: string, fn: () => void) => {
                const cleanupError = failureOf(fn);
                if (cleanupError) failures.push(`${action}: ${messageOf(cleanupError)}`);
            };
            for (const entry of [...entries].reverse()) {
                if (entry.backedUp) {
                    attempt(`restore ${entry.targetPath} from ${entry.backupPath}`, () =>
                        ops.renameSync(entry.backupPath, entry.targetPath),
                    );
                } else if (entry.published) {
                    attempt(`remove ${entry.targetPath}`, () => ops.rmSync(entry.targetPath, { force: true }));
                }
            }
            for (const entry of entries) {
                if (!entry.published)
                    attempt(`remove ${entry.tmpPath}`, () => ops.rmSync(entry.tmpPath, { force: true }));
            }
            if (failures.length === 0) throw error;
            const detail = `rollback incomplete (${failures.join('; ')}); re-run pnpm run extract to rewrite all targets`;
            throw new Error(`${messageOf(error)}; ${detail}`, { cause: error });
        }

        for (const entry of entries) {
            if (!entry.backedUp) continue;
            const backup = entry.backupPath; // publication succeeded: a leftover backup is only a warning
            warnOnFailure(`remove old backup ${backup}`, () => ops.rmSync(backup, { force: true }));
        }
        failed = false;
        return entries.map(({ name, targetPath, data }) => ({ name, targetPath, byteLength: data.byteLength }));
    } finally {
        releaseLock(lockPath, token, failed, ops);
    }
};
