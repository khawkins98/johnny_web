import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toArrayBuffer } from '../../src/dgds/archive/tscomp.ts';
import { createBrowserFramePresenter } from '../../src/dgds/hosts/browser-frame-presenter.ts';
import { createBrowserPresentationPolicy } from '../../src/dgds/hosts/browser-presentation-policy.ts';
import { buildSpriteCanvas } from '../../src/dgds/hosts/canvas-graphics.ts';
import { loadResources } from '../../src/dgds/resource.ts';
import type { LoadedBmpResource, LoadedScrResource } from '../../src/dgds/resource.ts';
import { createSoftwareSurface } from '../../src/dgds/scripting/surface.ts';
import type { DgdsRuntimeState } from '../../src/dgds/scripting/runtime.ts';
import { buildSyntheticDgds } from './fixtures/synthetic-dgds.ts';
import { openBrowserSession, startDevServer } from './support/browser-harness.ts';
import {
    cleanupAllSandboxes,
    createTempSandbox,
    REPO_ROOT,
    runNode,
    runPnpm,
    snapshotDirState,
} from './support/cli-sandbox.ts';

const PUBLIC_DATA_DIR = path.join(REPO_ROOT, 'public', 'data');

afterEach(() => {
    cleanupAllSandboxes();
});

describe('F10: Tools & Oracle contract integration', () => {
    describe('Tier 1 — Feature Coverage', () => {
        it('[cli] F10-T1-01: presentation-lab unit tests pass without touching public/data/', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const labTests = fs
                .readdirSync(path.join(REPO_ROOT, 'tools', 'presentation-lab'))
                .filter((f) => f.endsWith('.test.mjs'))
                .map((f) => path.join('tools', 'presentation-lab', f));

            const res = await runNode(['--test', ...labTests]);
            expect(res.exitCode).toBe(0);
            expect(res.stdout).toMatch(/pass 12\b|12 passing/i);
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });

        it('[cli] F10-T1-02: faithfulness-oracle compare-lifespans selftest passes with zero public/data/', async () => {
            const res = await runNode(['tools/faithfulness-oracle/compare-lifespans.selftest.mjs']);
            expect(res.exitCode).toBe(0);
            expect(res.stdout).toMatch(/9 assertions|ok/i);
        });

        it('[browser] F10-T1-03: presentation-lab GPU integration check passes against VITE_EMPTY_PUBLIC=1 vite dev', async () => {
            const devServer = await startDevServer({ emptyPublic: true });
            try {
                const res = await runNode(['tools/presentation-lab/check-integration.mjs'], {
                    env: { LAB_URL: devServer.url },
                    timeoutMs: 60_000,
                });
                expect(res.exitCode).toBe(0);
                const parsed = JSON.parse(res.stdout) as {
                    modelChecks: string[];
                    checks: string[];
                };
                expect(parsed.modelChecks).toEqual(['vga', 'lottes']);
                expect(parsed.checks.length).toBeGreaterThanOrEqual(10);
            } finally {
                await devServer.close();
            }
        });

        it('[browser] F10-T1-04: presentation-lab interactive harness renders calibration pattern and exposes API', async () => {
            const devServer = await startDevServer({ emptyPublic: true });
            const browser = await openBrowserSession({ prefix: 'f10-t1-04' });
            try {
                await browser.open(`${devServer.url}/tools/presentation-lab/index.html?mode=vga&fixture=calibration`);
                await browser.waitForFn(
                    'window.presentationLab && typeof window.presentationLab.sampleCount === "function" && window.presentationLab.sampleCount() >= 2',
                );

                const result = await browser.eval<{
                    sampleCount: number;
                    hasConfigure: boolean;
                    hasCaptureLive: boolean;
                    hasResetMetrics: boolean;
                    metrics: {
                        fixture: string;
                        sourceSize: number[];
                        sourceHash: string;
                        effect: string;
                    };
                }>(`({
                    sampleCount: window.presentationLab.sampleCount(),
                    hasConfigure: typeof window.presentationLab.configure === 'function',
                    hasCaptureLive: typeof window.presentationLab.captureLive === 'function',
                    hasResetMetrics: typeof window.presentationLab.resetMetrics === 'function',
                    metrics: window.presentationLab.metrics(),
                })`);

                expect(result.sampleCount).toBeGreaterThanOrEqual(2);
                expect(result.hasConfigure).toBe(true);
                expect(result.hasCaptureLive).toBe(true);
                expect(result.hasResetMetrics).toBe(true);
                expect(result.metrics.fixture).toBe('calibration');
                expect(result.metrics.sourceSize).toEqual([640, 480]);
                expect(result.metrics.sourceHash).toMatch(/^[0-9a-f]{8}$/);
                expect(await browser.errors()).toEqual([]);
            } finally {
                await browser.close();
                await devServer.close();
            }
        });

        it('[cli] F10-T1-05: test:faithful and test:golden skip cleanly in an empty data directory', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const sandbox = createTempSandbox('f10-t1-05-');
            const emptyDataDir = sandbox.path('empty-data');
            fs.mkdirSync(emptyDataDir, { recursive: true });

            const faithful = await runPnpm(['run', 'test:faithful'], {
                env: { JOHNNY_DATA_DIR: emptyDataDir },
            });
            expect(faithful.exitCode).toBe(0);
            expect(faithful.stdout).toMatch(/1 passed/);
            expect(faithful.stdout).toMatch(/65 skipped/);

            const golden = await runPnpm(['run', 'test:golden'], {
                env: { JOHNNY_DATA_DIR: emptyDataDir },
            });
            expect(golden.exitCode).toBe(0);
            expect(golden.stdout).toMatch(/skipped/i);
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });
    });

    describe('Tier 2 — Boundary & Corner Cases', () => {
        it('[cli] F10-T2-01: vga-model.mjs loads and clamps vgaRanges in pure Node without DOM or Vite', async () => {
            const script = [
                "import { vgaDefaults, vgaRanges, sanitizeVga } from './tools/presentation-lab/vga-model.mjs';",
                'const clamped = sanitizeVga({ ...vgaDefaults, gamma: 9.9, triads: 50 });',
                'if (clamped.gamma !== vgaRanges.gamma[1]) throw new Error("gamma clamp failed");',
                'if (clamped.triads !== vgaRanges.triads[0]) throw new Error("triads clamp failed");',
                'console.log(JSON.stringify({ ok: true, gamma: clamped.gamma, triads: clamped.triads }));',
            ].join(' ');

            const res = await runNode(['--input-type=module', '-e', script]);
            expect(res.exitCode).toBe(0);
            expect(JSON.parse(res.stdout)).toEqual({ ok: true, gamma: 2.6, triads: 320 });
        });

        it('[cli] F10-T2-02: all 7 presentation-lab barrel re-exports resolve cleanly', async () => {
            const [crt, crtControls, lottes, shaderRenderer, vga, vgaControls, vgaModel] = await Promise.all([
                import('../../tools/presentation-lab/crt.mjs'),
                import('../../tools/presentation-lab/crt-controls.mjs'),
                import('../../tools/presentation-lab/lottes.mjs'),
                import('../../tools/presentation-lab/shader-renderer.mjs'),
                import('../../tools/presentation-lab/vga.mjs'),
                import('../../tools/presentation-lab/vga-controls.mjs'),
                import('../../tools/presentation-lab/vga-model.mjs'),
            ]);

            expect(typeof crt.createCrt).toBe('function');
            expect(typeof crtControls.setupCrtControls).toBe('function');
            expect(typeof lottes.createLottes).toBe('function');
            expect(typeof shaderRenderer.createShaderRenderer).toBe('function');
            expect(typeof vga.createVga).toBe('function');
            expect(typeof vgaControls.setupVgaControls).toBe('function');
            expect(typeof vgaModel.sanitizeVga).toBe('function');
        });

        it('[cli] F10-T2-03: tools/story-mix/simulate.mjs runs in math-only mode when archive is absent', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const sandbox = createTempSandbox('f10-t2-03-');
            const res = await runNode([
                'tools/story-mix/simulate.mjs',
                '--archive',
                sandbox.path('missing', 'SCRANTIC.SCR'),
                '--batches',
                '2',
            ]);
            expect(res.exitCode).toBe(0);
            expect(res.stdout).toContain('== math: 352 batches');
            expect(res.stdout).not.toContain('== faithful:');
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });

        it('[cli] F10-T2-04: SoftContext2D handles canvas-graphics and browser-frame-presenter without TypeError', async () => {
            const { SoftCanvas, installSoftDocument } =
                await import('../../tools/faithfulness-oracle/pixel-oracle/soft-canvas.mjs');
            const originalDocument = (globalThis as { document?: unknown }).document;
            try {
                installSoftDocument();

                const dgds = buildSyntheticDgds();
                const res = loadResources(toArrayBuffer(dgds.resourceMap), toArrayBuffer(dgds.resource001));
                const archive = res.getResource('RESOURCE.001')!;
                const intro = archive.loadEntry('INTRO.SCR') as LoadedScrResource;
                const ocean = archive.loadEntry('OCEAN00.SCR') as LoadedScrResource;
                const bgBmp = archive.loadEntry('BACKGRND.BMP') as LoadedBmpResource;

                const spriteCanvas = buildSpriteCanvas(bgBmp.images[0]!);
                expect(spriteCanvas).not.toBeNull();
                const oceanCanvas = buildSpriteCanvas(ocean.images[0]!);
                expect(oceanCanvas).not.toBeNull();
                const introCanvas = buildSpriteCanvas(intro.images[0]!);
                expect(introCanvas).not.toBeNull();

                const mainCanvas = new SoftCanvas(640, 480);
                const fgCanvas = new SoftCanvas(640, 480);

                const presenter = createBrowserFramePresenter({
                    context: fgCanvas.getContext('2d') as unknown as CanvasRenderingContext2D,
                    mainContext: mainCanvas.getContext('2d') as unknown as CanvasRenderingContext2D,
                    presentationPolicy: createBrowserPresentationPolicy({ storage: null }),
                });

                const state = {
                    scenes: [],
                    surface: createSoftwareSurface(),
                    bkgScreen: ocean,
                    bkgOcean: [ocean],
                    fadingOut: true,
                    fadingIn: false,
                    fadeOpacity: 0.25,
                    frameDelta: 20,
                    tick: 1,
                } as unknown as DgdsRuntimeState;

                presenter.present(state, {
                    compose: true,
                    clearForeground: false,
                    backgroundOnly: false,
                });

                expect(mainCanvas.data.some((byte) => byte !== 0)).toBe(true);
                expect(fgCanvas.data.some((byte) => byte !== 0)).toBe(true);
            } finally {
                if (originalDocument === undefined) {
                    delete (globalThis as { document?: unknown }).document;
                } else {
                    (globalThis as { document?: unknown }).document = originalDocument;
                }
            }
        });

        it('[cli] F10-T2-05: test:faithful and test:golden clean-skip invariants match expected counts', async () => {
            const beforeData = snapshotDirState(PUBLIC_DATA_DIR);
            const sandbox = createTempSandbox('f10-t2-05-');
            const emptyDataDir = sandbox.path('empty-data');
            fs.mkdirSync(emptyDataDir, { recursive: true });

            const reportPath = sandbox.path('faithful-report.json');
            const res = await runPnpm(
                ['exec', 'vitest', 'run', 'test/faithfulness-diff.ts', '--reporter=json', `--outputFile=${reportPath}`],
                { env: { JOHNNY_DATA_DIR: emptyDataDir } },
            );
            expect(res.exitCode).toBe(0);
            const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
                numFailedTests: number;
                numPassedTests: number;
                numPendingTests: number;
                numTotalTests: number;
            };
            expect(report.numFailedTests).toBe(0);
            expect(report.numPassedTests).toBe(1);
            expect(report.numPendingTests).toBe(65);
            expect(report.numTotalTests).toBe(66);

            const golden = await runNode(['test/render-goldens.ts'], {
                env: { JOHNNY_DATA_DIR: emptyDataDir },
            });
            expect(golden.exitCode).toBe(0);
            expect(golden.stdout).toMatch(/skipped/i);
            expect(snapshotDirState(PUBLIC_DATA_DIR)).toEqual(beforeData);
        });
    });
});
