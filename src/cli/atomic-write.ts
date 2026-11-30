import { randomBytes } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
    readonly rmSync: (targetPath: string, options: { force: boolean }) => void;
    readonly isProcessAlive: (pid: number) => boolean;
}

const LOCK_FILENAME = '.extract.lock';

const errorCode = (error: unknown): string | undefined =>
    typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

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
    isProcessAlive: isPidAlive,
};

const validateNames = (names: readonly string[]): void => {
    const seen = new Set<string>();
    for (const name of names) {
        if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name) || name.toLowerCase() === LOCK_FILENAME) {
            throw new Error(`Invalid destination filename: ${JSON.stringify(name)}`);
        }
        if (seen.has(name.toLowerCase())) throw new Error(`Duplicate destination path: ${name}`);
        seen.add(name.toLowerCase());
    }
};

/** Parses `key=value` lock lines; returns null unless a positive integer `pid` is present. */
const parseLock = (content: string): { pid: number; token?: string } | null => {
    const fields = new Map<string, string>();
    for (const line of content.split('\n')) {
        const eq = line.indexOf('=');
        if (eq > 0) fields.set(line.slice(0, eq), line.slice(eq + 1));
    }
    const pid = Number(fields.get('pid'));
    const token = fields.get('token');
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    return token && /^[0-9a-f]+$/.test(token) ? { pid, token } : { pid };
};

/** Takes `.extract.lock` exclusively, reclaiming it once if its owner PID is dead. */
const acquireLock = (targetDir: string, lockPath: string, token: string, ops: AtomicWriteFsOps): void => {
    const content = `pid=${process.pid}\ntoken=${token}\ncreatedAt=${new Date().toISOString()}\n`;
    const tryCreate = (): boolean => {
        try {
            writeFileSync(lockPath, content, { flag: 'wx' });
            return true;
        } catch (error) {
            if (errorCode(error) === 'EEXIST') return false;
            throw error;
        }
    };
    const contention = (detail: string) =>
        new Error(
            `Another extraction is already writing to ${targetDir} (${detail}). ` +
                `If no extraction is running, delete ${lockPath} and retry.`,
        );
    if (tryCreate()) return;

    let existing: string;
    try {
        existing = readFileSync(lockPath, 'utf8');
    } catch (error) {
        throw contention(`unreadable lock: ${messageOf(error)}`);
    }
    const owner = parseLock(existing);
    if (!owner) throw contention('malformed lock');
    if (ops.isProcessAlive(owner.pid)) throw contention(`held by live pid ${owner.pid}`);

    // Dead owner: move the lock aside under a unique name so only one contender wins the reclaim.
    const stalePath = path.join(targetDir, `.stale-lock-${token}`);
    try {
        renameSync(lockPath, stalePath);
    } catch (error) {
        throw contention(`lock changed during reclaim: ${messageOf(error)}`);
    }
    if (readFileSync(stalePath, 'utf8') !== existing) {
        // Another contender re-locked between our read and rename: put its lock back untouched.
        try {
            linkSync(stalePath, lockPath);
        } finally {
            rmSync(stalePath, { force: true });
        }
        throw contention('lock changed during reclaim');
    }
    rmSync(stalePath, { force: true });
    for (const leftover of owner.token ? readdirSync(targetDir) : []) {
        if (leftover.startsWith(`.tmp-${owner.token}-`)) rmSync(path.join(targetDir, leftover), { force: true });
    }
    if (!tryCreate()) throw contention('lock reappeared during reclaim');
};

const releaseLock = (lockPath: string, token: string): void => {
    try {
        if (parseLock(readFileSync(lockPath, 'utf8'))?.token === token) rmSync(lockPath, { force: true });
    } catch {
        // Lock already gone; nothing to release.
    }
};

/**
 * Writes `files` into `targetDir` as one all-or-nothing batch for the local `pnpm run extract` CLI.
 *
 * - Names are validated (no separators, `.`/`..`, `.extract.lock`, or case-insensitive duplicates)
 *   and every existing destination must be a regular file, before any destination is touched.
 * - `.extract.lock` (pid, token, createdAt) gives single-writer protection: a live owner or a
 *   malformed lock is refused; a dead owner's lock is reclaimed along with its `.tmp-*` files.
 * - Payloads are staged as `.tmp-*` files, existing targets moved to `.bak-*`, then the temps are
 *   renamed into place. Any in-process failure restores the backups and removes files this run
 *   published. If that rollback itself fails, the error names what is left and the lock is kept so
 *   a human notices the mixed state.
 * - There is no `fsync` and no crash journal: after a power loss or SIGKILL, re-run
 *   `pnpm run extract` (it is idempotent) to rewrite every file.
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
    acquireLock(targetDir, lockPath, token, ops);
    let keepLock = false;
    try {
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
            for (const entry of [...entries].reverse()) {
                try {
                    if (entry.backedUp) ops.renameSync(entry.backupPath, entry.targetPath);
                    else if (entry.published) ops.rmSync(entry.targetPath, { force: true });
                } catch (rollbackError) {
                    const action = entry.backedUp
                        ? `restore ${entry.targetPath} from ${entry.backupPath}`
                        : `remove ${entry.targetPath}`;
                    failures.push(`${action}: ${messageOf(rollbackError)}`);
                }
            }
            for (const entry of entries) {
                try {
                    if (!entry.published) ops.rmSync(entry.tmpPath, { force: true });
                } catch (cleanupError) {
                    failures.push(`remove ${entry.tmpPath}: ${messageOf(cleanupError)}`);
                }
            }
            if (failures.length === 0) throw error;
            keepLock = true;
            const detail = `rollback incomplete (${failures.join('; ')}); keeping ${lockPath} for recovery`;
            throw new Error(`${messageOf(error)}; ${detail}`, { cause: error });
        }

        for (const entry of entries) {
            if (entry.backedUp) ops.rmSync(entry.backupPath, { force: true });
        }
        return entries.map(({ name, targetPath, data }) => ({ name, targetPath, byteLength: data.byteLength }));
    } finally {
        if (!keepLock) releaseLock(lockPath, token);
    }
};
