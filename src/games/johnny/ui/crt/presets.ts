// Values are source-pixel radii or unitless gains. No game state belongs here.
export interface CrtNumericSettings {
    blur: number;
    bleed: number;
    bloom: number;
    scanlines: number;
    curvature: number;
    vignette: number;
}

export type CrtNumericKey = keyof CrtNumericSettings;

export interface CrtSettings extends CrtNumericSettings {
    bypass: boolean;
}

export interface StoredCrtPreset {
    name: string;
    settings: CrtSettings;
}

export interface StorageLike {
    getItem: (key: string) => string | null;
    setItem?: (key: string, value: string) => void;
}

export const limits: Readonly<CrtNumericSettings> = {
    blur: 2,
    bleed: 4,
    bloom: 1,
    scanlines: 0.5,
    curvature: 0.3,
    vignette: 0.6,
};

export const presets: Readonly<Record<'subtle' | 'balanced' | 'soft' | 'neutral', Readonly<CrtNumericSettings>>> = {
    subtle: { blur: 0.5, bleed: 0, bloom: 0, scanlines: 0.12, curvature: 0, vignette: 0 },
    balanced: { blur: 1, bleed: 0.7, bloom: 0.08, scanlines: 0.1, curvature: 0.01, vignette: 0.05 },
    soft: { blur: 0.9, bleed: 1.5, bloom: 0.18, scanlines: 0.15, curvature: 0.08, vignette: 0.12 },
    neutral: { blur: 0, bleed: 0, bloom: 0, scanlines: 0, curvature: 0, vignette: 0 },
};

const clampLimit = (value: unknown, max: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0;

export function sanitizeSettings(input: Partial<Record<keyof CrtSettings, unknown>> | null = {}): CrtSettings {
    return {
        bypass: input?.bypass === true,
        blur: clampLimit(input?.blur, limits.blur),
        bleed: clampLimit(input?.bleed, limits.bleed),
        bloom: clampLimit(input?.bloom, limits.bloom),
        scanlines: clampLimit(input?.scanlines, limits.scanlines),
        curvature: clampLimit(input?.curvature, limits.curvature),
        vignette: clampLimit(input?.vignette, limits.vignette),
    };
}

export function readStored<T>(storage: StorageLike | null | undefined, key: string, fallback: T): T {
    try {
        const raw = storage?.getItem(key);
        if (raw == null) return fallback;
        return (JSON.parse(raw) as T) ?? fallback;
    } catch {
        return fallback;
    }
}

export function writeStored(storage: StorageLike | null | undefined, key: string, value: unknown): boolean {
    try {
        if (!storage?.setItem) return false;
        storage.setItem(key, JSON.stringify(value));
        return true;
    } catch {
        return false;
    }
}

export const PRESET_KEY = 'jc-crt-presets-v1';

export function readPresets(storage: StorageLike | null | undefined): StoredCrtPreset[] {
    const raw = readStored<unknown>(storage, PRESET_KEY, []);
    if (!Array.isArray(raw)) return [];
    return raw
        .slice(0, 20)
        .filter((p): p is { name: string; settings?: Partial<Record<keyof CrtSettings, unknown>> | null } =>
            Boolean(
                p &&
                typeof p === 'object' &&
                typeof (p as { name?: unknown }).name === 'string' &&
                (p as { name: string }).name.trim(),
            ),
        )
        .map((p) => ({ name: p.name.trim().slice(0, 40), settings: sanitizeSettings(p.settings ?? {}) }));
}
