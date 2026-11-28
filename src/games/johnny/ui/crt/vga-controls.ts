import {
    createPreferencesStore,
    getSharedPreferencesStore,
    type PreferencesStore,
} from '../../state/preferences-store.ts';
import { vgaDefaults, sanitizeVga, vgaRanges, type VgaNumericKey, type VgaSettings } from './vga-model.ts';
import { readStored, type StorageLike } from './presets.ts';
import type { LottesSettings } from './lottes.ts';

const definitions: ReadonlyArray<readonly [VgaNumericKey, string, number, string]> = [
    ['horizontal', 'Horizontal spot', 0.01, 'Source px σ · filters RGB drive before light response.'],
    ['beam', 'Vertical beam', 0.01, 'Source px σ · controls the shape of scanline gaps.'],
    ['growth', 'Bright-beam widening', 0.01, 'Source px σ added at white; weakens gaps in bright areas.'],
    ['gamma', 'CRT response', 0.05, 'Drive-to-light exponent; an assumed target, not a calibration.'],
    ['phase', 'Raster phase', 0.05, 'Vertical source px · tests beam alignment against output pixels.'],
    ['exposure', 'Light exposure', 0.01, 'Output headroom · narrow beams or strong masks can clip highlights.'],
    ['mask', 'Stripe mask strength', 0.01, 'Optional grille approximation; averages away below 3 px/triad.'],
    ['triads', 'Triads across picture', 10, 'Independent tube-space pitch hypothesis; no effect with mask off.'],
];

export interface VgaControlsHandle {
    getSettings: () => VgaSettings;
    setBypass: (bypass: boolean) => void;
}

export interface LottesControlsHandle {
    getSettings: () => Required<LottesSettings>;
    setBypass: (bypass: boolean) => void;
}

export type VgaStorageKey = 'jc-game-vga-v1' | 'jc-lab-vga-v1';

export function setupVgaControls(
    container: HTMLElement,
    onChange: () => void,
    {
        storageKey = 'jc-lab-vga-v1',
        initial = null,
        preferences,
        storage,
    }: {
        storageKey?: VgaStorageKey | string;
        initial?: Partial<Record<keyof VgaSettings, unknown>> | null;
        preferences?: PreferencesStore;
        storage?: StorageLike | null;
    } = {},
): VgaControlsHandle {
    const prefs =
        preferences ??
        (storage !== undefined
            ? createPreferencesStore({ storage, migrateOnInit: false })
            : getSharedPreferencesStore());
    const isKnownKey = storageKey === 'jc-game-vga-v1' || storageKey === 'jc-lab-vga-v1';
    const adapter = prefs.asStorageAdapter();
    let state = sanitizeVga(
        initial ?? (isKnownKey ? prefs.get(storageKey) : readStored(adapter, storageKey, vgaDefaults)),
    );
    const tools = document.createElement('div');
    tools.className = 'crt-tools';
    const bypassLabel = document.createElement('label');
    bypassLabel.className = 'crt-toggle';
    const bypass = document.createElement('input');
    bypass.id = 'vga-bypass';
    bypass.type = 'checkbox';
    bypassLabel.append(bypass, 'Bypass VGA');
    const inputLabel = document.createElement('label');
    inputLabel.textContent = 'Source interpretation';
    const input = document.createElement('select');
    input.id = 'vga-input';
    input.append(new Option('Nominal CRT drive', 'drive'), new Option('sRGB light reference', 'srgb'));
    inputLabel.append(input);
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    tools.append(bypassLabel, inputLabel);
    const grid = document.createElement('div');
    grid.className = 'crt-grid';
    const rows = new Map<VgaNumericKey, { slider: HTMLInputElement; output: HTMLOutputElement }>();
    const change = (): void => {
        state = sanitizeVga({
            ...Object.fromEntries([...rows].map(([key, { slider }]) => [key, Number(slider.value)])),
            input: input.value,
            bypass: bypass.checked,
        });
        sync();
        const persisted = isKnownKey ? prefs.set(storageKey, state) : prefs.setRaw(storageKey, JSON.stringify(state));
        status.textContent = persisted
            ? 'Tuning kept in this browser.'
            : 'Tuning is session-only; browser storage is unavailable.';
        onChange();
    };
    for (const [key, label, step, helpText] of definitions) {
        const card = document.createElement('div');
        card.className = 'crt-control';
        const labelElement = document.createElement('label');
        labelElement.htmlFor = `vga-${key}`;
        labelElement.textContent = label;
        const slider = document.createElement('input');
        slider.id = `vga-${key}`;
        slider.type = 'range';
        const [min, max] = vgaRanges[key];
        Object.assign(slider, { min, max, step });
        const output = document.createElement('output');
        output.htmlFor = slider.id;
        const help = document.createElement('p');
        help.id = `${slider.id}-help`;
        help.textContent = helpText;
        slider.setAttribute('aria-describedby', help.id);
        slider.oninput = change;
        card.append(labelElement, slider, output, help);
        grid.append(card);
        rows.set(key, { slider, output });
    }
    function sync(): void {
        bypass.checked = state.bypass;
        input.value = state.input;
        for (const [key, { slider, output }] of rows) {
            slider.value = String(state[key]);
            slider.disabled = state.bypass || (key === 'gamma' && state.input === 'srgb');
            output.textContent = key === 'triads' ? String(Math.round(state[key])) : state[key].toFixed(2);
        }
    }
    const presetSpecs: ReadonlyArray<readonly [string, Partial<VgaSettings>]> = [
        ['VGA neutral', {}],
        ['Sharper beam', { horizontal: 0.25, beam: 0.25, growth: 0.04 }],
        ['Softer focus', { horizontal: 0.55, beam: 0.38, growth: 0.1 }],
    ];
    for (const [label, overrides] of presetSpecs) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.onclick = () => {
            state = { ...vgaDefaults, ...overrides };
            sync();
            change();
        };
        tools.append(button);
    }
    bypass.onchange = change;
    input.onchange = change;
    container.append(tools, grid, status);
    sync();
    return {
        getSettings: () => ({ ...state }),
        setBypass: (nextBypass) => {
            const next = Boolean(nextBypass);
            if (state.bypass === next && bypass.checked === next) return;
            bypass.checked = next;
            change();
        },
    };
}

