/**
 * Real-browser E2E test harness wrapping ephemeral Vite servers and `agent-browser`.
 *
 * - Fails loudly with actionable diagnostics if `agent-browser` or `dist/index.html` is missing.
 * - Isolates each test with ephemeral ports and unique `--session` IDs.
 * - Always cleans up child server processes and `agent-browser` sessions.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { SyntheticDgdsResult } from '../fixtures/synthetic-dgds.ts';
import { REPO_ROOT } from './cli-sandbox.ts';

export interface EphemeralServer {
    readonly url: string;
    readonly port: number;
    close: () => Promise<void>;
}

export interface BrowserOpenOptions {
    readonly initScripts?: readonly string[];
}

export interface SeedSyntheticArchiveOptions {
    /** Origin base URL (used to open origin before seeding IDB if currently on about:blank). */
    readonly serverUrl: string;
    /** Target URL to navigate to after seeding IDB (defaults to `serverUrl`). */
    readonly targetUrl?: string;
    /** Optional localStorage key/value pairs to seed before navigating to `targetUrl`. */
    readonly localStorage?: Readonly<Record<string, string>>;
    /**
     * Selector to wait for after navigating to `targetUrl` (defaults to `#start-overlay.visible`).
     * The harness then also waits for the `#jc-loading` cover to be removed, unless this is
     * `null` or the selector itself targets `#jc-loading`.
     */
    readonly waitForSelector?: string | null;
}

export interface BrowserSession {
    readonly id: string;
    open: (url?: string, options?: BrowserOpenOptions) => Promise<void>;
    eval: <T = unknown>(jsExpression: string) => Promise<T>;
    click: (selector: string) => Promise<void>;
    press: (key: string) => Promise<void>;
    type: (selector: string, text: string) => Promise<void>;
    keyboardType: (text: string) => Promise<void>;
    fill: (selector: string, text: string) => Promise<void>;
    select: (selector: string, ...values: string[]) => Promise<void>;
    hover: (selector: string) => Promise<void>;
    focus: (selector: string) => Promise<void>;
    upload: (selector: string, ...filePaths: string[]) => Promise<void>;
    dropFile: (bytes: Uint8Array, filename: string, mimeType?: string) => Promise<void>;
    setViewport: (width: number, height: number, dpr?: number) => Promise<void>;
    waitForSelector: (selector: string, timeoutMs?: number) => Promise<void>;
    waitForFn: (jsPredicate: string, timeoutMs?: number) => Promise<void>;
    waitMs: (ms: number) => Promise<void>;
    download: (selector: string, outPath: string) => Promise<void>;
    errors: (clear?: boolean) => Promise<string[]>;
    console: (clear?: boolean) => Promise<string[]>;
    seedSyntheticArchive: (dgds: SyntheticDgdsResult, options: SeedSyntheticArchiveOptions) => Promise<void>;
    close: () => Promise<void>;
}

let sessionCounter = 0;

/** Resolve the `agent-browser` binary or throw an actionable error. */
export const resolveAgentBrowserBin = (): string => {
    const override = process.env.AGENT_BROWSER_BIN?.trim();
    if (override) {
        if (!fs.existsSync(override)) {
            throw new Error(
                `AGENT_BROWSER_BIN is set to ${JSON.stringify(override)}, but no binary exists at that path.`,
            );
        }
        return override;
    }

    try {
        const resolved = execFileSync('which', ['agent-browser'], { encoding: 'utf8' }).trim();
        if (resolved && fs.existsSync(resolved)) {
            return resolved;
        }
    } catch {
        // Fall through to standard Homebrew path or loud diagnostic error
    }

    if (fs.existsSync('/opt/homebrew/bin/agent-browser')) {
        return '/opt/homebrew/bin/agent-browser';
    }

    throw new Error(
        'agent-browser binary not found (checked AGENT_BROWSER_BIN, PATH, and /opt/homebrew/bin/agent-browser). ' +
            'Install agent-browser to run browser E2E tests, or run `pnpm run test:e2e:cli` for pure-Node E2E tests.',
    );
};

/** Verify `dist/index.html` exists before starting `vite preview`. */
export const ensureDistBuilt = (repoRoot = REPO_ROOT): void => {
    const indexHtml = path.join(repoRoot, 'dist', 'index.html');
    if (!fs.existsSync(indexHtml)) {
        throw new Error(
            `Built app entry missing at ${indexHtml}. Run 'pnpm run build' before running browser E2E tests.`,
        );
    }
};

