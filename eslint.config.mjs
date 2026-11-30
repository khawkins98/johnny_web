import { builtinModules } from 'node:module';
import tseslint from 'typescript-eslint';
import importX from 'eslint-plugin-import-x';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import eslintConfigPrettier from 'eslint-config-prettier';

const RESTRICTED_PLATFORM_GLOBALS = [
    'window',
    'self',
    'document',
    'navigator',
    'location',
    'history',
    'screen',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'caches',
    'AudioContext',
    'webkitAudioContext',
    'OfflineAudioContext',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'requestIdleCallback',
    'cancelIdleCallback',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'Worker',
    'SharedWorker',
    'ServiceWorker',
    'HTMLElement',
    'HTMLCanvasElement',
    'CanvasRenderingContext2D',
    'WebGLRenderingContext',
    'WebGL2RenderingContext',
    'MutationObserver',
    'ResizeObserver',
    'IntersectionObserver',
    'matchMedia',
    'getComputedStyle',
    'alert',
    'confirm',
    'prompt',
    'fetch',
    'Image',
    'OffscreenCanvas',
    'Audio',
    'performance',
    'top',
    'parent',
    'frames',
    'innerWidth',
    'innerHeight',
    'outerWidth',
    'outerHeight',
    'devicePixelRatio',
    'addEventListener',
    'removeEventListener',
    'dispatchEvent',
    'process',
    'Buffer',
    'global',
    '__dirname',
    '__filename',
    'module',
];

const BARE_NODE_BUILTINS = [...new Set(builtinModules.map((mod) => mod.replace(/^node:/, '')))];
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const NODE_CLI_FROM = ['src/cli/**', 'src/extract.{mjs,ts}', 'src/dump.{mjs,ts}'];
const RESTRICTED_PURE_SPECIFIER_REGEX = `^((?:node:.*)|(?:${BARE_NODE_BUILTINS.map(escapeRegex).join('|')})|(?:.*\\/)?(?:hosts|bottle|games|cli)\\/.*|(?:\\.\\.\\/)+(?:extract|dump)(?:\\.(?:mjs|ts|js))?)$`;
const PURE_BOUNDARY_MESSAGE =
    'Pure dgds modules cannot import Node built-ins, hosts/, bottle/, games/, cli/, or CLI entrypoints.';