export function setupLottesControls(
    container: HTMLElement,
    onChange: () => void,
    { initial = {} }: { initial?: LottesSettings | null } = {},
): LottesControlsHandle {
    const safeInitial = initial ?? {};
    const tools = document.createElement('div');
    tools.className = 'crt-tools';
    const bypassLabel = document.createElement('label');
    bypassLabel.className = 'crt-toggle';
    const bypass = document.createElement('input');
    bypass.id = 'lottes-bypass';
    bypass.type = 'checkbox';
    bypass.checked = safeInitial.bypass === true;
    bypassLabel.append(bypass, 'Bypass Lottes');
    const label = document.createElement('label');
    label.textContent = 'Upstream mask';
    const mask = document.createElement('select');
    mask.id = 'lottes-mask';
    ['Off', 'Compressed TV', 'Aperture grille', 'Stretched VGA (upstream default)', 'VGA'].forEach((text, i) =>
        mask.append(new Option(text, String(i))),
    );
    mask.value = String(
        Number.isInteger(safeInitial.maskType) && safeInitial.maskType! >= 0 && safeInitial.maskType! <= 4
            ? safeInitial.maskType
            : 3,
    );
    label.append(mask);
    const bloomLabel = document.createElement('label');
    bloomLabel.textContent = 'Upstream bloom';
    const bloom = document.createElement('input');
    bloom.id = 'lottes-bloom';
    bloom.type = 'range';
    Object.assign(bloom, {
        min: 0,
        max: 0.3,
        step: 0.01,
        value: Number.isFinite(safeInitial.bloom) ? Math.max(0, Math.min(0.3, safeInitial.bloom!)) : 0.15,
    });
    bloomLabel.append(bloom);
    const output = document.createElement('output');
    output.htmlFor = bloom.id;
    const change = (): void => {
        mask.disabled = bypass.checked;
        bloom.disabled = bypass.checked;
        output.textContent = Number(bloom.value).toFixed(2);
        onChange();
    };
    bypass.onchange = change;
    mask.disabled = bypass.checked;
    bloom.disabled = bypass.checked;
    mask.onchange = change;
    bloom.oninput = change;
    output.textContent = Number(bloom.value).toFixed(2);
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = 'Restore upstream defaults';
    reset.onclick = () => {
        bypass.checked = false;
        mask.value = '3';
        bloom.value = '0.15';
        change();
    };
    tools.append(bypassLabel, label, bloomLabel, output, reset);
    container.append(tools);
    return {
        getSettings: () => ({ maskType: Number(mask.value), bloom: Number(bloom.value), bypass: bypass.checked }),
        setBypass: (nextBypass) => {
            const next = Boolean(nextBypass);
            if (bypass.checked === next) return;
            bypass.checked = next;
            change();
        },
    };
}
