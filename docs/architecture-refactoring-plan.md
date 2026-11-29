# Architectural Assessment & Refactoring Plan

**Baseline commit:** `3654eee` (`khawkins98/architecture`)  
**Scope:** Full architectural diagnosis, alternatives evaluation, target architecture & contracts, and incremental PR roadmap for `johnny_web` (Bottle DGDS + Johnny Castaway browser application + offline tools).

---

## 1. Executive Summary & Baseline Metrics (`3654eee`)

`johnny_web` has evolved organically into a rich, faithful 1991 DGDS interpreter and Island TV web experience, backed by reverse-engineering oracles and golden tests. Its **core DGDS interpreter** (`src/dgds/scripting/`) is already cleanly isolated by an automated boundary test (`canonical-boundary.test.mjs`), **but the layers surrounding it—host adapters, the `bottle` package shell, Johnny's story planner, imperative UI panels, CSS injection, storage/URL/event side channels, and build/static checks—have grown tightly coupled without type safety, linting, or structural boundaries.**

### 1.1 Verified Codebase Footprint (`3654eee`)

All counts below are measured directly on `/Users/khawkins/orca/workspaces/johnny_web/architecture` excluding `*/__tests__/*` and `*.test.*` for production totals (`wc -l` across `.mjs`, `.css`, `.glsl`):

| Area | Prod Code Files | Prod Code Lines | Total Non-Test Files (incl. art/JSON/docs) | Notes |
| --- | ---: | ---: | ---: | --- |
| `src/` (total) | **113** | **18,452** | 153 | `.mjs`, `.css`, `.glsl` (+ `.png`, `.webp`, `.json`, `.md`) |
| `src/` root CLIs & entry | 3 | 244 | 3 | `index.mjs` (11L), `extract.mjs` (188L), `dump.mjs` (45L) |
| `src/dgds/` (all) | 56 | 6,356 | 56 | All `.mjs` |
| ├─ `src/dgds/hosts/` | 6 | 354 | 6 | Browser adapters |
| ├─ `src/dgds/` minus `hosts/` | 50 | 6,002 | 50 | Includes 8 leaking modules (885L) + `utils/dump.mjs` (179L) |
| └─ Strictly pure DGDS core | 41 | 4,938 | 41 | `src/dgds/` minus `hosts/`, 8 leaks, and `utils/dump.mjs` |
| `src/bottle/` | 9 | 1,830 | 9 | Host shell, IDB, FAT12/TSComp extractor, debug coordinator/UI |
| `src/games/johnny/` (all) | 45 | 10,022 | 84 | Story controller, walking, clouds, UI, CSS, GLSL (+ 39 art/meta assets) |
| └─ `src/games/johnny/ui/` | 36 | 7,949 | 75 | Imperative DOM/CSS UI + `ui/crt/` WebGL/GLSL shaders |
| `src/` tests | 95 | — | — | 95 `*.test.mjs` files (94 files inside `*/__tests__/`) |
| `test/` | 3 `.mjs` | — | 69 | `faithfulness-diff.mjs`, `render-goldens.mjs`, `establishing-shot-seeds.mjs` + refs |
| `tools/` | 65 `.mjs` | — | 122 | `presentation-lab/`, `faithfulness-oracle/`, `story-mix/` |

### 1.2 Verified Tooling & Baseline Measurements

- **Runtime & Package Manager:** Node `v24.18.0` (`engines: >=24.0.0`), pnpm `10.12.1`, Vite `8.3.8`, Vitest `4.1.12`, `jsdom` `29.1.1`, `@vitest/coverage-v8` `4.1.12`.
- **Clean Checkout Condition:** Proprietary game archives under `public/data/` (`RESOURCE.MAP`, `RESOURCE.001`, `SCRANTIC.SCR`) are intentionally absent from git. Data-dependent tests skip cleanly rather than failing.

| Command | Measured Result on `3654eee` |
| --- | --- |
| `pnpm test` (`vitest run`) | **79 passed \| 17 skipped (96 files)**; **779 passed \| 138 skipped (917 tests)**; **33.75s** wall (`215.14s` `environment` CPU under global `jsdom`) |
| `pnpm exec vitest run --environment node` | **69 passed \| 17 skipped \| 10 failed (96 files)** in **5.33s** (`5.23s` `environment` CPU) — proving **only 14/96 files** (4 already pragma-tagged + 10 failures) require `jsdom` |
| `pnpm run build` (`vite build`) | **Passed in 182ms** (`dist/assets/index-*.js` `341.74 kB` / `110.58 kB` gzip; `scene-flow-preview-*.js` `2.28 kB` / `1.20 kB` gzip; `index-*.css` `14.79 kB` / `3.75 kB` gzip) |
| `pnpm run test:coverage` | **76.96% Stmts \| 71.83% Branches \| 72.76% Funcs \| 78.97% Lines** (artificially depressed by `src/dgds/utils/dump.mjs` `0%`, `oracle/report.mjs` `0%`, and `__tests__/` helpers) |
| `pnpm run test:golden` | **Skipped cleanly (`exit 0`)** — `public/data/` absent |
| `pnpm run test:faithful` | **1 passed (1 file)**, **1 passed \| 65 skipped (66 tests)** in **692ms** (`faithfulness-refs/index.json` sync check passes) |
| `node --test tools/presentation-lab/*.test.mjs` | **12 passed, 0 failed** (`298.19ms`) — **unwired** from `package.json` and CI |
| `node tools/faithfulness-oracle/compare-lifespans.selftest.mjs` | **9 passed, 0 failed** — **unwired** from `package.json` and CI |
| Type checking / Linting / Formatting | **Absent:** zero `tsconfig.json`, zero ESLint config/deps, orphaned `.prettierrc.cjs` (`prettier` not installed) |

---

## 2. Observed Architectural Assessment & Root Cause Diagnosis

### 2.1 Code Organization & Boundary Leaks

1. **Incomplete Canonical Isolation inside `src/dgds/`:**
   - `src/dgds/scripting/overrides-index.mjs` (`93-110`) + `src/dgds/scripting/__tests__/canonical-boundary.test.mjs` (`41-51`) enforce a zero-leak DAG (`ALLOWED_LEAKS` empty at line `36`) across **16 `CANONICAL_FILES`**.
   - **7 pure scripting modules lack canonical guard coverage:** `ads-walker.mjs` (451L), `ads-scene-changes.mjs` (152L), `ttm-opcodes.mjs` (328L), `script-dispatch.mjs` (90L), `scripting-log.mjs` (53L), `audio-operation.mjs` (15L), and `ttm-thread-script.mjs` (21L) are imported by `runtime.mjs` / `script-runner.mjs` with zero host dependencies, yet sit outside `CANONICAL_FILES`.
   - **8 non-canonical files inside `src/dgds/` leak host, DOM, test, or game concerns:**
     - `src/dgds/scripting/process.mjs` (251L): Explicitly documented as mislocated in `overrides-index.mjs:74-82` and `canonical-boundary.test.mjs:16-18`. Imports 5 `../hosts/*` modules (`lines 1, 17-21`), reads `import.meta.env.DEV` (`40, 58`), holds 7 module-global singletons (`23-29`), wires `diagnostics`, and exports the legacy `__DEBUG__` facade (`217-251`) directly imported by `enhanced.mjs:2` and `scene-flow-preview.mjs:7`.
     - `src/dgds/scripting/frame-renderer.mjs` (174L): Browser Canvas background renderer listed in `OVERRIDES` (`overrides-index.mjs:65-72`), importing `buildSpriteCanvas` from `../graphics.mjs:6`.
     - `src/dgds/scripting/oracle/report.mjs` (64L): **Prod-to-game and prod-to-test boundary inversion.** Lives in `src/dgds/scripting/oracle/` while importing `johnnyCastaway` from `../../../games/johnny/manifest.mjs:6`, test helper `driveGag` from `../__tests__/support/drive-gag.mjs:7`, and calling Node `process.exit(0)` (`13`). *(Note: `src/games/johnny/oracle/report.mjs` does not exist.)*
     - `src/dgds/graphics.mjs` (50L): Calls `document.createElement('canvas')` (`8`) and mutates `image._canvas = c` (`13, 24`) on decoded BMP/SCR objects.
     - `src/dgds/audio.mjs` (137L): Holds module-global `samplesSourceCache` (`8`), mutates `window.AudioContext = window.AudioContext || window.webkitAudioContext` (`11-12`), and falls back to `fetch(`${import.meta.env.BASE_URL}data/${archive}`)` (`93`).
     - `src/dgds/scripting/diagnostics.mjs` (78L): Mixes pure `parseDiagnostics` / `createDiagnosticsController` (`1-68`) with load-time `window.location.search` parsing (`70-76`) and singleton `export const diagnostics` (`78`).
     - `src/dgds/scripting/session-info.mjs` (47L): Reads Vite compile-time globals `__BOTTLE_VERSION__` / `__BOTTLE_BUILD__` (`1-2`) plus browser `navigator` (`12-21`), `window` (`23-35`), and `location` (`42`), yet is omitted from `OVERRIDES`.
     - `src/dgds/scripting/trace.mjs` (84L): Mixes pure `createTraceRecorder` (`20-84`) with `fetch(url, ...)` (`persist()` at `71-82`) and `Blob`/`document.createElement('a')`/`URL.createObjectURL` (`downloadJSONLines()` at `3-18`).
   - **`src/dgds/utils/dump.mjs` (179L):** Uses `node:fs` inside `src/dgds/` and has only one caller (`src/dump.mjs`), dragging `src/dgds/` coverage down at `0%`.