export default [
    {
        ignores: [
            'dist/**',
            'coverage/**',
            'traces/**',
            'public/**',
            'tools/**',
            'test/faithfulness-refs/**',
            'scratchpad/**',
        ],
    },
    ...tseslint.configs.recommended,
    {
        rules: {
            '@typescript-eslint/no-unused-vars': [
                'error',
                { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
            ],
        },
    },
    {
        files: ['**/*.ts'],
        rules: {
            '@typescript-eslint/consistent-type-imports': [
                'error',
                { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
            ],
        },
    },
    {
        files: ['src/**/*.{mjs,ts}'],
        ignores: ['src/**/__tests__/**', 'src/**/*.test.{mjs,ts}'],
        plugins: {
            'import-x': importX,
        },
        settings: {
            'import-x/resolver-next': [createTypeScriptImportResolver({ alwaysTryTypes: true })],
        },
        rules: {
            // Static lint rules inspect literal module specifiers and cannot trace computed `import(expr)` calls.
            'import-x/no-restricted-paths': [
                'error',
                {
                    zones: [
                        {
                            target: [
                                'src/dgds/*.{mjs,ts}',
                                'src/dgds/!(hosts|scripting)/**',
                                'src/dgds/scripting/!(scene-flow|faithful-rng|timing-compatibility|trace|diagnostics|overrides-index).{mjs,ts}',
                                'src/dgds/scripting/!(oracle)/**',
                            ],
                            from: [
                                'src/index.{mjs,ts}',
                                'src/dgds/scripting/{scene-flow,faithful-rng,timing-compatibility,trace,diagnostics,overrides-index}.{mjs,ts}',
                                'src/dgds/scripting/oracle/**',
                                'src/dgds/hosts/**',
                                'src/bottle/**',
                                'src/games/**',
                                ...NODE_CLI_FROM,
                                'tools/**',
                                'src/**/__tests__/**',
                            ],
                            message:
                                'dgds Core must remain pure and cannot import scripting tools, hosts, bottle, games, cli, tools, or tests.',
                        },
                        {
                            target: [
                                'src/dgds/scripting/{scene-flow,faithful-rng,timing-compatibility,trace,diagnostics,overrides-index}.{mjs,ts}',
                                'src/dgds/scripting/oracle/**',
                            ],
                            from: [
                                'src/index.{mjs,ts}',
                                'src/dgds/hosts/**',
                                'src/bottle/**',
                                'src/games/**',
                                ...NODE_CLI_FROM,
                            ],
                            message: 'dgds/scripting tools cannot import dgds/hosts, bottle, games, or cli.',
                        },
                        {
                            target: 'src/dgds/hosts/**',
                            from: ['src/index.{mjs,ts}', 'src/bottle/**', 'src/games/**', ...NODE_CLI_FROM],
                            message: 'dgds/hosts cannot import bottle, games, or cli.',
                        },
                        {
                            target: 'src/bottle/**',
                            from: ['src/index.{mjs,ts}', 'src/games/**', ...NODE_CLI_FROM],
                            message: 'bottle cannot import games or cli.',
                        },
                        {
                            target: 'src/games/**',
                            from: NODE_CLI_FROM,
                            message: 'Browser games cannot import Node CLI modules or entrypoints.',
                        },
                        {
                            target: [
                                'src/games/johnny/!(browser-app).{mjs,ts}',
                                'src/games/johnny/story/**',
                                'src/games/johnny/state/**',
                            ],
                            from: [
                                'src/index.{mjs,ts}',
                                'src/games/johnny/browser-app.{mjs,ts}',
                                'src/games/johnny/ui/**',
                                'src/bottle/!(game-package|debug-stage-link).{mjs,ts}',
                                ...NODE_CLI_FROM,
                            ],
                            message:
                                'games/johnny domain and state cannot import UI, CLI modules, or non-domain bottle modules (only game-package and debug-stage-link).',
                        },
                        {
                            target: 'src/games/johnny/ui/**',
                            from: [
                                'src/index.{mjs,ts}',
                                'src/games/johnny/browser-app.{mjs,ts}',
                                'src/bottle/!(host-background|debug-stage-link).{mjs,ts}',
                                ...NODE_CLI_FROM,
                            ],
                            message:
                                'games/johnny/ui cannot import the App Composition Root, CLI modules, or non-UI bottle modules (only host-background and debug-stage-link).',
                        },
                        {
                            target: 'src/**',
                            from: ['tools/**', 'test/**', 'src/**/__tests__/**'],
                            message: 'Production src/ modules cannot import tools/, test/, or __tests__/.',
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ['src/bottle/**/*.{mjs,ts}', 'src/dgds/hosts/**/*.{mjs,ts}'],
        ignores: ['src/**/__tests__/**', 'src/**/*.test.{mjs,ts}'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            regex: '(^|/)games/',
                            message: 'Shared bottle and host modules cannot import game packages under games/.',
                        },
                        {
                            regex: '(^|/)cli/',
                            message: 'Shared bottle and host modules cannot import Node CLI modules under cli/.',
                        },
                        {
                            regex: '^(\\.\\./)+(extract|dump)(\\.(mjs|ts|js))?$',
                            message: 'Shared bottle and host modules cannot import Node CLI entrypoints.',
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ['src/dgds/**/*.{mjs,ts}'],
        ignores: ['src/dgds/hosts/**', 'src/dgds/**/__tests__/**', 'src/dgds/**/*.test.{mjs,ts}'],
        rules: {
            'no-restricted-globals': ['error', { globals: RESTRICTED_PLATFORM_GLOBALS, checkGlobalObject: true }],
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            regex: '^node:',
                            message: 'Pure dgds modules must stay browser-safe and cannot import Node built-ins.',
                        },
                        {
                            regex: '(^|/)(hosts|bottle|games|cli)/',
                            message: PURE_BOUNDARY_MESSAGE,
                        },
                        {
                            regex: '^(\\.\\./)+(extract|dump)(\\.(mjs|ts|js))?$',
                            message: PURE_BOUNDARY_MESSAGE,
                        },
                    ],
                    paths: BARE_NODE_BUILTINS,
                },
            ],
            'no-restricted-syntax': [
                'error',
                {
                    selector: `ImportExpression > Literal.source[value=/${RESTRICTED_PURE_SPECIFIER_REGEX}/]`,
                    message: PURE_BOUNDARY_MESSAGE,
                },
                {
                    selector: `ImportExpression > TemplateLiteral.source[expressions.length=0] > TemplateElement[value.cooked=/${RESTRICTED_PURE_SPECIFIER_REGEX}/]`,
                    message: PURE_BOUNDARY_MESSAGE,
                },
                {
                    selector: `CallExpression[callee.name="require"] > Literal.arguments:first-child[value=/${RESTRICTED_PURE_SPECIFIER_REGEX}/]`,
                    message: PURE_BOUNDARY_MESSAGE,
                },
                {
                    selector: `CallExpression[callee.name="require"] > TemplateLiteral.arguments:first-child[expressions.length=0] > TemplateElement[value.cooked=/${RESTRICTED_PURE_SPECIFIER_REGEX}/]`,
                    message: PURE_BOUNDARY_MESSAGE,
                },
                {
                    selector: `TSExternalModuleReference > Literal.expression[value=/${RESTRICTED_PURE_SPECIFIER_REGEX}/]`,
                    message: PURE_BOUNDARY_MESSAGE,
                },
            ],
        },
    },
    {
        files: ['src/games/johnny/story/**/*.{mjs,ts}'],
        ignores: ['src/**/__tests__/**', 'src/**/*.test.{mjs,ts}'],
        rules: {
            'no-restricted-globals': ['error', { globals: RESTRICTED_PLATFORM_GLOBALS, checkGlobalObject: true }],
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            regex: '^node:',
                            message: 'Pure Johnny story domain modules cannot import Node built-ins.',
                        },
                    ],
                    paths: BARE_NODE_BUILTINS,
                },
            ],
        },
    },
    eslintConfigPrettier,
];
