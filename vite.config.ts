import { defineConfig } from 'vitest/config';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';

const buildId =
    process.env.VITE_BUILD_ID ||
    (() => {
        try {
            return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
        } catch {
            return 'unknown';
        }
    })();

const MAX_TRACE_BYTES = 16 * 1024 * 1024;
const MAX_TRACE_DRAIN_EXCESS = 4 * 1024 * 1024;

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
    const payload = Buffer.from(JSON.stringify({ error }), 'utf8');
    response.statusCode = statusCode;
    response.setHeader('content-type', 'application/json');
    response.setHeader('content-length', payload.byteLength);
    if (!closeAfterFlush) {
        response.end(payload);
        return;
    }

    response.setHeader('connection', 'close');
    if (request.complete) {
        response.end(payload);
        return;
    }

    // Write the full response body immediately via Content-Length while briefly
    // draining in-flight request chunks so clients read 413 without TCP RST.
    response.write(payload);
    let finished = false;
    let drainedExcess = 0;
    const finish = (forceDestroy = false): void => {
        if (finished) return;
        finished = true;
        clearTimeout(drainTimer);
        request.off('data', onDrain);
        request.off('end', onEnd);
        request.off('close', onClose);
        response.off('close', onClose);
        if (!response.writableEnded && !response.destroyed) {
            response.end();
        }
        if (forceDestroy && !request.destroyed) {
            request.destroy();
        }
    };
    const onDrain = (chunk: Buffer | Uint8Array): void => {
        drainedExcess += chunk.byteLength;
        if (drainedExcess >= MAX_TRACE_DRAIN_EXCESS) {
            finish(true);
        }
    };
    const onEnd = (): void => finish(false);
    const onClose = (): void => finish(false);
    const drainTimer = setTimeout(() => finish(true), 250);
    drainTimer.unref();
    request.on('data', onDrain);
    request.once('end', onEnd);
    request.once('close', onClose);
    response.once('close', onClose);
    request.resume();
};

const parseTraceSeq = (header: string | string[] | undefined): number | null => {
    if (typeof header !== 'string' || !/^\d+$/.test(header)) return null;
    const seq = Number.parseInt(header, 10);
    return Number.isSafeInteger(seq) ? seq : null;
};

const dgdsTracePlugin = (): Plugin => {
    let traceRoot = process.cwd();
    let traceSequence = 0;
    let tempWriteSequence = 0;
    const pendingWrites = new Map<string, Promise<void>>();
    const latestTraceSeq = new Map<string, number>();

    const writeTraceAtomically = (
        traceDir: string,
        filename: string,
        payload: Buffer,
        seq: number | null,
    ): Promise<{ skipped: boolean }> => {
        const run = async (): Promise<{ skipped: boolean }> => {
            const lastSeq = latestTraceSeq.get(filename);
            if (seq !== null && lastSeq !== undefined && seq < lastSeq) {
                return { skipped: true };
            }
            await mkdir(traceDir, { recursive: true });
            const destPath = path.join(traceDir, filename);
            const tmpPath = path.join(traceDir, `.${filename}.${process.pid}.${tempWriteSequence++}.tmp`);
            try {
                await writeFile(tmpPath, payload);
                await rename(tmpPath, destPath);
            } catch (error) {
                await unlink(tmpPath).catch(() => {});
                throw error;
            }
            if (seq !== null) {
                latestTraceSeq.delete(filename);
                latestTraceSeq.set(filename, seq);
                if (latestTraceSeq.size > 500) {
                    const oldest = latestTraceSeq.keys().next().value;
                    if (oldest !== undefined) latestTraceSeq.delete(oldest);
                }
            }
            return { skipped: false };
        };
        const previous = pendingWrites.get(filename) ?? Promise.resolve();
        const resultPromise = previous.then(run, run);
        const tail = resultPromise.then(
            () => undefined,
            () => undefined,
        );
        pendingWrites.set(filename, tail);
        void tail.finally(() => {
            if (pendingWrites.get(filename) === tail) {
                pendingWrites.delete(filename);
            }
        });
        return resultPromise;
    };

    return {
        name: 'dgds-trace-writer',
        configResolved(config) {
            traceRoot = config.root;
        },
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
                    if (!response.writableEnded && !response.destroyed) {
                        if (!response.headersSent) response.statusCode = 400;
                        response.end();
                    }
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
                        const traceDir = path.resolve(traceRoot, 'traces');
                        const traceId = request.headers['x-dgds-trace-id'];
                        const safeTraceId =
                            typeof traceId === 'string'
                                ? traceId
                                      .replaceAll(/[^a-zA-Z0-9_.-]/g, '')
                                      .replace(/^\.+/, '')
                                      .slice(0, 100)
                                : '';
                        const suffix = String(traceSequence++).padStart(4, '0');
                        // Named diagnosticTraceId uploads overwrite intentionally so a multi-scene session writes one cumulative file.
                        const filename = safeTraceId
                            ? `${safeTraceId}.jsonl`
                            : `dgds-${new Date().toISOString().replaceAll(':', '-')}-${suffix}.jsonl`;
                        // Unsequenced uploads (e.g. manual snapshots via __DEBUG__.persistTrace) intentionally bypass stale-revision skipping.
                        const seq = parseTraceSeq(request.headers['x-dgds-trace-seq']);
                        const { skipped } = await writeTraceAtomically(traceDir, filename, Buffer.concat(chunks), seq);
                        if (!response.writableEnded && !response.destroyed) {
                            response.setHeader('content-type', 'application/json');
                            response.end(
                                JSON.stringify(
                                    skipped
                                        ? { path: `traces/${filename}`, skipped: true }
                                        : { path: `traces/${filename}` },
                                ),
                            );
                        }
                    } catch (error) {
                        if (!response.writableEnded && !response.destroyed) {
                            if (!response.headersSent) response.statusCode = 500;
                            response.setHeader('content-type', 'application/json');
                            const message = error instanceof Error ? error.message : String(error);
                            response.end(JSON.stringify({ error: message }));
                        }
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
        if (entry.name.startsWith('.')) continue;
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
    let projectRoot = process.cwd();
    let publicSourceDir = path.resolve(projectRoot, 'public');
    return {
        name: 'emit-distributable-public',
        apply: 'build',
        configResolved(config) {
            projectRoot = config.root;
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
            const noticePath = path.join(projectRoot, 'NOTICE');
            try {
                const noticeSource = await readFile(noticePath);
                this.emitFile({
                    type: 'asset',
                    fileName: 'NOTICE',
                    source: noticeSource,
                });
            } catch (error) {
                if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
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
        // Archive and lint-rule tests take several seconds under coverage or on a busy machine.
        testTimeout: 20_000,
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