2. **`src/bottle/` Coupled to Johnny Castaway:**
   - **Hardcoded Johnny DOM IDs in `src/bottle/browser-presentation.mjs`:** Directly queries `#mainCanvas` (`64`), `#canvas` (`189`), `#start-title-picture` (`196`), `#start-overlay` (`414`), `#start-play-btn` (`415`), `#start-picture-btn` (`416`), `#start-help-btn` (`417`), `#start-help` (`418`), `#start-settings-btn` (`419`), `#data-error` (`475`), `#data-error-card` (`487`), `#file-picker` (`561`), `#upload-instruction` (`562`), `.detail` (`479`), and `.instruction` (`508`) defined in `index.html:168-220`.
   - **Hardcoded Johnny ADS list & metadata:** `src/bottle/debug-ui.mjs:225-236` hardcodes Johnny's 10 `.ADS` filenames because `src/dgds/resource-provider.mjs` (`14-20`) exposes only `has(name)` and `resolve(name)` with no `names()` listing method. `src/bottle/debug-stage-link.mjs:12-13` hardcodes `.ADS` and `storyDay < 1 || storyDay > 11`. `src/bottle/debug-run-coordinator.mjs:28-31` hardcodes Johnny status keys (`band`, `night`, `tidePhase`, `startTime`, `island`, `forceNight`, `forceHighTide`, `lowTide`).
   - **URL mutation & storage leaks in `bottle/`:** `src/bottle/idb.mjs:6,16` checks `window.location.search.includes('reset')` inside `getDB()` and mutates `window.history.replaceState`. `browser-presentation.mjs` directly reads `localStorage.getItem(soundSettingKey)` (`401, 405`), reads/clears `window.__NEXT_SCRIPT_OVERRIDE__` (`233-234`), and sets `window.__bottleDropWired = true` (`490-491`).
   - **Duplicated Archive Extraction:** `src/extract.mjs` (188L) shells out to OS `unzip` + `mtools` (`mdir`/`mcopy`) + stream `node-pkware` and hard-exits on SHA-256 mismatch, while `src/bottle/extractor.mjs` (128L) re-implements pure-JS ZIP (`fflate`), contiguous-only FAT12 parsing (`52-54`), `node-pkware/simple` `explode`, and duplicates `EXPECTED_ZIP_SHA256` (`5`) and `decompressTSComp` (`74-79`), while hardcoding `['RESOURCE.MAP', 'SCRANTIC.SC$', 'RESOURCE.00$']` (`52, 108, 114-125`).

3. **Legacy/Dead Shims & Duplicated Pipelines:**
   - `src/bottle/index.mjs` (8L) defines `BOTTLE_DGDS` and re-exports `runBrowserPresentation` + `defineGamePackage`, but has **zero importers** across `src/`, `test/`, and `tools/`.
   - `src/dgds/scripting/script-runner.mjs:20` carries a backward-compatibility re-export shim (`debugLog, verboseLog, sceneLog, sceneLabel, TTMDispatch`) only used by 4 test files (`process.test.mjs:13`, `faithful-rng.test.mjs:11`, `surface.test.mjs:2`, `plate-bake.test.mjs:6`).
   - `src/dgds/scripting/runtime.mjs:86-87` initializes unused `save: []` and `saveIndex: 0`.
   - Offscreen preview runtime bootstrap (`DgdsRuntime` + `createSoftwareSurface` + `createBrowserFramePresenter` + `createJohnnyIslandPresentationState` + `withHostBackground`) is duplicated between `src/games/johnny/ui/scene-flow-preview.mjs:38-67` and `src/games/johnny/ui/story-card-faces.mjs:155-177`.
   - `isTyping` helper is duplicated verbatim in `src/games/johnny/ui/settings.mjs:32` and `src/games/johnny/ui/enhanced.mjs:14`.

### 2.2 Imperative DOM & CSS Sprawl

1. **Monolithic UI & Domain Controllers:** Six files account for **5,829 lines (31.6% of all `src/` production code)**:
   - `src/games/johnny/ui/settings.mjs` (**1,139 lines**) — mixes CSS injection (`41-426`), `localStorage` seeding, modal construction, CRT/VGA section wiring, diagnostics/debug button, and viewport/cabinet layout math (`applyScaling`, `1023-1139`).
   - `src/games/johnny/ui/scene-flow-panel.mjs` (**1,078 lines**) — mixes CSS injection (`43-276`, `347-349`), clock notice bar (`350-412`), 16-place/11-day map & card queue, Three.js graph wiring, and ADS outline drawer.
   - `src/games/johnny/ui/playback-deck.css` (**1,044 lines**) — one monolithic stylesheet loaded via `?inline` (`enhanced.mjs:5`) and injected via `<style>` (`enhanced.mjs:25-27`).
   - `src/games/johnny/story-controller.mjs` (**1,041 lines**) — mixes static binary scene catalogue tables (`66-298`), island origin/layout compatibility (`460-530`), `jc-story-*` persistence (`391-451`), 300-unit roulette/tide/clock planner, and live/preview visit state machine.
   - `src/bottle/debug-ui.mjs` (**839 lines**) — mixes all inline `element.style.*` styling, `__DGDS__` wiring, ADS/TTM controls, stage hash sync, theme picker, 250ms polling, and `console.*` monkey-patching.
   - `src/games/johnny/ui/enhanced.mjs` (**688 lines**) — mixes `<style>` injection, TV cabinet knobs, receding shelf hover/focus state machine, Island Log drawer, keyboard shortcuts, and DOM scraping.
2. **6 Injected/Inline `<style>` Blocks vs. 5 Static CSS Files:**
   - Static CSS (`1,625 lines`): `island-cabinet.css` (39L), `island-theme.css` (214L), `island-objects.css` (48L), `splash.css` (280L) imported by `settings.mjs:1-5`, plus `playback-deck.css` (1,044L) injected via `?inline` in `enhanced.mjs:5,25-27`.
   - Injected/inline `<style>` sites: (1) `index.html:10-152,155`, (2) `settings.mjs:41-426` (385L CSS string, which also interpolates `${iconTooltipCss}` at `424` from `src/games/johnny/ui/icon-tooltip.mjs:1-33`, 33L, also imported at `scene-flow-panel.mjs:31`), (3) `scene-flow-panel.mjs:43-276` (233L CSS string), (4) `scene-flow-panel.mjs:347-349` injecting `STEPPER_STYLE` (`story-stepper.mjs:22-67`) + `ISLAND_MAP_STYLE` (`island-map.mjs:21-146`), (5) `enhanced.mjs:25-27` (`playback-deck.css?inline`), (6) `crt/presentation.mjs:27-29` (`#root.jc-crt-active`). Meanwhile `src/bottle/debug-ui.mjs` has zero `.css` files and uses inline `style.*` assignments throughout.
