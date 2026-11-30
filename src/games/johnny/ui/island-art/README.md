# Beachcomber painted artwork

Original Codex-generated interface illustrations, 2026-10-24, under the repository's MIT license. No original-game artwork is included. These five WebPs (converted with lossless alpha from the original PNG renders) are the active skin; the earlier AGY pixel-art pass is documented in [historical notes](../../../../../docs/ui-early-pixel-study.md), with original SVGs retained in git history.

**Before modifying anything, read [Maintaining the illustrated Island UI](../../../../../docs/island-ui-art.md).** It explains provenance, palette, source coordinates, sprite measurements, independent CRT composition, responsive behavior and verification. Exact generation prompts are in `shelf-prompts.json`, `cabinet-prompts.json` and `title-prompts.json`; the model name was not exposed by the generator.

The WebPs retain the original-resolution source dimensions and alpha, not exported game captures. Do not replace their transparent screen/exterior with black, glass effects or a baked game image. Update both the JS aperture and CSS clip coordinates if the cabinet opening changes. See `../styles/island-objects.css` for shared object sampling and `../island-art.ts` for lettering windows.
