// Values are source-pixel radii or unitless gains. No game state belongs here.
import {
    PRESET_KEY,
    crtPresets,
    sanitizeCrtSettings,
    type CrtNumericKey,
    type CrtNumericSettings,
    type CrtSettings,
    type StoredCrtPreset,
} from '../../state/preferences-store.ts';

export {
    PRESET_KEY,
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