3. **Cross-Panel DOM Scraping & Synthetic Event Dispatch:**
   - `enhanced.mjs` scrapes the settings modal's DOM via `document.querySelector('[data-setting="tv-tab"]')` (`117-120`), `document.querySelector('[data-setting="sound"]')` (`188-191`, `473`), mutates `.value`, and dispatches synthetic `new Event('change')` so `settings.mjs` persists changes.
   - `settings.mjs:816` opens the debug panel by dispatching a synthetic `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }))`.

### 2.3 Fragmented State, Singletons & Implicit Side Channels

1. **19 `localStorage` Keys Scattered Across 8 Files (17 Active + 2 Retired):**
   - `jc-sound` (`settings.mjs:615,618`, `browser-presentation.mjs:401,405`)
   - `jc-scale-mode` (`settings.mjs:30,36,533,538,1013`)
   - `jc-clouds` (`settings.mjs:36,664,666`, `browser-presentation-policy.mjs:33` -> `frame-renderer.mjs:86`)
   - `jc-waves` (`settings.mjs:36,691,693`, `browser-presentation-policy.mjs:33` -> `frame-renderer.mjs:90`)
   - `jc-time` (`settings.mjs:36,455,718,720`, `scene-flow-panel.mjs:398,404`, `frame-renderer.mjs:60`)
   - `jc-shelf` (`settings.mjs:36`, `enhanced.mjs:101,128,243`)
   - `jc-tv-tab` (`settings.mjs:36,636,639`, `enhanced.mjs:106,122`)
   - `jc-start-time-hhmm` (`start-time.mjs:70,85-86`, called from `settings.mjs` & `story-controller.mjs`)
   - `jc-story-day`, `jc-story-target`, `jc-story-date` (`story-controller.mjs:399-447,886,913-915`)
   - `jc-debug-story-day` (`debug-ui.mjs:305,315,629`)
   - `jc-holiday-theme` (`holidays.mjs:58`, `debug-ui.mjs:780,782`)
   - `jc-crt-v1` (`crt/settings.mjs:9,51`)
   - `jc-crt-presets-v1` (`crt/presets.mjs:21`, `crt/controls.mjs:59,79,87`)
   - `jc-game-vga-v1`, `jc-lab-vga-v1` (`crt/vga-controls.mjs:13,15,28`, `crt/settings.mjs:56`)
   - *Retired:* `jc-experience` (`settings.mjs:38` `removeItem`), `jc-start-time` (`start-time.mjs:26` `removeItem`)
   - *(Plus 2 IndexedDB databases: `'BottleDGDS'` in `src/bottle/idb.mjs:20` and `'jc-card-faces'` in `src/games/johnny/ui/story-card-faces.mjs:270,281`.)*
2. **Globals, Events, Observers, History, Timers & Monkey-Patches:**
   - **3 `window.__*` globals + 2 compile-time defines:** `window.__DGDS__` (`debug-ui.mjs:8`), `window.__NEXT_SCRIPT_OVERRIDE__` (`browser-presentation.mjs:233-234`, `debug-ui.mjs:477,513,516`), `window.__bottleDropWired` (`browser-presentation.mjs:490-491`), `__BOTTLE_VERSION__` & `__BOTTLE_BUILD__` (`vite.config.js:54-55`, `session-info.mjs:1-2`).
   - **3 `window` CustomEvents:** `'johnny-playing'` (`browser-app.mjs:31` -> `loading-screen.mjs:45,51`), `'johnny-full-view'` (`browser-app.mjs:32`, `settings.mjs:565` -> `enhanced.mjs:322,676`), `'johnny-tv-tab'` (`settings.mjs:640` -> `enhanced.mjs:114,683`).
   - **2 `MutationObserver` class triggers:** `loading-screen.mjs:48-52` watches `#start-overlay`/`#data-error` `.visible` class; `saver-mode.mjs:120-121` watches `document.body` `.jc-full-view` class.
   - **5 `history.replaceState` sites:** `idb.mjs:16` (`?reset`), `debug-ui.mjs:498-502` (`#stage=...`), `debug-ui.mjs:526` (`#stage=...`), `share-link.mjs:48` (`#stage=...`), `saver-mode.mjs:105` (`?saver`).
   - **Uncleaned timer & global monkey-patch:** `debug-ui.mjs:681` starts `window.setInterval(() => renderSequenceStatus(), 250)` without cleanup; `debug-ui.mjs:806-836` permanently overwrites global `console.log`, `console.warn`, and `console.error`.
   - **Untyped Runtime Bag & Singletons:** `DgdsRuntime` (`runtime.mjs:68-132`) constructs an untyped 55-field `this.state` object, strips 7 host keys (`55-65`), and embeds `state.childScenePreview` UI stepping inside `#runAdsController` (`245-276`). Module-level singletons (`process.mjs:23-29`, `browserPlayback` in `browser-playback.mjs:74`, `diagnostics` in `diagnostics.mjs:78`) complicate isolated lifecycle testing.

### 2.4 Build, Static Verification & Test Infrastructure

1. **Zero Static Type Checking or Linting:** No `tsconfig.json`, no ESLint configuration, and `.prettierrc.cjs` is orphaned without `prettier` in `devDependencies`. Nothing prevents accidental `src/dgds/` → `src/games/` imports outside the 16 `CANONICAL_FILES`, misspelled `runtime.state.*` properties, or diverging `GamePackage` shapes.
2. **Global `jsdom` Test Overhead:** `vite.config.js:62` sets `environment: 'jsdom'` globally across all 96 Vitest files. Only **14/96** files actually need DOM APIs (4 already have `// @vitest-environment jsdom`; 10 fail under `--environment node`). Running with `--environment node` cuts test wall time from `24.73s–33.75s` to **`5.33s`** (`environment` CPU drops from `156.58s–215.14s` to `5.23s`), while eliminating jsdom cross-realm `ArrayBuffer` workarounds (e.g., `walking.test.mjs:22`). Note: Vitest `4.1.12` removed `environmentMatchGlobs`, so per-file `// @vitest-environment jsdom` is the supported mechanism.
3. **Coverage & Unwired Tests:**
   - `vite.config.js:66-67` sets `coverage.include: ['src/**/*.mjs']` (which will miss `.ts` files once migrated) and `coverage.exclude: ['src/**/*.test.mjs', 'src/extract.mjs', 'src/dump.mjs']` (failing to exclude `src/**/__tests__/**` helpers like `drive-gag.mjs`/`fixture-decoder.mjs` and `src/dgds/utils/dump.mjs`).
   - `tools/presentation-lab/*.test.mjs` (12 tests under `node --test`) and `tools/faithfulness-oracle/compare-lifespans.selftest.mjs` (9 assertions) are passing but unwired from `package.json` and CI.
4. **CI Branch Targeting:** `.github/workflows/pr.yml:3-7` runs only on `branches: [main]`, whereas `.github/workflows/no-ai-coauthors.yml` runs on all PRs and pushes. PRs targeting `khawkins98/architecture` will not trigger `pr.yml` unless updated.

---

## 3. Evaluation of Architectural Alternatives & Trade-Offs

### 3.1 Dimension A — Code Organization

