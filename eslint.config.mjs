import tseslint from 'typescript-eslint';
import importX from 'eslint-plugin-import-x';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import eslintConfigPrettier from 'eslint-config-prettier';

const RESTRICTED_BROWSER_GLOBALS = [
    'window',
    'document',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'AudioContext',
    'navigator',
    'location',
    'history',
];

const NODE_BUILTIN_MODULES = [
    'fs',
    'fs/promises',
    'path',
    'os',
    'child_process',
    'url',
    'crypto',
    'stream',
    'http',
    'https',
    'net',
    'zlib',
    'buffer',
    'process',
    'util',
    'events',
    'worker_threads',
];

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
            'import-x/no-restricted-paths': [
                'error',
                {
                    zones: [
                        {
                            target: [
                                'src/dgds/*.{mjs,ts}',
                                'src/dgds/archive/**',
                                'src/dgds/compression/**',
                                'src/dgds/data/**',
                                'src/dgds/resources/**',
                                'src/dgds/utils/**',
                                'src/dgds/scripting/!(scene-flow|faithful-rng|timing-compatibility|trace|diagnostics|overrides-index).{mjs,ts}',
                            ],
                            from: [
                                'src/index.{mjs,ts}',
                                'src/dgds/scripting/{scene-flow,faithful-rng,timing-compatibility,trace,diagnostics,overrides-index}.{mjs,ts}',
                                'src/dgds/scripting/oracle/**',
                                'src/dgds/hosts/**',
                                'src/bottle/**',
                                'src/games/johnny/**',
                                'tools/**',
                                'src/**/__tests__/**',
                            ],
                            message:
                                'dgds Core must remain pure and cannot import scripting tools, hosts, bottle, games, tools, or tests.',
                        },
                        {
                            target: [
                                'src/dgds/scripting/{scene-flow,faithful-rng,timing-compatibility,trace,diagnostics,overrides-index}.{mjs,ts}',
                                'src/dgds/scripting/oracle/**',
                            ],
                            from: ['src/index.{mjs,ts}', 'src/dgds/hosts/**', 'src/bottle/**', 'src/games/johnny/**'],
                            message: 'dgds/scripting tools cannot import dgds/hosts, bottle, or games/johnny.',
                        },
                        {
                            target: 'src/dgds/hosts/**',
                            from: ['src/index.{mjs,ts}', 'src/bottle/**', 'src/games/johnny/**'],
                            message: 'dgds/hosts cannot import bottle or games/johnny.',
                        },
                        {
                            target: 'src/bottle/**',
                            from: ['src/index.{mjs,ts}', 'src/games/johnny/**'],
                            message: 'bottle cannot import games/johnny.',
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
                            ],
                            message:
                                'games/johnny domain and state cannot import UI or non-domain bottle modules (only game-package and debug-stage-link).',
                        },
                        {
                            target: 'src/games/johnny/ui/**',
                            from: [
                                'src/index.{mjs,ts}',
                                'src/games/johnny/browser-app.{mjs,ts}',
                                'src/bottle/!(host-background|debug-stage-link).{mjs,ts}',
                            ],
                            message:
                                'games/johnny/ui cannot import the App Composition Root or non-UI bottle modules (only host-background and debug-stage-link).',
                        },
                        {
                            target: 'src/**',
                            from: ['tools/**', 'src/**/__tests__/**'],
                            message: 'Production src/ modules cannot import tools/ or __tests__/.',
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
            'no-restricted-globals': ['error', { globals: RESTRICTED_BROWSER_GLOBALS, checkGlobalObject: true }],
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            regex: '^node:',
                            message: 'Pure dgds modules must stay browser-safe and cannot import Node built-ins.',
                        },
                    ],
                    paths: NODE_BUILTIN_MODULES,
                },
            ],
        },
    },
    eslintConfigPrettier,
];
