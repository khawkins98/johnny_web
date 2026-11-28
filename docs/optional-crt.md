# Optional CRT picture

Implementation follow-up to [issue #81](https://github.com/khawkins98/johnny_web/issues/81) and the [presentation lab](../tools/presentation-lab/README.md). Research #84, CRT implementation #85 and Island TV #86 shipped in [v1.4.0](https://github.com/khawkins98/johnny_web/releases/tag/v1.4.0).

## Try it

```sh
pnpm install
pnpm dev --host 127.0.0.1
```

Open the Vite URL, then **Play → Picture**, or **Options → Picture look**. Original game files are required for Johnny; follow the repository README to supply them locally. The [lab](http://127.0.0.1:5173/tools/presentation-lab/?view=compare&effect=crt) provides a synthetic fixture without game files, or can connect to locally running Johnny. The lab is a development page, not included in the production entry.

Fresh preferences use Balanced CRT and Automatic picture size, which fills the opening while a CRT look is running (see [picture sizing](island-ui-art.md)). Choose **Original picture** to turn CRT off; explicitly saved preferences are retained. Its enable state, effect settings and bypass are retained across reloads in `jc-crt-v1`. Turn it off to release the CRT renderer; with Automatic size a plain resampling pass may still use a GPU canvas at larger sizes (see [even resampling](#even-resampling-without-a-crt-look)). Bypass temporarily reveals the native canvases while retaining the GPU resources and controls.

## Picture models

**Picture look** offers Original, Subtle, Balanced, Soft, VGA beam, CRT-Lottes and saved Creative presets. Choosing a look enables that model and clears bypass; Original turns CRT off. **Advanced CRT tuning** exposes the model selector, enable checkbox and detailed controls. Changing the model inside advanced tuning retains the enable state. Each model remembers its own tuning, and changing models releases the old GPU context before creating the new renderer. Existing `jc-crt-v1` records without a model retain Creative and their old settings. VGA/Lottes use the same native-source boundary, fallback, visibility, fullscreen/resize handling and context restoration.

VGA controls describe horizontal/vertical beam width, intensity widening, assumed CRT response, raster phase, exposure and a density-filtered stripe-mask approximation. They are assumptions rather than measured monitor calibration; see [methods and limits](../tools/presentation-lab/VGA.md). A too-small output temporarily uses the normal picture and recovers after resizing. CRT-Lottes is actual pinned public-domain upstream code, with adjustable mask/bloom and a reset to its arcade-style defaults. Its [source/provenance](../src/games/johnny/ui/crt/vendor/README.md) is retained.

The advanced Guest HD pipeline is a separately licensed **lab-only** WebGL2 reference; it is not a game model. [Guest setup, GPL source and limits](../tools/presentation-lab/vendor/guest-hd/README.md).

## Even resampling without a CRT look

With **Original picture** and Automatic size the compositor can still run, effects off, purely to scale the picture. `applyScaling()` (in [`settings/viewport-scaler.ts`](../src/games/johnny/ui/settings/viewport-scaler.ts)) requests it (`setResample`) when the picture is not on a whole device-pixel multiple and has at least two device pixels per source pixel (`RESAMPLE_MIN_DEVICE_PIXELS`); the Creative shader then holds each source pixel flat and blends into its neighbour across one output pixel. At those sizes the browser offers only blur (smooth) or uneven blocks (nearest). Below two device pixels per source pixel no request is made and no GPU canvas exists: squeezing 640 dithered columns into, say, 613 beats against the dither whichever filter is used, and only a CRT look's blur hides that. An explicitly chosen cabinet size (Native, Whole-pixel steps, Fit to TV, Stretch) never requests it; TV-off and Full view size the picture themselves and always may. It is not used while a CRT look is enabled but bypassed. A WebGL failure here silently returns to the browser's scaling. Comparison on one paused Johnny frame at 2.63 device pixels per source pixel (1900×1300 CSS, DPR 2, Chromium): dither and outlines stay crisp where the browser's fit is visibly soft.

## Presets and customization

The **Balanced CRT** built-in reproduces the user's 2026-10-23 screenshot:

| Effect | Amount |
| --- | --- |
| Beam blur | 1.00 source px |
| Colour bleed | 0.70 source px |
| Bloom | 8% |
| Scanlines | 10% |
| Curvature | 1% |
| Vignette | 5% |

All six are enabled in Balanced. Subtle, Soft and Original picture are available in the main chooser. The advanced Creative buttons also include All effects off; those tuning buttons clear bypass without changing the game-wide enable checkbox.

Adjust any slider or checkbox, enter a name and choose **Save preset**. Saving the same exact name updates that entry. Choose a saved entry to load it, or **Delete preset** to remove it. Names are limited to 40 characters and the library to 20 entries. The shared `jc-crt-presets-v1` library is available to both the lab and the game on the same origin/browser profile. Creative named presets store effective effect amounts and bypass; disabled effects are stored as zero. There is no account sync or export/import in this implementation. Failed storage writes are reported and current controls still work. Storage input is validated and bounded; preset names are rendered as text.

## Presentation boundary

Shared code lives in `src/games/johnny/ui/crt/`; the lab imports it through small compatibility exports. Creative and VGA GLSL are original. CRT-Lottes is the explicitly credited public-domain upstream shader. No new package dependency is introduced.

The browser compositor checks `mainCanvas` and `canvas` once per presentation rAF and, only when their pixels, the displayed geometry or the settings may have changed, copies them into a separate 640×480 source and redraws, without invoking their renderers again. Changes are detected by counting drawing calls on the two 2D contexts (`crt/canvas-writes.mjs`); the calls themselves are untouched. A paused game therefore costs no uploads or GPU draws. During playback the engine writes its canvases on every 20 ms tick, so the saving there is the gap between 50 updates a second and the display's refresh rate. This includes live island presentation, walks/poses, fades and transitions. The splash uses a separate unfiltered title canvas. It changes no engine clock, game source pixels, faithful rasterizer or random state. Settings, timeline and HUD remain outside CRT. The original canvases are hidden only after a successful GPU draw and immediately revealed for bypass, off, failure, hidden document, zero-size stage or visible file-import panel.

The output follows the source canvas's actual CSS rectangle and current DPR each frame, rounded onto device pixels at exactly its backing size so the browser does not resample the finished picture again (when the 4096px cap applies it keeps the source rectangle instead), including existing scaling modes, resize, scroll and fullscreen changes. GPU dimensions are capped at 4096 per side and the driver's viewport/renderbuffer limit; very large displays can therefore receive a lower-density output. Creative CRT keeps a nearest-sampled base in Integer and TV-off half-step modes, and uses linear base sampling in the other modes. VGA reconstructs the source signal independently of that filter choice; Lottes retains its upstream reconstruction math. Scaling resets per-canvas `imageRendering` on every layout and reapplies `pixelated` only at whole device-pixel multiples, avoiding filter leakage and uneven blocks. The compositor reports whether a CRT look is wanted and usable (`onActiveChange`); Automatic sizing fills the opening while it is, and falls back to device-pixel sizing when CRT is off, bypassed or failed. A transient context loss does not resize the picture. Island TV uses the cabinet aperture, TV-off uses 0.5× steps, and Full view fits the page. The lab's device-aware Auto policy is now the basis of the game's Whole-pixel steps and Automatic sizes.

Blur and bleed radii are measured in source pixels. Bleed spreads chroma while preserving local luminance; bloom uses a thresholded nine-tap source neighborhood. Curvature insets the entire picture into a black surround. Scanline strength fades at low output density and is conservatively reduced with curvature to limit aliasing. Curvature and CRT cannot make arbitrary fractional scaling reproduce equal pixel blocks; 0.585× remains a useful stress case, not a recommended size.

Off allocates no GPU canvas and schedules no presentation frames. Hidden documents stop the compositor. `pagehide` releases GPU resources; `pageshow` recreates them for back/forward-cache returns. Context loss reveals the baseline; a restored context rebuilds shaders and textures automatically. If recovery does not arrive, off/on provides an explicit retry. WebGL creation, compile/link or draw exceptions reveal the normal picture. Partial initialization and normal shutdown clean up GPU resources.

## Verification and recorded limits

```sh
pnpm exec vitest run src/games/johnny/ui/crt src/games/johnny/ui/__tests__/settings.test.ts src/games/johnny/ui/__tests__/settings-sizing.test.ts src/games/johnny/ui/settings/__tests__
node --test tools/presentation-lab/scaling.test.mjs
node tools/presentation-lab/check-crt.mjs
node tools/presentation-lab/check-integration.mjs
CRT_DPR=2 node tools/presentation-lab/check-integration.mjs
pnpm build
pnpm test:golden
```

Set `LAB_URL` to your actual Vite origin for browser scripts. They use isolated agent-browser sessions and close their own browser. The integration fixture needs no proprietary assets. The synthetic integration fixture starts with CRT off to check allocation; the game defaults to Balanced CRT for fresh preferences. Checks exercise off, resize, zero-size recovery, file-import layering, bypass, real context loss/restoration, unchanged native pixels, page lifecycle, no-WebGL fallback/retry, shader-compilation failure cleanup/retry and disposal. Bypassed back/forward-cache returns also leave GPU output unallocated. Unit tests cover named preset save/update/reload/delete, text-safe names, corrupt storage, limits and storage failure. The original GPU checks cover each effect, neutral identity, scanline contrast and shared comparison controls.

Screenshots of actual Johnny and selected settings are attached to issue #81 rather than committed, respecting the repository's game-asset policy. Initial implementation validation uses Chromium 153 via agent-browser 0.37.1 on macOS, with emulated DPR 1 and 2. Firefox, Safari, physical cross-monitor/zoom testing, mobile GPU cost and long motion/performance runs remain review work. Frame submission here is not a GPU timing benchmark. The implementation reads completed layers from a separate rAF rather than receiving an engine-present event; this can add presentation latency. No performance claim is made.

## Validation record · 2026-10-23

- Focused settings/preset suite: **22 passed**. Lab geometry/VGA/Guest translation and cadence: **12 passed**.
- Both actual WebGL scripts pass; lifecycle checks pass at emulated DPR 1 and 2, including forced compile failure cleanup and retry.
- Production build and all four game-data rendering goldens pass.
- Actual Johnny: Balanced values, native canvas dimensions, enabled/current-setting persistence and named-preset reload checked. At 375×812 CSS/DPR 2, controls use one column with no modal horizontal overflow. Chromium fullscreen preserves matching source/output rectangles.
- Full serial suite with local game data before red-team fixes: **858 passed, 2 skipped**, 85 suites passed and 1 skipped, in 420.07s. The preceding parallel run was interrupted after engine timeouts under heavy load. Serial execution passed without changing engine code or test timeouts. The save-warning regression added during review passes in the focused suite.


## Credit and references

- The Balanced tuning comes from the user's screenshot; the earlier lab and GPT-6 Astra's independent rendering review informed the presentation boundary and lifecycle checks.
- Matt Sephton / gingerbeardman's [Serenity WebGL CRT shader](https://github.com/gingerbeardman/webgl-crt-shader/tree/3b4b3447a19b8819716dfca7e0286b396fbe587f) inspired a small configurable browser pass. [Upstream MIT license](https://github.com/gingerbeardman/webgl-crt-shader/blob/3b4b3447a19b8819716dfca7e0286b396fbe587f/LICENSE). No upstream code is included.
- [Libretro CRT overview](https://docs.libretro.com/shader/crt/) informed effect vocabulary and scanline aliasing considerations. The original Creative pass copies no upstream shader code; the separately imported public-domain Lottes and GPL Guest sources are identified in [NOTICE](../NOTICE) and their vendor READMEs.
- MDN's [devicePixelRatio](https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio), [imageSmoothingEnabled](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/imageSmoothingEnabled), [canvas optimization](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas), and [WEBGL_lose_context](https://developer.mozilla.org/en-US/docs/Web/API/WEBGL_lose_context) informed sizing, sampling, resource management and failure exercises.
- Johnny Castaway art remains credited to its original Dynamix/Sierra creators and the port's existing [NOTICE](../NOTICE).