| Option | Description | Pros | Cons | Verdict |
| --- | --- | --- | --- | --- |
| **A1. Status Quo + Ad-Hoc Cleanup** | Keep flat `.mjs` folders; fix only a few obvious bugs inside existing files. | Zero file moves; minimal immediate diff. | Leaves `bottle` coupled to Johnny DOM IDs, 1,100L UI monoliths intact, and no enforceable import DAG outside 16 canonical files; regressions recur. | **Rejected** |
| **A2. Multi-Package Monorepo (`pnpm-workspace.yaml`)** | Split into `packages/dgds`, `packages/bottle`, `apps/johnny` with separate `package.json` and `tsconfig.json` files. | Physical package boundaries via workspace protocol. | Adds multi-package build/tsconfig references, internal build ordering or export-map maintenance, and cross-package tooling complexity for a single private web app (`"private": true`) + local CLI tools. | **Rejected** |
| **A3. Single-Package Strict Layered Directory Architecture** | Keep one root `package.json`, clearly partition `src/dgds/{compression,resources,scripting,archive,hosts}`, `src/bottle/`, `src/games/johnny/{story,state,ui}`, and enforce strict DAG rules via ESLint `import-x/no-restricted-paths` + expanded `canonical-boundary.test.ts`. | Achieves the exact same strict DAG isolation as workspaces with zero multi-package build/publish overhead; preserves simple `vite build` (`182ms`) and direct `node` execution of `tools/` & `test/`. | Requires discipline to maintain ESLint rules (mitigated automatically in CI/lint). | **Recommended** |

### 3.2 Dimension B — Build, Static Typing & Lint Setup

| Option | Description | Pros | Cons | Verdict |
| --- | --- | --- | --- | --- |
| **B1. Vite 8 + JSDoc (`tsc --checkJs` on `.mjs`)** | Keep `.mjs` files; annotate types with JSDoc `@typedef` / `@type` comments. | Zero extension changes in `tools/` or `import` paths. | Repo currently has minimal JSDoc types; verbose boilerplate across 18.4k LOC; weak discriminated-union ergonomics for opcodes/events/stores; awkward `typescript-eslint` type-aware rule setup. | **Rejected** |
| **B2. Vite 8 + TypeScript with Separate `tsc` Emit / `tsx` Runner** | Compile `.ts` -> `dist-node/` or add `tsx`/`vite-node` to run CLIs and `tools/`. | Full TS syntax (including `enum`, namespaces). | Breaks zero-build Node execution of `src/extract`, `src/dump`, `test/render-goldens`, and `tools/*`; adds extra runtime dependencies (`tsx`) or stale build artifacts (`dist-node/`). | **Rejected** |
| **B3. Vite 8 + Vitest 4 + Strict Erasable TypeScript (`.ts`, Node 24 Native Strip-Types) + ESLint 9 + Prettier** | Migrate `.mjs` → `.ts` with `noEmit: true`, `allowImportingTsExtensions: true`, `verbatimModuleSyntax: true`, `erasableSyntaxOnly: true`, `strict: true`, `noUncheckedIndexedAccess: true`; ESLint 9 flat config (`typescript-eslint` + `eslint-plugin-import-x` + `no-restricted-globals` + `eslint-config-prettier`); Prettier using `.prettierrc.cjs`; Vitest `node` default + 14 `jsdom` pragmas. | **Zero extra runtime transpiler:** Node `v24.18.0` (`process.features.typescript === 'strip'`) runs `.ts` natively with zero flags; Vite 8 & Vitest 4 compile `.ts` natively; zero bundle size increase; full TS discriminated unions and `import type`; ~4.5x faster Vitest wall time (`node` default). | Requires explicit `.ts` extensions on relative imports, `import type` for types, no TS `enum` (use `as const` unions), and one-time import extension updates in `tools/`. | **Recommended** |

### 3.3 Dimension C — Language / Transpilation Alternatives (Rust-to-JS/WASM vs. Native JS/TS)

| Option | Concrete Repo Evidence & Engineering Trade-Offs | Verdict |
| --- | --- | --- |
| **C1. Full Rust-to-JS/WASM Rewrite (`web-sys` / `wasm-bindgen`)** | **67.4%** of `src/` (`12,450` of `18,452` prod lines across `src/bottle/`, `src/games/johnny/`, `src/dgds/hosts/`, `src/index.mjs`) is browser DOM, WebGL/GLSL CRT shaders, Web Audio, IndexedDB, CSS, and Johnny's story UI. Rewriting this in Rust adds Cargo + `wasm-pack` + `vite-plugin-wasm`, significantly inflates the current `341.74 kB` (`110.58 kB` gzip) JS payload and `182ms` `vite build`, adds async WASM init, and solves **none** of the DOM scraping, `localStorage`, or CSS sprawl root causes. | **Rejected** |
| **C2. DGDS-Core-Only Rust/WASM (`src/dgds/` core)** | Strictly pure DGDS is **~4,938 lines (26.8%)** (or **~6,002 lines / 32.5%** including non-host `dgds/`), driving a `640×480` software raster (`1.23 MB` RGBA) at **~18 fps** (`55ms` present cadence / `20ms` logical tick). JS already runs a frame tick in microseconds. Moving only DGDS core to WASM introduces per-tick JS↔WASM FFI overhead (`Surface` pixels, `frameOperations`, `audioOperations`, synchronous `resourceProvider.resolve()`, `random()` callbacks), breaks direct zero-FFI Node 24 execution of `test/faithfulness-diff.mjs`, `test/render-goldens.mjs`, `tools/faithfulness-oracle/*`, and `tools/story-mix/*`, and forces maintaining a dual-language boundary where `canonical-boundary.test.mjs` already isolates pure JS. Aligns with `docs/native-macos-screensaver-assessment.md:31`, which already rejected maintaining a second native copy of script behavior. | **Rejected** |
| **C3. Native Erasable TypeScript in Vite 8 + Node 24** | Preserves 100% of the reverse-engineered DGDS faithfulness oracle, `soft-canvas.mjs`, `render-goldens.mjs`, and `182ms` Vite build with zero FFI overhead and native Node 24 execution, while fixing the actual root causes (missing types, unguarded layer boundaries, coupled state, UI/CSS monoliths). | **Recommended** |

### 3.4 Justified Final Recommendation

Adopt **A3 (Single-Package Strict Layered Architecture) + B3 (Strict Erasable TypeScript + ESLint 9 + Prettier + Vitest `node` default) + C3 (Native JS/TS, no Rust/WASM)**. Every measured symptom in `johnny_web`—boundary leaks in `src/dgds/`, Johnny coupling in `src/bottle/`, scattered `localStorage`/events/globals, imperative DOM/CSS monoliths, and slow global `jsdom` tests—is caused by missing module/state boundaries and missing static verification, not by JavaScript runtime throughput or language limits.

---

## 4. Target Architecture & Unambiguous Contracts

### 4.1 Target Module Tree