export const findFreePort = (): Promise<number> =>
    new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            if (!addr || typeof addr === 'string') {
                srv.close();
                reject(new Error('Failed to allocate ephemeral TCP port'));
                return;
            }
            const { port } = addr;
            srv.close((err) => {
                if (err) reject(err);
                else resolve(port);
            });
        });
    });

const waitForHttpReady = async (
    url: string,
    getChildExitError: () => Error | null,
    timeoutMs = 15_000,
): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
        const exited = getChildExitError();
        if (exited) throw exited;
        try {
            const res = await fetch(url);
            if (res.status < 500) {
                return;
            }
        } catch (err) {
            lastError = err;
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for server at ${url}: ${String(lastError)}`);
};

const spawnViteServer = async (
    args: readonly string[],
    options: { repoRoot?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<EphemeralServer> => {
    const repoRoot = options.repoRoot ?? REPO_ROOT;
    const port = await findFreePort();
    const url = `http://127.0.0.1:${port}`;
    const viteBin = path.join(repoRoot, 'node_modules', '.bin', 'vite');
    // Each server has its own port, so skip Vite's one-server-per-project lock: a developer's
    // own `pnpm run dev` or `preview` must not make the tests fail.
    const serverArgs = [...args, '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'];
    const child = spawn(viteBin, serverArgs, {
        cwd: repoRoot,
        env: options.env ? { ...process.env, ...options.env } : process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    let logs = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
        logs += d;
    });
    child.stderr.on('data', (d: string) => {
        logs += d;
    });

    let exitError: Error | null = null;
    child.on('exit', (code, signal) => {
        exitError = new Error(`Vite server exited early (code=${code}, signal=${signal}):\n${logs}`);
    });

    const close = async (): Promise<void> => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
                child.kill('SIGKILL');
                resolve();
            }, 2_000);
            child.once('exit', () => {
                clearTimeout(timer);
                resolve();
            });
            child.kill('SIGTERM');
        });
    };

    try {
        await waitForHttpReady(url, () => exitError);
    } catch (err) {
        await close();
        throw err;
    }

    return { url, port, close };
};

/** Start an ephemeral `vite preview` server serving `dist/`. Fails loudly if `dist/` is missing. */
export const startPreviewServer = async (options: { repoRoot?: string } = {}): Promise<EphemeralServer> => {
    const repoRoot = options.repoRoot ?? REPO_ROOT;
    ensureDistBuilt(repoRoot);
    return spawnViteServer(['preview'], { repoRoot });
};

/** Start an ephemeral `vite` dev server (defaults to `VITE_EMPTY_PUBLIC=1` for `tools/presentation-lab/`). */
export const startDevServer = async (
    options: { repoRoot?: string; emptyPublic?: boolean } = {},
): Promise<EphemeralServer> => {
    const repoRoot = options.repoRoot ?? REPO_ROOT;
    const emptyPublic = options.emptyPublic ?? true;
    return spawnViteServer([], {
        repoRoot,
        env: emptyPublic ? { VITE_EMPTY_PUBLIC: '1' } : undefined,
    });
};

const MIME_TYPES: Readonly<Record<string, string>> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.ico': 'image/x-icon',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
};

/** Start a lightweight static HTTP server for `dist/` (supports simulating SPA HTML fallback on `/data/*`). */
export const startStaticDistServer = async (
    options: { repoRoot?: string; spaFallbackForData?: boolean } = {},
): Promise<EphemeralServer> => {
    const repoRoot = options.repoRoot ?? REPO_ROOT;
    ensureDistBuilt(repoRoot);
    const distDir = path.join(repoRoot, 'dist');
    const port = await findFreePort();

    const server = http.createServer((req, res) => {
        const rawUrl = req.url ?? '/';
        const pathname = decodeURIComponent(rawUrl.split('?')[0] ?? '/');
        if (options.spaFallbackForData && pathname.startsWith('/data/')) {
            const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'));
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            res.end(indexHtml);
            return;
        }
        const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = path.resolve(distDir, relativePath);
        if (!resolved.startsWith(distDir) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
        }
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, { 'content-type': MIME_TYPES[ext] ?? 'application/octet-stream' });
        fs.createReadStream(resolved).pipe(res);
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve());
    });

    return {
        url: `http://127.0.0.1:${port}`,
        port,
        close: () =>
            new Promise<void>((resolve) => {
                server.close(() => resolve());
            }),
    };
};

