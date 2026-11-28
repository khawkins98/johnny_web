import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CANONICAL_FILES, OVERRIDE_MODULES } from '../overrides-index.ts';

const scriptingDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const overrideModulePattern = new RegExp(`(^|/)(${OVERRIDE_MODULES.map(escapeRegExp).join('|')})$`);
const isBoundaryImport = (specifier: string) =>
    /(^|\/)hosts\//.test(specifier) || /(^|\/)games\//.test(specifier) || overrideModulePattern.test(specifier);

const ALLOWED_LEAKS = new Set<string>([]);

const importSpecifiers = (source: string): string[] =>
    [...source.matchAll(/(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g)]
        .map((match) => match[1])
        .filter((specifier): specifier is string => Boolean(specifier));

describe('canonical execution-path import boundary', () => {
    for (const file of CANONICAL_FILES) {
        it(`${file} imports only canonical modules (documented leaks excepted)`, () => {
            const source = readFileSync(path.join(scriptingDir, file), 'utf8');
            const violations = importSpecifiers(source)
                .filter(isBoundaryImport)
                .map((specifier) => `${file} -> ${specifier}`)
                .filter((entry) => !ALLOWED_LEAKS.has(entry));
            expect(violations).toEqual([]);
        });
    }
});