```text
src/
├── index.ts                                  # App Composition Root entry (fonts, loading-screen, runJohnnyCastaway)
├── extract.ts                                # CLI archive extractor (imports dgds/archive/tscomp.ts)
├── dump.ts                                   # CLI asset dumper (imports src/cli/dump-writer.ts)
├── vite-env.d.ts                             # Vite client types + __BOTTLE_VERSION__ / __BOTTLE_BUILD__
├── dgds/
│   ├── archive/
│   │   └── tscomp.ts                         # Pure shared ZIP (fflate), FAT12 cluster-chain, TSComp (node-pkware/simple), SHA-256
│   ├── compression/                          # lzw.ts, rle.ts, compression.ts (pure)
│   ├── resources/                            # ads.ts, bmp.ts, pal.ts, scr.ts, ttm.ts (pure)
│   ├── data/                                 # scripting.ts (pure opcode metadata)
│   ├── palette.ts, resource.ts
│   ├── resource-provider.ts                  # Exposes has(name), resolve(name), AND names(): string[]
│   ├── utils/
│   │   └── string.ts                         # Pure string utils (dump.mjs relocated out of src/dgds/)
│   ├── scripting/                            # PURE CANONICAL CORE + PURE SCRIPTING TOOLS (0 DOM/window/fetch/fs)
│   │   ├── [23 canonical files]              # 16 existing + 7 newly guarded pure files (listed in §4.2)
│   │   ├── timing-compatibility.ts           # Injected timing profile
│   │   ├── faithful-rng.ts                   # Pure lagged-Fibonacci RNG stream
│   │   ├── scene-flow.ts                     # Pure ADS/TTM flow extractor
│   │   ├── diagnostics.ts                    # Pure parseDiagnostics + createDiagnosticsController (no window)
│   │   ├── trace.ts                          # Pure createTraceRecorder + traceFilename (no DOM/fetch)
│   │   ├── overrides-index.ts                # Canonical (23) + Override registry
│   │   └── oracle/
│   │       └── completion-model.ts           # Pure read-only predicate (report.mjs moved to tools/faithfulness-oracle/)
│   └── hosts/                                # BROWSER ADAPTERS (Canvas, Web Audio, rAF, localStorage, fetch)
│       ├── browser-process.ts                # Relocated from scripting/process.ts (explicit session controller)
│       ├── background-renderer.ts            # Relocated from scripting/frame-renderer.ts
│       ├── canvas-graphics.ts                # Relocated/extracted from dgds/graphics.ts (WeakMap cache, no ._canvas mutation)
│       ├── browser-audio-manager.ts          # Relocated/extracted from dgds/audio.ts (injected baseUrl, instance cache)
│       ├── browser-audio.ts, browser-frame-presenter.ts, browser-playback.ts,
│       │   browser-presentation-policy.ts, browser-scheduler.ts, composition-signature.ts
│       ├── browser-diagnostics.ts            # Host singleton seeded from location.search
│       ├── browser-session-info.ts           # Relocated from scripting/session-info.ts
│       └── browser-trace-export.ts           # Extracted downloadJSONLines + persistTrace
├── bottle/                                   # Reusable game-package host shell (0 Johnny IDs / 0 hardcoded ADS lists)
│   ├── game-package.ts                       # GamePackage, BottleMountTargets, BottleSessionController, StorySequenceApi
│   ├── browser-presentation.ts               # Parameterized mount targets & title-shell hooks (index.mjs deleted)
│   ├── debug-run-coordinator.ts              # Generic RunStatus / DebugRunCoordinator
│   ├── debug-stage-link.ts                   # Parameterized dayCount/extensions
│   ├── debug-ui.ts + debug-ui.css            # Dynamic ADS list via resourceProvider.names(); injected onStageHashChange; modular CSS; no setInterval/console-patch
│   ├── extractor.ts                          # Uses dgds/archive/tscomp.ts (strictHash: false) + game.resources manifest
│   ├── host-background.ts
│   └── idb.ts                                # Pure IDB store (no window.location / history.replaceState)
├── cli/
│   └── dump-writer.ts                        # Relocated from dgds/utils/dump.ts (node:fs isolated to CLI layer)
└── games/johnny/
    ├── browser-app.ts                        # App Composition Root (wires bottle, games/johnny domain/state, and games/johnny/ui)
    ├── manifest.ts, clouds.ts, island-places.ts, island-presenter.ts,
    │   start-time.ts, story-steps.ts, walking.ts   # Johnny Domain (0 UI imports)
    ├── story-controller.ts                   # Thin facade barrel re-exporting story/* (preserves tools/story-mix --controller RNG resolution)
    ├── story/                                # Split from story-controller.ts (1,041L)
    │   ├── scene-catalogue.ts                # SceneFlags, PickClass, SCENE_METRICS, FORCE_*, WAVES_OFF, FLAGS_D, JOHNNY_SCENES
    │   ├── island-origin.ts                  # accumulateIslandLayout, isLayoutCompatible, resolveIslandOrigin
    │   ├── story-progress.ts                 # jc-story-day/target/date persistence adapter
    │   ├── story-planner.ts                  # Pure 300-unit roulette, tide, clock, keyframe planner
    │   └── visit-controller.ts               # Queue, playing, heldPlace, preview/planFrom/returnToLive/keepVisit
    ├── state/                                # Centralized typed state, events & URL sync (0 UI / 0 bottle/host-background imports)
    │   ├── preferences-store.ts              # Typed store for all 17 active + 2 retired jc-* keys + injected StorageAdapter
    │   ├── ui-events.ts                      # Typed AppEventBus + JohnnyUIState (replaces CustomEvents, MutationObservers, DOM scraping)
    │   └── url-sync.ts                       # Single owner of history.replaceState (?reset, ?saver, #stage)
    └── ui/
        ├── preview-runtime.ts                # Shared offscreen UI preview runner (imports bottle/host-background; creates <canvas> for scene-flow-preview & story-card-faces)
        ├── styles/                           # Modular CSS (tokens, settings.css, scene-flow.css, icon-tooltip.css, stepper.css, island-map.css,
        │                                     # playback-deck.css, splash.css, island-theme.css, island-objects.css, island-cabinet.css)
        ├── crt/                              # renderer.ts, controls.ts, lottes.ts, shader-renderer.ts, vga.ts,
        │                                     # vga-controls.ts, vga-model.ts (pure Node-safe), presentation.ts, presets.ts, settings.ts, vendor/crt-lottes.glsl
        ├── enhanced/                         # Split from enhanced.ts: tv-cabinet.ts, playback-shelf.ts, island-log-drawer.ts
        ├── settings/                         # Split from settings.ts: viewport-scaler.ts, settings-dialog.ts, settings-sections.ts
        ├── timeline/                         # Split from scene-flow-panel.ts: timeline-dialog.ts, scene-outline.ts, clock-notice.ts
        └── loading-screen.ts, saver-mode.ts, share-link.ts, holidays.ts, transitions.ts,
            icon-tooltip.ts, dialog-background.ts, island-art.ts, island-layout.ts, island-map.ts,
            island-map-art.ts, scene-flow-graph.ts, scene-flow-preview.ts, story-card-faces.ts,
            story-step-motion.ts, story-stepper.ts
```

### 4.2 Import-Boundary Matrix & Expanded Canonical Guard

Enforced statically via ESLint `import-x/no-restricted-paths` + `no-restricted-globals` and dynamically tested via `canonical-boundary.test.ts`:

| Source Layer \ Allowed Imports | `dgds` Core (`compression`, `resources`, `archive`, `23 canonical`) | `dgds/scripting` Tools (`scene-flow`, `faithful-rng`, `timing-compat`, `trace`, `diagnostics`) | `dgds/hosts` | `bottle` | `games/johnny` Domain & `state/` | `games/johnny/ui` (incl. `preview-runtime.ts`) | App Composition Root (`src/index.ts`, `src/games/johnny/browser-app.ts`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **`dgds` Core (23 canonical + codecs)** | **Self (DAG)** | **NO** | **NO** | **NO** | **NO** | **NO** | **NO** |
| **`dgds/scripting` Tools** | **YES** | **Self** | **NO** | **NO** | **NO** | **NO** | **NO** |
| **`dgds/hosts`** | **YES** | **YES** | **Self** | **NO** | **NO** | **NO** | **NO** |
| **`bottle`** | **YES** | **YES** | **YES** | **Self** | **NO** | **NO** | **NO** |
| **`games/johnny` Domain & `state/`** | **YES** | **YES** | **YES** | **YES** (`game-package`, `debug-stage-link`) | **Self** | **NO** | **NO** |
| **`games/johnny/ui`** | **YES** | **YES** | **YES** | **YES** (`host-background`, `debug-stage-link`) | **YES** | **Self** | **NO** |
| **App Composition Root (`src/index.ts`, `src/games/johnny/browser-app.ts`)** | **YES** | **YES** | **YES** | **YES** (`browser-presentation`, `debug-ui`, `game-package`) | **YES** | **YES** | **Self** (`index` → `browser-app`) |
| **Production `src/**` (non-test)** | — | — | — | — | — | — | **Never `tools/*` or `*/__tests__/*`** |

**Composition-Root & Preview Placement Invariants:**
- `src/index.ts` and `src/games/johnny/browser-app.ts` form the **App Composition Root** layer (explicitly excluded from the `games/johnny` Domain & `state/` ESLint restriction zone), so `browser-app.ts` can wire `bottle` (`browser-presentation`, `debug-ui`), `games/johnny` Domain & `state/`, and `games/johnny/ui` together while keeping `games/johnny` Domain & `state/` strictly forbidden from importing `games/johnny/ui` or `bottle/host-background`.
- `preview-runtime.ts` lives in `src/games/johnny/ui/preview-runtime.ts` (not `state/`) because it imports `bottle/host-background.ts` and creates offscreen `<canvas>` elements for `scene-flow-preview.ts` and `story-card-faces.ts`.

**Expanded `CANONICAL_FILES` (16 → 23):** Keep the existing 16 (`runtime.ts`, `script-runner.ts`, `scene-frame.ts`, `scene-factory.ts`, `composition.ts`, `surface.ts`, `surface-frame-presenter.ts`, `frame-operation.ts`, `frame-timing.ts`, `ttm-run-state.ts`, `ttm-sequence-order.ts`, `execution-outcome.ts`, `timing.ts`, `background-resources.ts`, `trace-event.ts`, `log.ts`) and add the 7 previously unguarded pure scripting modules: `ads-walker.ts`, `ads-scene-changes.ts`, `ttm-opcodes.ts`, `script-dispatch.ts`, `scripting-log.ts`, `audio-operation.ts`, `ttm-thread-script.ts`.  
**`no-restricted-globals` on pure `src/dgds/` (excluding `hosts/`):** forbid `window`, `document`, `localStorage`, `sessionStorage`, `indexedDB`, `AudioContext`, `navigator`, `location`, `history`.

### 4.3 Build, TypeScript, ESLint, Prettier, Vitest & CI Config Specifications

- **New `devDependencies` (installed in PR #2):**
  `typescript`, `@types/node` (required by `"types": ["vite/client", "node"]`), `eslint`, `typescript-eslint`, `eslint-plugin-import-x`, `eslint-import-resolver-typescript` (resolves `.ts` import specifiers in `no-restricted-paths`), `eslint-config-prettier`, `prettier`.
- **`tsconfig.json`:**
  ```json
  {
    "compilerOptions": {
      "target": "ES2024",
      "module": "NodeNext",
      "moduleResolution": "NodeNext",
      "noEmit": true,
      "allowImportingTsExtensions": true,
      "verbatimModuleSyntax": true,
      "erasableSyntaxOnly": true,
      "strict": true,
      "noUncheckedIndexedAccess": true,
      "allowJs": true,
      "checkJs": false,
      "skipLibCheck": true,
      "types": ["vite/client", "node"]
    },
    "include": ["src", "test", "tools", "vite.config.ts"]
  }
  ```
- **`vite.config.ts` (Vitest 4.1.12):**
  - Import `{ defineConfig } from 'vitest/config'` (instead of `'vite'`) so `tsc --noEmit` resolves the `test: { ... }` block cleanly without `TS2769`.
  - `test.environment: 'node'` (default), with `// @vitest-environment jsdom` retained/added on the **exact 14 DOM test files** (`browser-presentation-start`, `debug-ui`, `session-info`, `loading-screen`, `saver-mode`, `share-link`, `enhanced`, `scene-flow-panel`, `settings-sizing`, `settings`, `story-step-motion`, `crt/controls`, `crt/presentation`, `crt/settings`).
  - `test.include`: `['src/**/*.test.{mjs,ts}', 'test/faithfulness-diff.{mjs,ts}']` (plus any added `test/e2e/**/*.test.ts` in E2E/M4).
  - `test.coverage.include`: `['src/**/*.{mjs,ts}']`.
  - `test.coverage.exclude`: `['src/**/*.test.{mjs,ts}', 'src/**/__tests__/**', 'src/extract.{mjs,ts}', 'src/dump.{mjs,ts}', 'src/cli/**', 'src/vite-env.d.ts']`.
- **`eslint.config.mjs` & Prettier Scope (`.prettierignore`):**
  - ESLint 9 flat config using `typescript-eslint` (`recommended`), `@typescript-eslint/consistent-type-imports` (`fixStyle: 'separate-type-imports'` required for Node 24 strip-types), `eslint-plugin-import-x` (`no-restricted-paths` implementing §4.2 with `eslint-import-resolver-typescript`), `no-restricted-globals` on pure `src/dgds/`, and `eslint-config-prettier` last.
  - **Explicit Scope & Ignores:** Both `eslint.config.mjs` (`ignores`) and `.prettierignore` exclude `dist/`, `coverage/`, `traces/`, `public/`, `tools/`, `test/faithfulness-refs/`, and `scratchpad/` so untouched `tools/` (65 `.mjs` files with compact `const $=id=>...` helpers and mixed browser/Node globals) do not fail PR #2 lint/format gates. `lint` and `format` / `format:check` explicitly target `src/`, `test/*.{mjs,ts}`, `vite.config.ts`, and `eslint.config.mjs`. *(Future per-folder ESLint env overrides—`globals.browser` for `tools/presentation-lab/` and `globals.node` for `tools/faithfulness-oracle/` and `tools/story-mix/`—can opt `tools/` in incrementally later.)*
- **`package.json` Scripts:**
  - Add `"typecheck": "tsc --noEmit"`, `"lint": "eslint src test/*.{mjs,ts} vite.config.ts eslint.config.mjs"`, `"format": "prettier --write src test/*.{mjs,ts} vite.config.ts eslint.config.mjs"`, `"format:check": "prettier --check src test/*.{mjs,ts} vite.config.ts eslint.config.mjs"`, `"test:tools": "node --test tools/presentation-lab/*.test.mjs && node tools/faithfulness-oracle/compare-lifespans.selftest.mjs"`.
  - Update existing CLI scripts from `.mjs` to `.ts`: `"dump": "node src/dump.ts"`, `"extract": "node src/extract.ts"`.
- **`.github/workflows/pr.yml`:** Update `branches: [main, khawkins98/architecture]` and run `typecheck`, `lint`, `format:check`, `test`, `test:tools`, and `build`.

### 4.4 Centralized State, Storage, Event & Host Mount Architecture

1. **`PreferencesStore` (`src/games/johnny/state/preferences-store.ts`):**
   - Single typed schema owning all 17 active keys (`jc-sound`, `jc-scale-mode`, `jc-clouds`, `jc-waves`, `jc-time`, `jc-shelf`, `jc-tv-tab`, `jc-start-time-hhmm`, `jc-story-day`, `jc-story-target`, `jc-story-date`, `jc-debug-story-day`, `jc-holiday-theme`, `jc-crt-v1`, `jc-crt-presets-v1`, `jc-game-vga-v1`, `jc-lab-vga-v1` — with `jc-lab-vga-v1` injectable by `presentation-lab`).
   - Migrates/cleans the 2 retired keys (`jc-experience`, `jc-start-time`) once on initialization.
   - Accepts an injected `StorageAdapter` (safe fallback when `localStorage` throws) and exposes typed `get(key)`, `set(key, value)`, and `subscribe(key, fn)`.
2. **`JohnnyUIState` / `AppEventBus` (`src/games/johnny/state/ui-events.ts`):**
   - Typed in-memory pub/sub replacing `window` CustomEvents (`johnny-playing`, `johnny-full-view`, `johnny-tv-tab`), `MutationObserver` class triggers (`loading-screen`, `saver-mode`), `[data-setting=...]` DOM scraping (`enhanced.mjs:117,188,473`), and synthetic `KeyboardEvent('d')` / `Event('change')` dispatches.
3. **`UrlSyncService` (`src/games/johnny/state/url-sync.ts`):**
   - Single owner of all `history.replaceState` mutations (`?reset` cleanup, `?saver` toggle, `#stage=...` updates from `share-link` and `debug-ui`).
   - `bottle/debug-ui.ts` never imports `games/johnny/state/url-sync.ts` and never calls `window.history.replaceState` directly; instead `setupDebugUI` / `BottleMountTargets` accepts an injected `onStageHashChange?: (hash: string) => void` callback wired by `src/games/johnny/browser-app.ts` to `UrlSyncService` (preserving `bottle -> games/johnny: NO` in §4.2).
4. **`BottleMountTargets` & `GamePackage` (`src/bottle/game-package.ts`):**
   - `runBrowserPresentation` receives explicit `mountTargets` (foreground/background canvases, title/error/picker containers), `titleShell` callbacks, and `onStageHashChange?: (hash: string) => void` (forwarded to `setupDebugUI`) instead of hardcoding `#mainCanvas`, `#start-*`, `#data-error*`, `#file-picker`, or mutating URL history directly.
   - `createEntryResourceProvider` adds `names(): string[]` (`src/dgds/resource-provider.ts`) so `debug-ui.ts` discovers `.ADS` scripts dynamically instead of hardcoding Johnny's 10 scripts.
   - `BottleSessionController` replaces module globals in `process.mjs` and removes `window.__NEXT_SCRIPT_OVERRIDE__` / `window.__bottleDropWired`. (`window.__DGDS__` is removed from production state and exposed only via an explicit opt-in debug adapter hook if required by automation.)
5. **Typed `DgdsRuntimeState` & `canvas-graphics.ts`:**
   - Replace the 55-field untyped `runtime.state` bag with strict interfaces (`DgdsRuntimeState`, `DgdsSceneNode`, `TtmEnvironment`), removing unused `save`/`saveIndex`, and extracting `childScenePreview` behind an explicit `PreviewRouteStepper` hook rather than branching inside `#runAdsController`.
   - `canvas-graphics.ts` caches rendered sprite canvases in a `WeakMap<SpriteImage, HTMLCanvasElement | null>` rather than mutating `image._canvas`, while continuing to use only `document.createElement('canvas')` / `createImageData` / `putImageData` so `tools/faithfulness-oracle/pixel-oracle/soft-canvas.mjs` remains 100% compatible.
6. **Shared Archive Unpacker (`src/dgds/archive/tscomp.ts`):**
   - Pure JS/WebCrypto unpacker using `fflate.unzipSync`, full FAT12 cluster-chain traversal (upgrading `bottle/extractor.mjs`'s contiguous-cluster assumption), `node-pkware/simple` `explode` (verified pure ESM on Node 24), and `crypto.subtle.digest('SHA-256', ...)`.
   - Defines and accepts its own plain structural archive spec interface (`TscompArchiveSpec`: expected ZIP SHA-256, required entry names, `strictHash: boolean`) — **never** importing `GamePackage` from `bottle/game-package.ts` (preserving `dgds` Core → `bottle: NO`).
   - Supports both hash policies: `strictHash: true` throws/hard-exits on ZIP SHA-256 mismatch in `src/extract.ts` (CLI), whereas `strictHash: false` warns and continues in `src/bottle/extractor.ts` (browser import).
   - Slices pooled Node `Buffer`s safely (`buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)`) before passing slices to WebCrypto / `fflate` / `node-pkware/simple`.

### 4.5 Preserved External & Tool Contracts Checklist

| Contract | Preserved Behavior & Migration Rule |
| --- | --- |
| `index.html` & URL params (`#stage=...`, `?saver`, `?reset`, `?faithfulRng=on`) | All DOM IDs in `index.html` preserved; `?reset` handled in browser bootstrap via `UrlSyncService` before `idb.ts` opens DB; `#stage=...` (via `onStageHashChange` in `debug-ui.ts`), `?saver`, and `?faithfulRng=on` behavior identical. |
| `tools/presentation-lab/` | 7 re-exports (`crt`, `crt-controls`, `lottes`, `shader-renderer`, `vga`, `vga-controls`, `vga-model`), `lab.mjs`, `production-check.html`, and `check-integration.mjs` (`lines 75, 90` dynamic imports) updated to `.ts` target paths. `vga-model.ts` MUST stay pure (zero `?raw`, zero DOM) for `node --test`, while `lottes.ts` retains `./vendor/crt-lottes.glsl?raw` for Vite. |
| `tools/story-mix/simulate.mjs` | Keep a thin `src/games/johnny/story-controller.ts` facade re-exporting `story/*` (and update `simulate.mjs` default path / `.ts`+`.mjs` fallback) so `simulate.mjs:35` (`path.dirname(controllerPath)` + `../../dgds/scripting/faithful-rng.*`) continues resolving cleanly for `--controller` across both current and older worktrees. |
| `tools/faithfulness-oracle/` | Complete caller relocation checklist across PR #2–#3: (1) `pixel-oracle/cloud-detect.mjs:15` & `pixel-oracle/host-check.mjs:35` (`src/dgds/graphics.mjs` → `src/dgds/hosts/canvas-graphics.ts` in PR #2); (2) `pixel-oracle/align-planner.mjs:23` & `pixel-oracle/render-ours.mjs:49` (`src/games/johnny/story-controller.mjs` → `.ts` in PR #2, preserved via `story-controller.ts` facade or updated to `story/*` in PR #3); (3) `measure/catalogue-flags.mjs:6` (`src/games/johnny/__tests__/catalogue-decoder.mjs` → `.ts`); (4) move `src/dgds/scripting/oracle/report.mjs` → `tools/faithfulness-oracle/phase1-report.ts`; (5) keep `browser-frame-presenter` + `canvas-graphics` compatible with `soft-canvas.mjs` `installSoftDocument()`. |
| `test/faithfulness-diff.mjs` & `test/render-goldens.mjs` | Updated specifiers if `.ts`; both continue executing under Node 24 / Vitest and skipping cleanly when `public/data/` is absent. |
| `canonical-boundary.test` & `overrides-index` | Expanded to 23 `CANONICAL_FILES`, `.ts`-anchored `OVERRIDE_MODULES`, and `ALLOWED_LEAKS = new Set([])`. |
| CLIs (`pnpm run extract`, `dump`, `test`, `build`) & `CONTRIBUTING.md` | Executed directly by Node 24 (`node src/extract.ts`, `node src/dump.ts`, `node test/render-goldens.mjs`) with zero extra runner (`tsx`). Update `CONTRIBUTING.md:27-48` in PR #2 once OS `unzip`/`mtools` (`mcopy`/`mdir`) are no longer required by `src/extract.ts`. |

---

## 5. Incremental Refactoring Roadmap Mapped to PR Deliverables (`khawkins98/architecture`)

All refactoring work lands on **`khawkins98/architecture`** (based on `3654eee`) via **squash-merged Conventional Commit PRs** (`<type>(<scope>): <summary>` `< 72` chars) with **zero AI co-author trailers** (`.github/workflows/no-ai-coauthors.yml`).

### PR #1 (M0) — Architectural Assessment & Refactoring Plan
- **Deliverable:** `docs/architecture-refactoring-plan.md` (this document).
- **Branch / Merge:** `khawkins98/arch-plan` → PR #1 targeting `khawkins98/architecture`.
- **Verification:** Independent 4-criterion rubric review, contract/tool feasibility challenge, factual/citation audit, plus `pnpm test && pnpm run build` passing cleanly.

### PR #2 (M1) — Tooling, Type Safety & Core Boundaries
- **Scope:**
  1. Install `devDependencies` (`typescript`, `@types/node`, `eslint`, `typescript-eslint`, `eslint-plugin-import-x`, `eslint-import-resolver-typescript`, `eslint-config-prettier`, `prettier`); add `tsconfig.json`, `src/vite-env.d.ts`, `eslint.config.mjs`, `.prettierignore` / `.prettierrc.cjs` wiring (scoping `lint` & `format` to `src/`, `test/*.{mjs,ts}`, `vite.config.ts`, `eslint.config.mjs` and ignoring `dist/`, `coverage/`, `traces/`, `public/`, `tools/`, `test/faithfulness-refs/`, `scratchpad/`); update `package.json` scripts (`typecheck`, `lint`, `format`, `format:check`, `test:tools`, `"dump": "node src/dump.ts"`, `"extract": "node src/extract.ts"`). Update `.github/workflows/pr.yml` to run on `khawkins98/architecture` with all checks.
  2. Update `vite.config.ts`: import `defineConfig` from `'vitest/config'`, set default `test.environment: 'node'`, add `// @vitest-environment jsdom` to the 10 remaining DOM tests (14 total), update `coverage.include` (`src/**/*.{mjs,ts}`) and `coverage.exclude` (`__tests__`, `cli/`, `extract`, `dump`).
  3. Migrate `src/` (and `test/faithfulness-diff` / `test/render-goldens` / `tools/` import specifiers, including `tools/faithfulness-oracle/pixel-oracle/{cloud-detect,host-check,align-planner,render-ours}.mjs`, `tools/faithfulness-oracle/measure/catalogue-flags.mjs`, and `tools/presentation-lab/`) cleanly from `.mjs` → `.ts` using Node 24 erasable TypeScript (`import type`, `as const`, `.ts` extensions). Keep `vga-model.ts` pure for `node --test` and `lottes.ts` `?raw` intact.
  4. Enforce DGDS/Host boundaries: relocate `process.mjs` → `dgds/hosts/browser-process.ts`, `frame-renderer.mjs` → `dgds/hosts/background-renderer.ts`, `session-info.mjs` → `dgds/hosts/browser-session-info.ts`, `oracle/report.mjs` → `tools/faithfulness-oracle/phase1-report.ts`, `dgds/utils/dump.mjs` → `src/cli/dump-writer.ts`; split `graphics.mjs` → `dgds/hosts/canvas-graphics.ts` (`WeakMap` cache; update `cloud-detect.mjs:15` and `host-check.mjs:35`), `audio.mjs` → `dgds/hosts/browser-audio-manager.ts`, `diagnostics.mjs` (pure vs `hosts/browser-diagnostics.ts`), `trace.mjs` (pure vs `hosts/browser-trace-export.ts`); expand `CANONICAL_FILES` 16 → 23; add `names()` to `resource-provider.ts`.
  5. Deduplicate & clean: extract `dgds/archive/tscomp.ts` (own plain structural `TscompArchiveSpec` interface, `strictHash: true` in `extract.ts` vs `strictHash: false` in `bottle/extractor.ts`, safe pooled-`Buffer` slicing) and update `CONTRIBUTING.md:27-48` to remove OS `unzip`/`mtools` prerequisites; extract `games/johnny/ui/preview-runtime.ts` shared by `scene-flow-preview.ts` & `story-card-faces.ts`; remove dead `src/bottle/index.mjs`, `script-runner.mjs:20` shim (updating the 4 test importers), and unused `runtime.mjs` `save`/`saveIndex`; type `DgdsRuntimeState` & extract `childScenePreview` hook.
- **Verification Criteria:** `pnpm run typecheck && pnpm run lint && pnpm run format:check && pnpm test && pnpm run test:tools && pnpm run test:golden && pnpm run test:faithful && pnpm run build` all pass with 0 errors; `canonical-boundary.test.ts` passes for all 23 canonical files; `presentation-lab` Vitest/Vite + `node --test` both pass.

### PR #3 (M2) — Centralized State, Story Controller & Bottle Decoupling
- **Scope:**
  1. Implement `PreferencesStore` (`games/johnny/state/preferences-store.ts`), `JohnnyUIState` / `AppEventBus` (`ui-events.ts`), and `UrlSyncService` (`url-sync.ts`). Replace all 19 scattered `localStorage` access sites, 3 `window` CustomEvents, 2 `MutationObserver` triggers, 5 `history.replaceState` callers (injecting `onStageHashChange` from `browser-app.ts` into `setupDebugUI` / `BottleMountTargets` so `bottle/debug-ui.ts` never imports `games/johnny/` or calls `history.replaceState`), `window.__NEXT_SCRIPT_OVERRIDE__`, and `window.__bottleDropWired`.
  2. Split `story-controller.ts` (1,041L) into `story/{scene-catalogue,island-origin,story-progress,story-planner,visit-controller}.ts`, preserving all 11-day dual-counter, tide, clock, walking, and transition semantics, keeping a thin `src/games/johnny/story-controller.ts` facade barrel re-exporting `story/*` (or updating `tools/story-mix/simulate.mjs:35` and `tools/faithfulness-oracle/pixel-oracle/{align-planner,render-ours}.mjs`) so `--controller` keeps resolving `../../dgds/scripting/faithful-rng.ts` cleanly.
  3. Decouple `bottle/browser-presentation.ts`, `bottle/debug-ui.ts`, `bottle/debug-stage-link.ts`, `bottle/debug-run-coordinator.ts`, and `bottle/idb.ts` from Johnny DOM IDs, hardcoded `adsFiles` (use `resourceProvider.names()`), Johnny day limits, and `?reset` URL mutation inside `idb.ts`.
- **Verification Criteria:** All M1 checks pass + unit tests for `PreferencesStore` (migrations + blocked storage), `UrlSyncService` (including `onStageHashChange` callback wiring), `story/*`, `bottle` mount-target injection with a non-Johnny test package; zero `window.__NEXT_SCRIPT_OVERRIDE__` / `window.__bottleDropWired` / `MutationObserver` state triggers remain.

### PR #4 (M3) — UI Component & CSS Decomposition
- **Scope:**
  1. Extract all injected/inline `<style>` blocks (`settings`, `iconTooltipCss` from `icon-tooltip.mjs:1-33` into `icon-tooltip.css` imported by `settings` & `scene-flow-panel`, `scene-flow-panel`, `story-stepper`, `island-map`, `playback-deck?inline`, `crt/presentation`) and `debug-ui` inline styles into modular `.css` files under `games/johnny/ui/styles/` and `bottle/debug-ui.css`.
  2. Remove `[data-setting=...]` cross-panel DOM scraping (`enhanced.ts`) and synthetic `KeyboardEvent('d')` / `Event('change')` dispatches (`settings.ts`, `enhanced.ts`, `crt/settings.ts`), wiring through `PreferencesStore` & `AppEventBus`; deduplicate `isTyping`.
  3. Decompose UI monoliths: `settings.ts` → `settings/{viewport-scaler,settings-dialog,settings-sections}.ts`; `scene-flow-panel.ts` → `timeline/{timeline-dialog,scene-outline,clock-notice}.ts`; `enhanced.ts` → `enhanced/{tv-cabinet,playback-shelf,island-log-drawer}.ts`; clean up `debug-ui.ts` (remove uncleaned `250ms` `setInterval` polling and global `console.*` monkey-patching in favor of subscriptions and an explicit logger sink).
- **Verification Criteria:** All M1/M2 checks pass + all 14 `jsdom` UI test suites pass + zero runtime `<style>` injections or `[data-setting=...]` queries remain in `src/`.

### E2E Track & PR #5 (M4) — Opaque-Box E2E Suite, Tier 5 Hardening & Final Architecture Review
- **Scope:**
  1. Author and run a requirement-driven opaque-box E2E suite runnable without `public/data/` (testing CLI `extract`/`dump` contracts, `vite build` output, synthetic valid DGDS archive drop/IDB boot, playback/HUD/settings/timeline/CRT workflows, `?saver` & `#stage=` URL state, and `tools/presentation-lab/` integration).
  2. Perform Tier 5 adversarial coverage & error-path hardening across refactored stores, unpackers, and UI components.
  3. Execute an independent final code/architecture audit verifying `khawkins98/architecture` matches every boundary, config, and contract in `docs/architecture-refactoring-plan.md` with zero half-migrated dead paths.
- **Verification Criteria:** 100% pass across `typecheck`, `lint`, `format:check`, `pnpm test`, `test:tools`, E2E suite, `test:golden`, `test:faithful`, `build`, and clean independent architecture compliance sign-off.

### Residual Debt (Post-PR #108 Follow-up)
- `src/bottle/game-package.ts` (`StorySequenceTitleState`, `StorySequenceStatus`, `StorySequenceApi`) and `src/bottle/debug-run-controls.ts` still expose Johnny-specific story fields (`storyDay`, `lowTide`, `night`, `island`, `forceHighTide`, `tidePhase`, `band`) rather than parameterizing Bottle over a generic game-status type. Separating those domain fields into `src/games/johnny/` and making Bottle's debug/sequence contracts generic is deferred to a follow-up PR so PR #108 stays focused on the initial layer split.
