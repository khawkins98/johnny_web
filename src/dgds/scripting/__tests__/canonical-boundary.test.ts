import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';
import { builtinModules } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import { CANONICAL_FILES, OVERRIDE_MODULES } from '../overrides-index.ts';

const scriptingDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dgdsRoot = path.resolve(scriptingDir, '..');
const repoRoot = path.resolve(dgdsRoot, '../..');

const BARE_NODE_BUILTINS = [...new Set(builtinModules.map((m) => m.replace(/^node:/, '')))];
const NODE_BUILTINS = new Set(BARE_NODE_BUILTINS.flatMap((m) => [m, `node:${m}`]));

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const overrideModulePattern = new RegExp(`(^|/)(${OVERRIDE_MODULES.map(escapeRegExp).join('|')})$`);
const isPureDgdsForbiddenImport = (specifier: string) =>
    /(^|\/)hosts\//.test(specifier) ||
    /(^|\/)bottle\//.test(specifier) ||
    /(^|\/)games\//.test(specifier) ||
    /(^|\/)cli\//.test(specifier) ||
    /^(?:\.\.\/)+(?:extract|dump)(?:\.(?:mjs|ts|js))?$/.test(specifier) ||
    /^node:/.test(specifier) ||
    NODE_BUILTINS.has(specifier);
const isBoundaryImport = (specifier: string) =>
    isPureDgdsForbiddenImport(specifier) || overrideModulePattern.test(specifier);

const listPureDgdsFiles = (dir: string, prefix = ''): string[] => {
    const files: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            if (entry.name === 'hosts' || entry.name === '__tests__') continue;
            files.push(...listPureDgdsFiles(path.join(dir, entry.name), rel));
        } else if (
            /\.(?:ts|mts|cts|mjs|js|cjs)$/.test(entry.name) &&
            !/\.test\.(?:ts|mts|cts|mjs|js|cjs)$/.test(entry.name)
        ) {
            files.push(rel);
        }
    }
    return files.sort();
};

const ALLOWED_LEAKS = new Set<string>([]);

