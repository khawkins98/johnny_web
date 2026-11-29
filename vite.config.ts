import { defineConfig } from 'vitest/config';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';

const buildId =
    process.env.VITE_BUILD_ID ||
    (() => {
        try {
            return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
        } catch {
            return 'unknown';
        }
    })();

const MAX_TRACE_BYTES = 16 * 1024 * 1024;

const isAllowedTraceOrigin = (request: { headers: Record<string, string | string[] | undefined> }): boolean => {
    const fetchSite = request.headers['sec-fetch-site'];
    if (fetchSite === 'cross-site') return false;
    const originHeader = request.headers.origin;
    if (typeof originHeader !== 'string' || originHeader.length === 0) return true;
    try {
        const parsed = new URL(originHeader);
        const hostHeader = request.headers.host;
        return typeof hostHeader === 'string' && hostHeader.length > 0 && parsed.host === hostHeader;
    } catch {
        return false;
    }
};

const rejectTraceRequest = (
    request: IncomingMessage,
    response: ServerResponse,
    statusCode: number,
    error: string,
    closeAfterFlush = false,
): void => {
    response.statusCode = statusCode;
    response.setHeader('content-type', 'application/json');
    if (closeAfterFlush) {
        response.setHeader('connection', 'close');
        request.resume();
        let closed = false;
        const closeTimer = setTimeout(() => {
            if (!closed) request.destroy();
        }, 250);
        closeTimer.unref();
        const clearCloseTimer = () => {
            closed = true;
            clearTimeout(closeTimer);
        };
        request.once('close', clearCloseTimer);
        response.once('close', clearCloseTimer);
    }
    response.end(JSON.stringify({ error }));
};

const dgdsTracePlugin = (): Plugin => {
    let traceSequence = 0;
    return {
        name: 'dgds-trace-writer',
        configureServer(server) {
            server.middlewares.use('/__dgds_trace', (request, response, next) => {
                if (request.method !== 'POST') return next();
                if (!isAllowedTraceOrigin(request)) {
                    rejectTraceRequest(request, response, 403, 'Cross-origin trace uploads are forbidden.');
                    return;
                }
                const declaredLength = Number(request.headers['content-length']);
                if (Number.isFinite(declaredLength) && declaredLength > MAX_TRACE_BYTES) {
                    rejectTraceRequest(request, response, 413, 'Trace payload exceeds maximum size.', true);
                    return;
                }
                const chunks: Buffer[] = [];
                let receivedBytes = 0;
                let rejected = false;
                request.on('error', () => {
                    rejected = true;
                    chunks.length = 0;
                });
                request.on('data', (chunk: Buffer | Uint8Array) => {
                    if (rejected) return;
                    const buf = Buffer.from(chunk);
                    receivedBytes += buf.byteLength;
                    if (receivedBytes > MAX_TRACE_BYTES) {
                        rejected = true;
                        chunks.length = 0;
                        rejectTraceRequest(request, response, 413, 'Trace payload exceeds maximum size.', true);
                        return;
                    }
                    chunks.push(buf);
                });
                request.on('end', async () => {
                    if (rejected) return;
                    try {
                        const traceDir = path.resolve(process.cwd(), 'traces');
                        await mkdir(traceDir, { recursive: true });
                        const traceId = request.headers['x-dgds-trace-id'];
                        const safeTraceId =
                            typeof traceId === 'string' ? traceId.replaceAll(/[^a-zA-Z0-9_.-]/g, '') : '';
                        const suffix = String(traceSequence++).padStart(4, '0');
                        const filename = safeTraceId
                            ? `${safeTraceId}.jsonl`
                            : `dgds-${new Date().toISOString().replaceAll(':', '-')}-${suffix}.jsonl`;
                        await writeFile(path.join(traceDir, filename), Buffer.concat(chunks));
                        response.setHeader('content-type', 'application/json');
                        response.end(JSON.stringify({ path: `traces/${filename}` }));
                    } catch (error) {
                        response.statusCode = 500;
                        const message = error instanceof Error ? error.message : String(error);
                        response.end(JSON.stringify({ error: message }));
                    }
                });
            });
        },
    };
};

interface PublicAssetEntry {
    readonly fileName: string;
    readonly fullPath: string;
}

const collectDistributablePublicAssets = async (dir: string, prefix = ''): Promise<PublicAssetEntry[]> => {
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
        throw error;
    }

    const out: PublicAssetEntry[] = [];
    for (const entry of entries) {
        if (!prefix && entry.name.toLowerCase() === 'data') continue;
        const fullPath = path.join(dir, entry.name);
        const relPosix = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            out.push(...(await collectDistributablePublicAssets(fullPath, relPosix)));
        } else if (entry.isFile()) {
            out.push({ fileName: relPosix, fullPath });
        }
    }
    return out;
};

const emitDistributablePublicPlugin = (): Plugin => {
    let publicSourceDir = path.resolve(process.cwd(), 'public');
    return {
        name: 'emit-distributable-public',
        apply: 'build',
        configResolved(config) {
            publicSourceDir = path.resolve(config.root, 'public');
        },
        async generateBundle() {
            if (process.env.VITE_EMPTY_PUBLIC) return;
            const assets = await collectDistributablePublicAssets(publicSourceDir);
            for (const asset of assets) {
                this.emitFile({
                    type: 'asset',
                    fileName: asset.fileName,
                    source: await readFile(asset.fullPath),
                });
            }
        },
    };
};

export default defineConfig(({ command, isPreview }) => ({
    base: process.env.VITE_BASE_PATH ?? '/',
    publicDir: command === 'build' || isPreview || process.env.VITE_EMPTY_PUBLIC ? false : 'public',
    plugins: [dgdsTracePlugin(), emitDistributablePublicPlugin()],
    define: {
        __BOTTLE_VERSION__: JSON.stringify(process.env.npm_package_version || '0.1.0'),
        __BOTTLE_BUILD__: JSON.stringify(buildId),
    },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
    },
    test: {
        environment: 'node',
        setupFiles: ['test/vitest-jsdom-setup.ts'],
        include: ['src/**/*.test.{mjs,ts}', 'test/faithfulness-diff.{mjs,ts}'],
        coverage: {
            provider: 'v8',
            include: ['src/**/*.{mjs,ts}'],
            exclude: [
                'src/**/*.test.{mjs,ts}',
                'src/**/__tests__/**',
                'src/extract.{mjs,ts}',
                'src/dump.{mjs,ts}',
                'src/cli/**',
                'src/vite-env.d.ts',
            ],
        },
    },
}));
