// Values are source-pixel radii or unitless gains. No game state belongs here.
import {
    PRESET_KEY,
    crtLimits,
    crtPresets,
    sanitizeCrtSettings,
    type CrtNumericKey,
    type CrtNumericSettings,
    type CrtSettings,
    type StoredCrtPreset,
} from '../../state/preferences-store.ts';

export {
    PRESET_KEY,
    crtLimits as limits,
    crtPresets as presets,
    sanitizeCrtSettings as sanitizeSettings,
    type CrtNumericKey,
    type CrtNumericSettings,
    type CrtSettings,
    type StoredCrtPreset,
};

export interface StorageLike {
    getItem: (key: string) => string | null;
    setItem?: (key: string, value: string) => void;
    removeItem?: (key: string) => void;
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
        .map((p) => ({ name: p.name.trim().slice(0, 40), settings: sanitizeCrtSettings(p.settings ?? {}) }));
}
