/**
 * Isolated temporary workspace sandbox & subprocess runners for CLI / Build / Tools E2E tests.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SyntheticDgdsResult } from '../fixtures/synthetic-dgds.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '../../..');

export interface CommandResult {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
}

export interface RunCommandOptions {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly input?: string;
    readonly timeoutMs?: number;
}

export interface TempSandbox {
    readonly dir: string;
    path: (...segments: string[]) => string;
    writeFile: (relativePath: string, data: string | Uint8Array) => string;
    exists: (relativePath: string) => boolean;
    cleanup: () => void;
}

const activeSandboxes = new Set<string>();

export const createTempSandbox = (prefix = 'johnny-e2e-'): TempSandbox => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    activeSandboxes.add(dir);

    return {
        dir,
        path: (...segments: string[]) => path.join(dir, ...segments),
        writeFile: (relativePath: string, data: string | Uint8Array): string => {
            const fullPath = path.join(dir, relativePath);
            fs.mkdirSync(path.dirname(fullPath), { recursive: true });
            fs.writeFileSync(fullPath, data);
            return fullPath;
        },
        exists: (relativePath: string): boolean => fs.existsSync(path.join(dir, relativePath)),
        cleanup: (): void => {
            activeSandboxes.delete(dir);
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
};

export const cleanupAllSandboxes = (): void => {
    for (const dir of activeSandboxes) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    activeSandboxes.clear();
};

export interface DirStateSnapshot {
    readonly exists: boolean;
    readonly entries: Readonly<Record<string, string>>;
}

export const snapshotDirState = (dirPath: string): DirStateSnapshot => {
    if (!fs.existsSync(dirPath)) {
        return { exists: false, entries: {} };
    }
    const entries: Record<string, string> = {};
    const walk = (current: string) => {
        for (const entry of fs
            .readdirSync(current, { withFileTypes: true })
            .sort((left, right) => left.name.localeCompare(right.name))) {
            const full = path.join(current, entry.name);
            const rel = path.relative(dirPath, full);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile()) {
                entries[rel] = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
            } else {
                entries[rel] = 'other';
            }
        }
    };
    walk(dirPath);
    return { exists: true, entries };
};

const VITEST_ENV_KEYS = ['VITEST', 'VITEST_WORKER_ID', 'VITEST_POOL_ID', 'VITEST_MODE', 'TEST', 'NODE_ENV'] as const;

export const runCommand = (
    command: string,
    args: readonly string[],
    options: RunCommandOptions = {},
): Promise<CommandResult> =>
    new Promise((resolve, reject) => {
        const timeoutMs = options.timeoutMs ?? 45_000;
        const baseEnv: NodeJS.ProcessEnv = { ...process.env };
        for (const key of VITEST_ENV_KEYS) {
            delete baseEnv[key];
        }
        const childEnv = options.env ? { ...baseEnv, ...options.env } : baseEnv;
        const child = spawn(command, [...args], {
            cwd: options.cwd ?? REPO_ROOT,
            env: childEnv,
            stdio: ['pipe', 'pipe', 'pipe'],
        });

        let stdout = '';
        let stderr = '';
        let settled = false;

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill('SIGKILL');
            reject(
                new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(' ')}\nstderr:\n${stderr}`),
            );
        }, timeoutMs);

        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            stdout += chunk;
        });
        child.stderr.on('data', (chunk: string) => {
            stderr += chunk;
        });

        child.on('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
        });

        child.on('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({
                exitCode: code ?? 1,
                stdout,
                stderr,
            });
        });

        if (options.input !== undefined) {
            child.stdin.write(options.input);
        }
        child.stdin.end();
    });

export const runNode = (args: readonly string[], options: RunCommandOptions = {}): Promise<CommandResult> =>
    runCommand(process.execPath, args, options);

export const runPnpm = (args: readonly string[], options: RunCommandOptions = {}): Promise<CommandResult> =>
    runCommand('pnpm', args, options);

export const stageSyntheticDgdsFiles = (dir: string, dgds: SyntheticDgdsResult): void => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'RESOURCE.MAP'), dgds.resourceMap);
    fs.writeFileSync(path.join(dir, 'RESOURCE.001'), dgds.resource001);
    fs.writeFileSync(path.join(dir, 'SCRANTIC.SCR'), dgds.scranticScr);
};
