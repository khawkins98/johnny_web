import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import { CANONICAL_FILES, OVERRIDE_MODULES } from '../overrides-index.ts';

const scriptingDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(scriptingDir, '../../..');

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const overrideModulePattern = new RegExp(`(^|/)(${OVERRIDE_MODULES.map(escapeRegExp).join('|')})$`);
const isBoundaryImport = (specifier: string) =>
    /(^|\/)hosts\//.test(specifier) ||
    /(^|\/)bottle\//.test(specifier) ||
    /(^|\/)games\//.test(specifier) ||
    /^node:/.test(specifier) ||
    overrideModulePattern.test(specifier);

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

    it('detects side-effect imports, re-exports, dynamic imports, and require() to restricted targets', () => {
        const probe = `
            import './timing.ts';
            import '../hosts/browser-logger.ts';
            export { x } from '../../games/johnny/manifest.ts';
            const load = () => import('./timing-compatibility.ts');
            const req = require('../../../bottle/idb.ts');
            import('node:fs');
        `;
        const flagged = collectModuleSpecifiers(probe).filter(isBoundaryImport);
        expect(flagged).toEqual([
            '../hosts/browser-logger.ts',
            '../../games/johnny/manifest.ts',
            './timing-compatibility.ts',
            '../../../bottle/idb.ts',
            'node:fs',
        ]);
    });

    it('ESLint pure dgds rules reject globalThis DOM access and Node built-ins while allowing pure TS', async () => {
        const eslint = new ESLint({ cwd: repoRoot });
        const target = path.join(repoRoot, 'src/dgds/compression/boundary-probe.ts');

        const [badGlobals] = await eslint.lintText('export const f = () => globalThis.document ?? window;\n', {
            filePath: target,
        });
        expect(badGlobals!.messages.filter((m) => m.severity === 2).map((m) => m.ruleId)).toEqual([
            'no-restricted-globals',
            'no-restricted-globals',
        ]);

        const [badNodeImports] = await eslint.lintText(
            "import { readFileSync } from 'node:fs';\nimport path from 'path';\nexport const p = [readFileSync, path];\n",
            { filePath: target },
        );
        expect(badNodeImports!.messages.filter((m) => m.severity === 2).map((m) => m.ruleId)).toEqual([
            'no-restricted-imports',
            'no-restricted-imports',
        ]);

        const [clean] = await eslint.lintText('export const add = (a: number, b: number): number => a + b;\n', {
            filePath: target,
        });
        expect(clean!.messages).toEqual([]);
    });
});
