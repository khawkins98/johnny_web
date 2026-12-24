# Contributing

Follow the [README setup](README.md#run-locally) to get the app running. You can run the unit tests and build without the original game data; playback and fidelity checks need it.

## Finding your way around

Use the [documentation index](docs/README.md) to choose a guide, comparison tool or research record.

| Path | What lives here |
| --- | --- |
| `src/games/johnny/` | Johnny's scene selection, story, state (`state/`), story planner (`story/`), and UI (`ui/`) |
| `src/dgds/` | Resource parsers and the DGDS script runtime |
| `src/dgds/hosts/` | Browser scheduling, audio, and frame presentation |
| `src/bottle/` | Shared application startup, package APIs, and developer panel |
| `src/cli/` | CLI helpers such as `dump-writer.ts` |
| `test/` | Rendering goldens, comparisons with the original program, and `test/e2e/` opaque-box E2E suite |
| `tools/faithfulness-oracle/` | Capture and comparison tools for checking against the original ([overview](tools/faithfulness-oracle/README.md)) |
| `tools/presentation-lab/` | Interactive CRT/VGA shader comparison and scaling lab |
| `tools/story-mix/` | Simulates many visits to show which gags the planner picks |

Unit tests also live alongside the source in `__tests__/` directories. Read the [architecture guide](docs/architecture.md) when working on execution or rendering, and use the [diagnostics guide](docs/diagnostics.md) to investigate playback bugs.

For UI/artwork changes, start with [Maintaining the illustrated Island UI](docs/island-ui-art.md). It maps the live controls, original art/prompt files and screen/sprite coordinates, and explains how to amend the style without changing game rendering.

## Local game data

Browser imports stay in IndexedDB. Tests and command-line tools instead read files from `public/data/`.

Use the Windows 3.1 floppy image ZIP linked in the [README setup](README.md#run-locally). The [CLI extractor](src/extract.ts) checks both the ZIP SHA-256 fingerprint (the originally pinned ZIP or the Internet Archive's TorrentZipped copy) and the SHA-256 hashes of the extracted `RESOURCE.MAP`, `RESOURCE.001`, and `SCRANTIC.SCR` files before writing; it rejects other versions, unverified floppy images, and any other repackaged ZIPs unless `--force` is passed. With `--force`, hash mismatches become warnings while structural package and resource validation still runs. You can also pass an extracted `.ima` or `.img` floppy image directly to either browser import or `pnpm run extract`; a raw floppy image with canonical extracted file hashes succeeds without `--force`, and unverified releases require `--force`. Set `JOHNNY_DATA_DIR` to write into an alternate directory; the unit and golden tests read from it too.

From the repository root, run:

```bash
pnpm run extract "<path-to-zip-or-ima>"
```

Successful extraction ends with `Done! Files written to public/data/` (or the configured `JOHNNY_DATA_DIR`). Check that all three files exist:

```bash
ls public/data/RESOURCE.MAP public/data/RESOURCE.001 public/data/SCRANTIC.SCR
```

| Extraction failure | Next step |
| --- | --- |
| `File not found` | Check the ZIP or image path; keep the quotes if it contains spaces. |
| `Unsupported or corrupted ZIP file` / `Unverified or corrupted extracted file` | Compare the reported expected and actual hashes. Download the original ZIP linked above again, or re-run with `pnpm run extract -- --force "<path-to-zip-or-ima>"` to downgrade hash mismatches to warnings while still validating all required game resources. |

Keep these proprietary files out of Git. The output directories `public/data/`, `dumps/`, and `traces/` are ignored, as is `scratchpad/`, where captures of the original and other game-derived files go. Save lasting reverse-engineering findings in tests or documentation; never commit game data, captures, extracted assets, or decompiled code.

To test the first-run import screen, use `pnpm run dev:empty`. It hides local assets and opens `/?reset`, which clears the browser's imported data.

## Making changes

Use strict erasable TypeScript (`.ts`, Node 24 native type-stripping, explicit `.ts` import extensions, and `import type`), ES modules, and native Web APIs where practical. Follow the module boundary rules in `eslint.config.mjs` and formatting enforced by Prettier: keep script behavior in the DGDS runtime, browser adaptations in the host modules, and Johnny-specific behavior in `src/games/johnny/`. Give compatibility fixes a descriptive name and a focused test.

If you consult another implementation, record the upstream file and the behavior you checked in a test or document. ScummVM's DGDS engine is a GPL-3.0-or-later reference; see [NOTICE](NOTICE). Copying or adapting its source into this MIT-licensed project requires identifying its provenance and satisfying the applicable license and copyright requirements.

## Maintaining documentation

Keep the README focused on getting Johnny running and choosing a next task. Update the existing guide for detailed controls or behavior, and link to it instead of repeating its instructions in the README. Use the UI's current labels and check behavior against the relevant source.

Keep dated research, release plans, provenance and validation records as records of what was known or checked then. Add a pointer to current guidance when needed. Scene-flow pages are generated; follow [their regeneration instructions](docs/scene-flows/README.md) rather than editing the output by hand. Check relative links and heading anchors when moving or renaming material.

## Checking your work

Before opening a PR, run:

```bash
pnpm run typecheck
pnpm run lint
pnpm run format:check
pnpm test
pnpm run test:tools
pnpm run build
pnpm run test:e2e
```

For app changes, also check the affected behavior in the browser (use `pnpm run test:e2e:cli` for CLI/build/tool E2E checks only, or `pnpm run test:e2e:browser` for browser E2E checks). The browser E2E checks (`test:e2e` and `test:e2e:browser`) require the `agent-browser` CLI on `PATH` (or `/opt/homebrew/bin/agent-browser`, or an explicit `AGENT_BROWSER_BIN` override) and a working Chromium installation. Use `pnpm run test:watch` while developing, or `pnpm run test:coverage` for a coverage report.

For rendering or scheduling changes, extract the game data first, then run:

```bash
pnpm test
pnpm run test:golden
```

**CI has no game data.** It runs `typecheck`, `lint`, `format:check`, `test`, `test:tools`, `build`, and `test:e2e:cli`, while skipping data-dependent gag, faithfulness, and rendering checks. `pnpm run build` excludes `public/data/` from `dist/`, and `pnpm run test:e2e` isolates its no-data CLI/build/browser checks so it is safe to run locally even after extracting `public/data/`. A green CI run therefore doesn't establish fidelity to the original. Run those checks locally with data present; `test:golden` also skips when data is absent.

Only run `pnpm run test:golden:update` after visually reviewing an intentional rendering change. To run just the comparison with the original program, use `pnpm run test:faithful`. Regenerating its reference recordings requires a patched DOSBox-X build; see the [oracle methodology](tools/faithfulness-oracle/METHODOLOGY.md). If a change makes the port differ from the original on purpose, add it to [accepted differences](docs/accepted-deviations.md).

For rendering bugs, enable [diagnostics](docs/diagnostics.md), reproduce the issue, and attach a downloaded JSONL trace.

## Pull requests

Keep each PR to one logical change. Describe what changed, why, and how you checked it; link related issues. All changes go through a PR rather than directly to `main`, and each PR should be squash-merged as one commit.

Use [Conventional Commits](https://www.conventionalcommits.org) with a subject under 72 characters, for example:

```text
feat(audio): support stereo sample playback
fix(resource): handle missing PAL entries gracefully
docs: clarify local setup
```
