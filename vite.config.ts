import { defineConfig } from 'vitest/config';
import { mkdir, rm, writeFile } from 'node:fs/promises';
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

const dgdsTracePlugin = (): Plugin => {
    let traceSequence = 0;
    return {
        name: 'dgds-trace-writer',
        configureServer(server) {
            server.middlewares.use('/__dgds_trace', (request, response, next) => {
                if (request.method !== 'POST') return next();
                const chunks: Buffer[] = [];
                request.on('data', (chunk: Buffer | Uint8Array) => chunks.push(Buffer.from(chunk)));
                request.on('end', async () => {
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

const stripProprietaryDataPlugin = (): Plugin => {
    let resolvedOutDir = path.resolve(process.cwd(), 'dist');
    return {
        name: 'strip-proprietary-data',
        apply: 'build',
        configResolved(config) {
            resolvedOutDir = path.resolve(config.root, config.build.outDir);
        },
        async closeBundle() {
            await rm(path.join(resolvedOutDir, 'data'), { recursive: true, force: true });
        },
    };
};

export default defineConfig({
    base: process.env.VITE_BASE_PATH ?? '/',
    publicDir: process.env.VITE_EMPTY_PUBLIC ? false : 'public',
    plugins: [dgdsTracePlugin(), stripProprietaryDataPlugin()],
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
});