const collectModuleSpecifiers = (source: string): string[] => {
    const sf = ts.createSourceFile('probe.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const specifiers: string[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            specifiers.push(node.moduleSpecifier.text);
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
            specifiers.push(node.moduleSpecifier.text);
        } else if (
            ts.isImportEqualsDeclaration(node) &&
            ts.isExternalModuleReference(node.moduleReference) &&
            ts.isStringLiteral(node.moduleReference.expression)
        ) {
            specifiers.push(node.moduleReference.expression.text);
        } else if (
            ts.isImportTypeNode(node) &&
            ts.isLiteralTypeNode(node.argument) &&
            ts.isStringLiteral(node.argument.literal)
        ) {
            specifiers.push(node.argument.literal.text);
        } else if (ts.isCallExpression(node)) {
            const firstArg = node.arguments[0];
            if (
                firstArg &&
                ts.isStringLiteralLike(firstArg) &&
                (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
                    (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
            ) {
                specifiers.push(firstArg.text);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return specifiers;
};

describe('canonical execution-path import boundary', () => {
    for (const file of CANONICAL_FILES) {
        it(`${file} imports only canonical modules (documented leaks excepted)`, () => {
            const source = readFileSync(path.join(scriptingDir, file), 'utf8');
            const violations = collectModuleSpecifiers(source)
                .filter(isBoundaryImport)
                .map((specifier) => `${file} -> ${specifier}`)
                .filter((entry) => !ALLOWED_LEAKS.has(entry));
            expect(violations).toEqual([]);
        });
    }

    it('scans every production file in pure src/dgds/ and finds zero platform/host/bottle/game/Node imports', () => {
        const pureFiles = listPureDgdsFiles(dgdsRoot);
        expect(pureFiles.length).toBeGreaterThan(20);
        const violations: string[] = [];
        for (const rel of pureFiles) {
            const source = readFileSync(path.join(dgdsRoot, rel), 'utf8');
            for (const specifier of collectModuleSpecifiers(source)) {
                if (isPureDgdsForbiddenImport(specifier)) {
                    violations.push(`${rel} -> ${specifier}`);
                }
            }
        }
        expect(violations).toEqual([]);
    });

    it('detects side-effect imports, re-exports, dynamic imports, bare Node built-ins, and require() to restricted targets', () => {
        const probe = `
            import './timing.ts';
            import '../hosts/browser-logger.ts';
            import '../../cli/dump-writer.ts';
            import '../../extract.ts';
            import assert from 'assert';
            export { x } from '../../games/other-title/manifest.ts';
            const load = () => import('./timing-compatibility.ts');
            const req = require('../../../bottle/idb.ts');
            import('node:fs');
        `;
        const flagged = collectModuleSpecifiers(probe).filter(isBoundaryImport);
        expect(flagged).toEqual([
            '../hosts/browser-logger.ts',
            '../../cli/dump-writer.ts',
            '../../extract.ts',
            'assert',
            '../../games/other-title/manifest.ts',
            './timing-compatibility.ts',
            '../../../bottle/idb.ts',
            'node:fs',
        ]);
    });

    it('ESLint pure dgds and layer rules reject DOM APIs, static/dynamic Node built-ins, and arbitrary games/* imports while allowing pure TS', async () => {
        const eslint = new ESLint({ cwd: repoRoot });
        const pureTarget = path.join(repoRoot, 'src/dgds/compression/boundary-probe.ts');
        const bottleTarget = path.join(repoRoot, 'src/bottle/boundary-probe.ts');
        const errorRules = async (code: string, filePath = pureTarget) => {
            const [res] = await eslint.lintText(code, { filePath });
            return res!.messages.filter((m) => m.severity === 2).map((m) => m.ruleId);
        };

        expect(
            await errorRules(
                'export const f = () => globalThis.document ?? window ?? requestAnimationFrame(() => {});\n',
            ),
        ).toEqual(['no-restricted-globals', 'no-restricted-globals', 'no-restricted-globals']);

        expect(
            await errorRules(
                'export const env = () => [process.platform, Buffer.from("a"), new Image(), performance.now()];\n',
            ),
        ).toEqual(['no-restricted-globals', 'no-restricted-globals', 'no-restricted-globals', 'no-restricted-globals']);

        expect(
            await errorRules(
                "import assert from 'assert';\nimport { readFileSync } from 'node:fs';\nexport const p = [assert, readFileSync];\n",
            ),
        ).toEqual(['no-restricted-imports', 'no-restricted-imports']);

        expect(await errorRules("export const load = () => import('node:fs');\n")).toEqual(['no-restricted-syntax']);
        expect(await errorRules("export const load = () => import('assert');\n")).toEqual(['no-restricted-syntax']);
        expect(await errorRules('export const load = () => import(`node:fs`);\n')).toEqual(['no-restricted-syntax']);
        expect(await errorRules("export { x } from '../../games/other-title/manifest.ts';\n")).toEqual([
            'no-restricted-imports',
        ]);
        expect(await errorRules("export { x } from '../games/other-title/manifest.ts';\n", bottleTarget)).toEqual([
            'no-restricted-imports',
        ]);
        const dgdsRootProbe = path.join(repoRoot, 'src/dgds/boundary-probe.ts');
        expect(
            (await errorRules("export { dumpImages } from '../cli/dump-writer.ts';\n", dgdsRootProbe)).sort(),
        ).toEqual(['import-x/no-restricted-paths', 'no-restricted-imports']);
        expect((await errorRules("import '../extract.ts';\n", dgdsRootProbe)).sort()).toEqual([
            'import-x/no-restricted-paths',
            'no-restricted-imports',
        ]);
        expect((await errorRules("export const load = () => import('../../cli/dump-writer.ts');\n")).sort()).toEqual([
            'import-x/no-restricted-paths',
            'no-restricted-syntax',
        ]);
        expect(
            (await errorRules("export { dumpImages } from '../cli/dump-writer.ts';\n", bottleTarget)).sort(),
        ).toEqual(['import-x/no-restricted-paths', 'no-restricted-imports']);

        const arbitraryDgdsSubdirProbe = path.join(repoRoot, 'src/dgds/new-feature/boundary-probe.ts');
        expect((await errorRules("import '../scripting/trace.ts';\n", arbitraryDgdsSubdirProbe)).sort()).toEqual([
            'import-x/no-restricted-paths',
        ]);

        expect(
            (
                await errorRules(
                    "export { buildSyntheticDgds } from '../../test/e2e/fixtures/synthetic-dgds.ts';\n",
                    bottleTarget,
                )
            ).sort(),
        ).toEqual(['import-x/no-restricted-paths']);

        const storyProbe = path.join(repoRoot, 'src/games/johnny/story/boundary-probe.ts');
        expect(
            await errorRules(
                "import { readFileSync } from 'node:fs';\nexport const f = () => [readFileSync, window.location];\n",
                storyProbe,
            ),
        ).toEqual(['no-restricted-imports', 'no-restricted-globals']);

        const [clean] = await eslint.lintText('export const add = (a: number, b: number): number => a + b;\n', {
            filePath: pureTarget,
        });
        expect(clean!.messages).toEqual([]);
    });
});
