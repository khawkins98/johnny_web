# Debugging playback

Press `D` to open the developer panel and enable diagnostics. You can also turn diagnostics on in Settings (`S`). Enable them before reproducing a bug: each capture starts at the current engine tick.

## Capture a trace

1. Enable diagnostics, then reproduce the issue.
2. Soon after reproducing the bug, click **Download JSONL Trace** in the developer panel.
3. Attach the file to your bug report with the build ID shown in the panel and a description of what you saw.

A session starts with build, browser, display and engine metadata, followed by scene, drawing, timing and audio events. The rolling capture can discard that opening record, so include the panel's build ID separately. See the [trace reference](#trace-reference) for event details and capture limits.

To enable diagnostics as the page loads, use:

| URL query | Output |
| --- | --- |
| `?debug` | Structured trace and concise console events |
| `?debug=verbose` | The same trace plus per-sprite console logs |

The panel's **Console detail** control changes log verbosity without a reload. Settings exposes the same Off, On, and Verbose choices.

## Preview calendar behavior

The panel's **Holiday Theme** selector previews Calendar, None, St Patrick's Day, Halloween, Christmas, or New Year without changing your system clock. Calendar is the default.

**Saved day for normal playback** sets or advances saved story progress. **Simulated day for this run** applies only to a debug run and leaves saved progress alone; see [developer panel runs](johnny-host-behavior.md#developer-panel-runs). For the visitor-facing day exploration and explicit **Play selected day/time** control, see the [story timeline guide](story-timeline-guide.md); for automatic day progression, see [Johnny's 11-day story](story-over-time.md#viewing-or-changing-the-story-day).

## Inspect the original resources

After [extracting local game data](../CONTRIBUTING.md#local-game-data), run:

```bash
pnpm run dump
```

This regenerates resource indexes, compressed entries, decoded images, ADS/TTM script listings, and audio samples under `dumps/`. That directory is ignored and disposable. Keep findings in tests or the relevant documentation so they survive regeneration.

## Access traces from scripts

Global `window.__DGDS__` is not attached automatically in production. When automation or a developer harness needs programmatic access to the debug adapter, supply the opt-in `onDebugAdapterReady(adapter)` callback to `runJohnnyCastaway` / `runBrowserPresentation` / `setupDebugUI`, or import `__DEBUG__` from `src/dgds/hosts/browser-process.ts`:

```js
adapter.getTrace()     // Read recorded events
adapter.saveTrace()    // Download the capture
adapter.persistTrace() // Write through the Vite development endpoint
```

During Vite development, runtime stops automatically save a bounded snapshot under the ignored `traces/` directory. Successive scenes in one diagnostic session overwrite the same snapshot. Production builds support explicit downloads but don't automatically post traces.

## Trace reference

| Setting | Output |
| --- | --- |
| Off | No diagnostics |
| On | Concise console events, structured events and pixel fingerprints |
| Verbose | The same, plus per-sprite console logs |

A capture holds at most 50,000 events and spans successive ADS runtimes, including host selections, walking interludes, transitions and relevant settings/debug actions. It records named controls and values rather than arbitrary pointer movement, typing or page content. When full, it drops the oldest events, including `session-start`. Download soon after reproducing the bug to retain its context. `runtime-stop` and `session-stop` records report the dropped count when those events occur.

| Event | Details |
| --- | --- |
| `session-start` | Application/build, engine, timing profile, page, browser-reported capability and display metadata |
| `frame-timing-map` | Authored and mapped delays, with applied patch names |
| `browser-presentation` | Foreground clear/upload/reuse decisions, retained-composition identity, pixel fingerprints, fades and cloud count |
| `audio-sample` | Sample requests and whether audio playback started |

The Vite development endpoint `/__dgds_trace` writes one bounded snapshot per diagnostic session to ignored `traces/`. Runtime stops overwrite that session's snapshot; disabling diagnostics writes a stop record and persists again. A new session uses a new file. Production builds have explicit downloads and no automatic trace posts.

The developer panel shows the same build identifier as `session-start` so you can spot a stale server before downloading. Its Console detail selector stays synchronized with Settings and the debug URL mode. The panel can be dragged and resized; on short windows its outer scroll keeps the controls and resize corner reachable.