const parseAgentJsonArray = (raw: string, fieldName: string): string[] => {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
            return parsed.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));
        }
        if (parsed && typeof parsed === 'object') {
            const data = (parsed as { data?: Record<string, unknown> }).data;
            const list = data?.[fieldName] ?? (parsed as Record<string, unknown>)[fieldName];
            if (Array.isArray(list)) {
                return list.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));
            }
        }
        return [];
    } catch {
        return trimmed
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean);
    }
};

/** Open an isolated headless Chromium session via `agent-browser`. */
export const openBrowserSession = async (options: { prefix?: string } = {}): Promise<BrowserSession> => {
    const bin = resolveAgentBrowserBin();
    const prefix = options.prefix ?? 'johnny-e2e';
    const id = `${prefix}-${process.pid}-${++sessionCounter}`;
    let closed = false;

    const execBrowser = (args: readonly string[], stdin?: string, timeoutMs = 30_000): Promise<string> =>
        new Promise((resolve, reject) => {
            const child = spawn(bin, ['--session', id, ...args], {
                stdio: ['pipe', 'pipe', 'pipe'],
            });
            let stdout = '';
            let stderr = '';
            let settled = false;
            let exitTimer: ReturnType<typeof setTimeout> | null = null;

            const finish = (code: number | null) => {
                if (settled) return;
                settled = true;
                clearTimeout(hardTimer);
                if (exitTimer) clearTimeout(exitTimer);
                child.stdout.destroy();
                child.stderr.destroy();
                if (code !== 0) {
                    reject(
                        new Error(
                            `agent-browser exited with code ${code}: ${args.join(' ')}\nstdout: ${stdout}\nstderr: ${stderr}`,
                        ),
                    );
                } else {
                    resolve(stdout);
                }
            };

            const hardTimer = setTimeout(() => {
                if (settled) return;
                settled = true;
                if (exitTimer) clearTimeout(exitTimer);
                child.kill('SIGKILL');
                reject(
                    new Error(
                        `agent-browser timed out after ${timeoutMs}ms: ${args.join(' ')}\nstdout: ${stdout}\nstderr: ${stderr}`,
                    ),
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
                clearTimeout(hardTimer);
                if (exitTimer) clearTimeout(exitTimer);
                reject(err);
            });

            child.on('close', (code) => {
                finish(code);
            });

            // If a background daemon inherited stdout/stderr pipes, resolve shortly after CLI exit.
            child.on('exit', (code) => {
                if (settled || exitTimer) return;
                exitTimer = setTimeout(() => finish(code), 150);
            });

            if (stdin !== undefined) {
                child.stdin.write(stdin);
            }
            child.stdin.end();
        });

    const evalJs = async <T = unknown>(jsExpression: string): Promise<T> => {
        const out = (await execBrowser(['eval', '--stdin'], jsExpression)).trim();
        if (out === '' || out === 'undefined') {
            return undefined as T;
        }
        return JSON.parse(out) as T;
    };

    const waitForFn = async (jsPredicate: string, timeoutMs = 15_000): Promise<void> => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const ok = await evalJs<boolean>(`Boolean(${jsPredicate})`);
            if (ok) return;
            await new Promise((r) => setTimeout(r, 80));
        }
        throw new Error(`Timed out after ${timeoutMs}ms waiting for predicate: ${jsPredicate}`);
    };

    const waitForSelector = async (selector: string, timeoutMs = 15_000): Promise<void> => {
        await waitForFn(`document.querySelector(${JSON.stringify(selector)})`, timeoutMs);
    };

    const session: BrowserSession = {
        id,
        open: async (url?: string, openOpts?: BrowserOpenOptions) => {
            const args: string[] = ['open'];
            if (openOpts?.initScripts) {
                for (const scriptPath of openOpts.initScripts) {
                    args.push('--init-script', scriptPath);
                }
            }
            if (url !== undefined) {
                args.push(url);
            }
            await execBrowser(args);
        },
        eval: evalJs,
        click: async (selector: string) => {
            await execBrowser(['click', selector]);
        },
        press: async (key: string) => {
            await execBrowser(['press', key]);
        },
        type: async (selector: string, text: string) => {
            await execBrowser(['type', selector, text]);
        },
        keyboardType: async (text: string) => {
            await execBrowser(['keyboard', 'type', text]);
        },
        fill: async (selector: string, text: string) => {
            await execBrowser(['fill', selector, text]);
        },
        select: async (selector: string, ...values: string[]) => {
            await execBrowser(['select', selector, ...values]);
        },
        hover: async (selector: string) => {
            await execBrowser(['hover', selector]);
        },
        focus: async (selector: string) => {
            await execBrowser(['focus', selector]);
        },
        upload: async (selector: string, ...filePaths: string[]) => {
            await execBrowser(['upload', selector, ...filePaths]);
        },
        dropFile: async (bytes: Uint8Array, filename: string, mimeType = 'application/octet-stream') => {
            const base64 = Buffer.from(bytes).toString('base64');
            await evalJs(`(() => {
                const bin = atob(${JSON.stringify(base64)});
                const arr = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
                const file = new File([arr], ${JSON.stringify(filename)}, { type: ${JSON.stringify(mimeType)} });
                const dt = new DataTransfer();
                dt.items.add(file);
                window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                return true;
            })()`);
        },
        setViewport: async (width: number, height: number, dpr?: number) => {
            const args = ['set', 'viewport', String(width), String(height)];
            if (dpr !== undefined) args.push(String(dpr));
            await execBrowser(args);
        },
        waitForSelector,
        waitForFn,
        waitMs: async (ms: number) => {
            await new Promise((r) => setTimeout(r, ms));
        },
        download: async (selector: string, outPath: string) => {
            await execBrowser(['download', selector, outPath]);
        },
        errors: async (clear = false) => {
            const args = clear ? ['--json', 'errors', '--clear'] : ['--json', 'errors'];
            return parseAgentJsonArray(await execBrowser(args), 'errors');
        },
        console: async (clear = false) => {
            const args = clear ? ['--json', 'console', '--clear'] : ['--json', 'console'];
            return parseAgentJsonArray(await execBrowser(args), 'messages');
        },
        seedSyntheticArchive: async (dgds: SyntheticDgdsResult, opts: SeedSyntheticArchiveOptions) => {
            await execBrowser(['open', opts.serverUrl]);
            await waitForSelector('#data-error.visible, #start-overlay.visible, #enhanced-hud');

            const mapB64 = Buffer.from(dgds.resourceMap).toString('base64');
            const arcB64 = Buffer.from(dgds.resource001).toString('base64');
            const sndB64 = Buffer.from(dgds.scranticScr).toString('base64');

            await evalJs(`(async () => {
                const decode = (b64) => {
                    const bin = atob(b64);
                    const out = new Uint8Array(bin.length);
                    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
                    return out.buffer;
                };
                const ls = ${JSON.stringify(opts.localStorage ?? {})};
                for (const [k, v] of Object.entries(ls)) {
                    localStorage.setItem(k, v);
                }
                const db = await new Promise((resolve, reject) => {
                    const req = indexedDB.open('BottleDGDS', 1);
                    req.onupgradeneeded = (e) => {
                        const d = e.target.result;
                        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
                await new Promise((resolve, reject) => {
                    const tx = db.transaction('files', 'readwrite');
                    const store = tx.objectStore('files');
                    store.put(decode(${JSON.stringify(mapB64)}), 'RESOURCE.MAP');
                    store.put(decode(${JSON.stringify(arcB64)}), 'RESOURCE.001');
                    store.put(decode(${JSON.stringify(sndB64)}), 'SCRANTIC.SCR');
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => reject(tx.error);
                });
                db.close();
                return true;
            })()`);

            const destination = opts.targetUrl ?? opts.serverUrl;
            if (destination.includes('#')) {
                await execBrowser(['open', 'about:blank']);
            }
            await execBrowser(['open', destination]);
            if (opts.waitForSelector !== null) {
                const targetSelector = opts.waitForSelector ?? '#start-overlay.visible';
                await waitForSelector(targetSelector);
                // The start overlay (or data-error card) can turn visible while the
                // #jc-loading cover is still fading out on top of it and swallowing
                // clicks. Wait for the cover to be removed before handing control back.
                if (!targetSelector.includes('#jc-loading')) {
                    await waitForFn(`!document.querySelector('#jc-loading')`);
                }
            }
        },
        close: async () => {
            if (closed) return;
            closed = true;
            try {
                await execBrowser(['close'], undefined, 5_000);
            } catch {
                // Ignore if already closed
            }
        },
    };

    return session;
};
