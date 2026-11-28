/**
 * OVERRIDES index — the single, greppable record of the canonical / override boundary
 * for the DGDS scripting layer, plus WHY each override exists.
 */

export const OVERRIDE_KINDS = ['timing-correction', 'diagnostics', 'enhancement', 'host-loop'] as const;
export const OVERRIDE_BINDINGS = ['injected', 'host'] as const;

export type OverrideKind = (typeof OVERRIDE_KINDS)[number];
export type OverrideBinding = (typeof OVERRIDE_BINDINGS)[number];

export interface OverrideEntry {
    readonly module: string;
    readonly kind: OverrideKind;
    readonly binding: OverrideBinding;
    readonly why: string;
}

export const OVERRIDES: readonly OverrideEntry[] = [
    {
        module: 'timing-compatibility.ts',
        kind: 'timing-correction',
        binding: 'injected',
        why:
            "Recovers the original's two-clock cadence on machine time: maps authored " +
            '16ms-unit delays onto the port fine-tick grid and gates frame advance to the ' +
            'effective ~55ms WM_TIMER present cadence. Injected as `timingCompatibility`; the core never ' +
            'imports it, so a build without it runs the raw authored values.',
    },
    {
        module: 'trace.ts',
        kind: 'diagnostics',
        binding: 'host',
        why:
            'The observability recorder — buffers and serializes the ' +
            'per-tick event trace (with browser download/persist split into hosts/browser-trace-export.ts). ' +
            'The core only EMITS into an injected `state.trace` sink (see canonical trace-event.ts).',
    },
    {
        module: 'diagnostics.ts',
        kind: 'diagnostics',
        binding: 'host',
        why:
            'Runtime diagnostics mode and console-log gating (seeded by hosts/browser-diagnostics.ts from URL query). ' +
            'The core logs through the injected log.ts config the host pushes flags into; it never reads diagnostics.',
    },
    {
        module: '../hosts/background-renderer.ts',
        kind: 'enhancement',
        binding: 'host',
        why:
            'Browser background renderer (island, clouds, waves, time-of-day) driven by an ' +
            'injected presentation policy. Faithful script execution never reads these ' +
            'settings or wall time; this is host presentation layered on the raster.',
    },
    {
        module: '../hosts/browser-process.ts',
        kind: 'host-loop',
        binding: 'host',
        why:
            'The browser session loop: constructs the runtime, wires browser services ' +
            '(surface, scheduler, audio, presenter, resources), and pushes diagnostics/log ' +
            'config in under dgds/hosts/.',
    },
];

/** Bare module names of the override layer, in index order. */
export const OVERRIDE_MODULES: readonly string[] = OVERRIDES.map((entry) => entry.module);

/**
 * The canonical execution path: pure engine modules that import only each other.
 * `canonical-boundary.test.ts` iterates this list and fails CI if any of them
 * imports an override/host module.
 */
export const CANONICAL_FILES = [
    'runtime.ts',
    'script-runner.ts',
    'scene-frame.ts',
    'scene-factory.ts',
    'composition.ts',
    'surface.ts',
    'surface-frame-presenter.ts',
    'frame-operation.ts',
    'frame-timing.ts',
    'ttm-run-state.ts',
    'ttm-sequence-order.ts',
    'execution-outcome.ts',
    'timing.ts',
    'background-resources.ts',
    'trace-event.ts',
    'log.ts',
    'ads-walker.ts',
    'ads-scene-changes.ts',
    'ttm-opcodes.ts',
    'script-dispatch.ts',
    'scripting-log.ts',
    'audio-operation.ts',
    'ttm-thread-script.ts',
] as const;
