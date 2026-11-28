import {
    DEFAULT_START_TIME,
    LEGACY_START_TIME_KEY,
    START_TIME_KEY,
    normalizeStartTime,
    type StartTimeStorage,
} from '../start-time.ts';

export interface StorageAdapter {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export type SoundPreference = 'on' | 'off';
export type ScaleMode = 'auto' | 'native' | 'integer' | 'freeform' | 'stretch';
export type TogglePreference = 'on' | 'off';
export type TimeModePreference = 'original' | 'local';
export type ShelfVisibility = 'shown' | 'receded';
export type TvTabVisibility = 'shown' | 'hidden';
export type HolidayThemePreference = 'calendar' | 'none' | 'st-patricks-day' | 'halloween' | 'christmas' | 'new-year';

export type CrtModelPreference = 'creative' | 'vga' | 'lottes';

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

export interface VgaSettings {
    horizontal: number;
    beam: number;
    growth: number;
    gamma: number;
    phase: number;
    exposure: number;
    mask: number;
    triads: number;
    input: 'drive' | 'srgb';
    bypass: boolean;
}

export type VgaNumericKey = 'horizontal' | 'beam' | 'growth' | 'gamma' | 'phase' | 'exposure' | 'mask' | 'triads';

export interface LottesPreference {
    maskType: number;
    bloom: number;
    bypass: boolean;
}

export interface StoredCrtState {
    enabled: boolean;
    model: CrtModelPreference;
    settings: CrtSettings;
    vga?: VgaSettings;
    lottes: LottesPreference;
}

export interface StoredCrtStateInput {
    enabled?: boolean;
    model?: CrtModelPreference;
    settings?: Partial<Record<keyof CrtSettings, unknown>> | null;
    vga?: Partial<Record<keyof VgaSettings, unknown>> | null;
    lottes?: Partial<Record<keyof LottesPreference, unknown>> | null;
}

export interface PreferenceMap {
    'jc-sound': SoundPreference;
    'jc-scale-mode': ScaleMode;
    'jc-clouds': TogglePreference;
    'jc-waves': TogglePreference;
    'jc-time': TimeModePreference;
    'jc-shelf': ShelfVisibility;
    'jc-tv-tab': TvTabVisibility;
    'jc-start-time-hhmm': number;
    'jc-story-day': number;
    'jc-story-target': number;
    'jc-story-date': string | null;
    'jc-debug-story-day': number | null;
    'jc-holiday-theme': HolidayThemePreference;
    'jc-crt-v1': StoredCrtState;
    'jc-crt-presets-v1': StoredCrtPreset[];
    'jc-game-vga-v1': VgaSettings;
    'jc-lab-vga-v1': VgaSettings;
}

export type PreferenceKey = keyof PreferenceMap;

export const RETIRED_PREFERENCE_KEYS = ['jc-experience', LEGACY_START_TIME_KEY] as const;

export const PRESET_KEY = 'jc-crt-presets-v1';

export const crtLimits: Readonly<CrtNumericSettings> = {
    blur: 2,
    bleed: 4,
    bloom: 1,
    scanlines: 0.5,
    curvature: 0.3,
    vignette: 0.6,
};

export const crtPresets: Readonly<Record<'subtle' | 'balanced' | 'soft' | 'neutral', Readonly<CrtNumericSettings>>> = {
    subtle: { blur: 0.5, bleed: 0, bloom: 0, scanlines: 0.12, curvature: 0, vignette: 0 },
    balanced: { blur: 1, bleed: 0.7, bloom: 0.08, scanlines: 0.1, curvature: 0.01, vignette: 0.05 },
    soft: { blur: 0.9, bleed: 1.5, bloom: 0.18, scanlines: 0.15, curvature: 0.08, vignette: 0.12 },
    neutral: { blur: 0, bleed: 0, bloom: 0, scanlines: 0, curvature: 0, vignette: 0 },
};

const clampLimit = (value: unknown, max: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0;

export function sanitizeCrtSettings(input: Partial<Record<keyof CrtSettings, unknown>> | null = {}): CrtSettings {
    return {
        bypass: input?.bypass === true,
        blur: clampLimit(input?.blur, crtLimits.blur),
        bleed: clampLimit(input?.bleed, crtLimits.bleed),
        bloom: clampLimit(input?.bloom, crtLimits.bloom),
        scanlines: clampLimit(input?.scanlines, crtLimits.scanlines),
        curvature: clampLimit(input?.curvature, crtLimits.curvature),
        vignette: clampLimit(input?.vignette, crtLimits.vignette),
    };
}

export const vgaDefaults: Readonly<VgaSettings> = {
    horizontal: 0.35,
    beam: 0.32,
    growth: 0.06,
    gamma: 2.2,
    phase: 0.25,
    exposure: 0.9,
    mask: 0,
    triads: 640,
    input: 'drive',
    bypass: false,
};

export const vgaRanges: Readonly<Record<VgaNumericKey, readonly [number, number]>> = {
    horizontal: [0.2, 0.8],
    beam: [0.18, 0.55],
    growth: [0, 0.15],
    gamma: [1.8, 2.6],
    phase: [-0.5, 0.5],
    exposure: [0.5, 1.2],
    mask: [0, 0.35],
    triads: [320, 960],
};

const clampRange = (value: unknown, [min, max]: readonly [number, number], fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

export function sanitizeVgaSettings(input?: Partial<Record<keyof VgaSettings, unknown>> | null): VgaSettings {
    return {
        horizontal: clampRange(input?.horizontal, vgaRanges.horizontal, vgaDefaults.horizontal),
        beam: clampRange(input?.beam, vgaRanges.beam, vgaDefaults.beam),
        growth: clampRange(input?.growth, vgaRanges.growth, vgaDefaults.growth),
        gamma: clampRange(input?.gamma, vgaRanges.gamma, vgaDefaults.gamma),
        phase: clampRange(input?.phase, vgaRanges.phase, vgaDefaults.phase),
        exposure: clampRange(input?.exposure, vgaRanges.exposure, vgaDefaults.exposure),
        mask: clampRange(input?.mask, vgaRanges.mask, vgaDefaults.mask),
        triads: clampRange(input?.triads, vgaRanges.triads, vgaDefaults.triads),
        input: input?.input === 'srgb' ? 'srgb' : 'drive',
        bypass: input?.bypass === true,
    };
}

const sanitizeLottesSettings = (input?: Partial<Record<keyof LottesPreference, unknown>> | null): LottesPreference => ({
    maskType:
        typeof input?.maskType === 'number' &&
        Number.isInteger(input.maskType) &&
        input.maskType >= 0 &&
        input.maskType <= 4
            ? input.maskType
            : 3,
    bloom:
        typeof input?.bloom === 'number' && Number.isFinite(input.bloom)
            ? Math.max(0, Math.min(0.3, input.bloom))
            : 0.15,
    bypass: input?.bypass === true,
});

const sanitizeCrtPresetsList = (raw: unknown): StoredCrtPreset[] => {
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
};

const sanitizeStoredCrtState = (raw: unknown): StoredCrtState => {
    const obj = raw && typeof raw === 'object' ? (raw as StoredCrtStateInput) : {};
    const result: StoredCrtState = {
        enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
        model: obj.model === 'vga' || obj.model === 'lottes' ? obj.model : 'creative',
        settings: sanitizeCrtSettings(obj.settings ?? crtPresets.balanced),
        lottes: sanitizeLottesSettings(obj.lottes),
    };
    if (obj.vga && typeof obj.vga === 'object') {
        result.vga = sanitizeVgaSettings(obj.vga);
    }
    return result;
};

const SCALE_MODES: ReadonlySet<ScaleMode> = new Set(['auto', 'native', 'integer', 'freeform', 'stretch']);
const HOLIDAY_THEMES: ReadonlySet<HolidayThemePreference> = new Set([
    'calendar',
    'none',
    'st-patricks-day',
    'halloween',
    'christmas',
    'new-year',
]);

export const UI_SEEDED_PREFERENCES: Readonly<
    Pick<PreferenceMap, 'jc-scale-mode' | 'jc-clouds' | 'jc-waves' | 'jc-time' | 'jc-shelf' | 'jc-tv-tab'>
> = Object.freeze({
    'jc-scale-mode': 'auto',
    'jc-clouds': 'on',
    'jc-waves': 'on',
    'jc-time': 'original',
    'jc-shelf': 'shown',
    'jc-tv-tab': 'shown',
});

const parsePositiveInt = (raw: string | null | undefined, fallback = 1): number => {
    if (raw == null || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 1 ? Math.trunc(n) : fallback;
};

const parseJson = (raw: string | null | undefined): unknown => {
    if (raw == null || raw === '') return undefined;
    try {
        return JSON.parse(raw) as unknown;
    } catch {
        return undefined;
    }
};

const parsePreference = <K extends PreferenceKey>(key: K, raw: string | null): PreferenceMap[K] => {
    switch (key) {
        case 'jc-sound':
            return (raw === 'off' ? 'off' : 'on') as PreferenceMap[K];
        case 'jc-scale-mode':
            return (raw != null && SCALE_MODES.has(raw as ScaleMode) ? raw : 'auto') as PreferenceMap[K];
        case 'jc-clouds':
            return (raw === 'off' ? 'off' : 'on') as PreferenceMap[K];
        case 'jc-waves':
            return (raw === 'off' ? 'off' : 'on') as PreferenceMap[K];
        case 'jc-time':
            return (raw === 'local' ? 'local' : 'original') as PreferenceMap[K];
        case 'jc-shelf':
            return (raw === 'receded' ? 'receded' : 'shown') as PreferenceMap[K];
        case 'jc-tv-tab':
            return (raw === 'hidden' ? 'hidden' : 'shown') as PreferenceMap[K];
        case 'jc-start-time-hhmm':
            return (
                raw == null || raw === '' ? DEFAULT_START_TIME : (normalizeStartTime(raw) ?? DEFAULT_START_TIME)
            ) as PreferenceMap[K];
        case 'jc-story-day':
            return parsePositiveInt(raw, 1) as PreferenceMap[K];
        case 'jc-story-target':
            return parsePositiveInt(raw, 1) as PreferenceMap[K];
        case 'jc-story-date':
            return (raw && raw.length > 0 ? raw : null) as PreferenceMap[K];
        case 'jc-debug-story-day': {
            if (raw == null || raw === '') return null as PreferenceMap[K];
            const n = Number(raw);
            if (!Number.isFinite(n) || n < 1) return null as PreferenceMap[K];
            return Math.max(1, Math.min(11, Math.trunc(n))) as PreferenceMap[K];
        }
        case 'jc-holiday-theme':
            return (
                raw != null && HOLIDAY_THEMES.has(raw as HolidayThemePreference) ? raw : 'calendar'
            ) as PreferenceMap[K];
        case 'jc-crt-v1':
            return sanitizeStoredCrtState(parseJson(raw)) as PreferenceMap[K];
        case 'jc-crt-presets-v1':
            return sanitizeCrtPresetsList(parseJson(raw)) as PreferenceMap[K];
        case 'jc-game-vga-v1':
        case 'jc-lab-vga-v1':
            return sanitizeVgaSettings(
                (parseJson(raw) as Partial<Record<keyof VgaSettings, unknown>> | undefined) ?? undefined,
            ) as PreferenceMap[K];
    }
};

const serializePreference = <K extends PreferenceKey>(key: K, value: PreferenceMap[K]): string | null => {
    switch (key) {
        case 'jc-sound':
            return value === 'off' ? 'off' : 'on';
        case 'jc-scale-mode':
            return SCALE_MODES.has(value as ScaleMode) ? String(value) : 'auto';
        case 'jc-clouds':
            return value === 'off' ? 'off' : 'on';
        case 'jc-waves':
            return value === 'off' ? 'off' : 'on';
        case 'jc-time':
            return value === 'local' ? 'local' : 'original';
        case 'jc-shelf':
            return value === 'receded' ? 'receded' : 'shown';
        case 'jc-tv-tab':
            return value === 'hidden' ? 'hidden' : 'shown';
        case 'jc-start-time-hhmm': {
            const normalized = normalizeStartTime(value) ?? DEFAULT_START_TIME;
            return normalized === DEFAULT_START_TIME ? null : String(normalized);
        }
        case 'jc-story-day':
        case 'jc-story-target': {
            const n = Number(value);
            return String(Number.isFinite(n) && n >= 1 ? Math.trunc(n) : 1);
        }
        case 'jc-story-date':
            return value == null || value === '' ? null : String(value);
        case 'jc-debug-story-day': {
            if (value == null) return null;
            const n = Number(value);
            if (!Number.isFinite(n) || n < 1) return null;
            return String(Math.max(1, Math.min(11, Math.trunc(n))));
        }
        case 'jc-holiday-theme':
            return HOLIDAY_THEMES.has(value as HolidayThemePreference) ? String(value) : 'calendar';
        case 'jc-crt-v1':
            return JSON.stringify(sanitizeStoredCrtState(value));
        case 'jc-crt-presets-v1':
            return JSON.stringify(sanitizeCrtPresetsList(value));
        case 'jc-game-vga-v1':
        case 'jc-lab-vga-v1':
            return JSON.stringify(
                sanitizeVgaSettings(value as Partial<Record<keyof VgaSettings, unknown>> | null | undefined),
            );
    }
};

const KNOWN_KEYS: ReadonlySet<string> = new Set<PreferenceKey>([
    'jc-sound',
    'jc-scale-mode',
    'jc-clouds',
    'jc-waves',
    'jc-time',
    'jc-shelf',
    'jc-tv-tab',
    START_TIME_KEY,
    'jc-story-day',
    'jc-story-target',
    'jc-story-date',
    'jc-debug-story-day',
    'jc-holiday-theme',
    'jc-crt-v1',
    PRESET_KEY,
    'jc-game-vga-v1',
    'jc-lab-vga-v1',
]);

const isPreferenceKey = (key: string): key is PreferenceKey => KNOWN_KEYS.has(key);

export const resolveBrowserStorage = (): StorageAdapter | null => {
    try {
        const storage = (globalThis as { localStorage?: StorageAdapter }).localStorage;
        if (
            storage &&
            typeof storage.getItem === 'function' &&
            typeof storage.setItem === 'function' &&
            typeof storage.removeItem === 'function'
        ) {
            return storage;
        }
        return null;
    } catch {
        return null;
    }
};

export const createMemoryStorage = (initial: Record<string, string> = {}): StorageAdapter => {
    const map = new Map<string, string>(Object.entries(initial));
    return {
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => {
            map.set(key, String(value));
        },
        removeItem: (key) => {
            map.delete(key);
        },
    };
};

export type PreferenceListener<K extends PreferenceKey> = (value: PreferenceMap[K], previous: PreferenceMap[K]) => void;

export interface PreferencesStore {
    get<K extends PreferenceKey>(key: K): PreferenceMap[K];
    getRaw(key: string): string | null;
    set<K extends PreferenceKey>(key: K, value: PreferenceMap[K]): boolean;
    setRaw(key: string, value: string): boolean;
    remove(key: PreferenceKey): boolean;
    subscribe<K extends PreferenceKey>(key: K, listener: PreferenceListener<K>): () => void;
    seedDefaults(): void;
    migrateRetired(): void;
    asStorageAdapter(): StorageAdapter;
}

export interface PreferencesStoreOptions {
    storage?: StorageAdapter | StartTimeStorage | null;
    migrateOnInit?: boolean;
}

const valuesEqual = <K extends PreferenceKey>(key: K, a: PreferenceMap[K], b: PreferenceMap[K]): boolean =>
    Object.is(a, b) || serializePreference(key, a) === serializePreference(key, b);

export function createPreferencesStore(options: PreferencesStoreOptions = {}): PreferencesStore {
    const hasExplicitStorage = 'storage' in options && options.storage !== undefined;
    const explicitStorage = options.storage ?? null;
    const migrateOnInit = options.migrateOnInit ?? true;

    // Tracks per-key fallback values/tombstones only when backing writes/removes fail (or backing is null).
    // Cleared on any subsequent successful write/remove so external storage mutations and recovery remain live.
    const failedOverlay = new Map<string, string | null>();
    const fallbackValues = new Map<string, string>();
    const listeners = new Map<PreferenceKey, Set<PreferenceListener<never>>>();

    const getBacking = (): StartTimeStorage | null => (hasExplicitStorage ? explicitStorage : resolveBrowserStorage());

    const migrateRetired = (): void => {
        const backing = getBacking();
        for (const retiredKey of RETIRED_PREFERENCE_KEYS) {
            failedOverlay.delete(retiredKey);
            fallbackValues.delete(retiredKey);
            try {
                backing?.removeItem?.(retiredKey);
            } catch {
                // Storage may be unavailable or read-only.
            }
        }
    };

    if (migrateOnInit) {
        migrateRetired();
    }

    const readRawString = (key: string): string | null => {
        if (failedOverlay.has(key)) return failedOverlay.get(key) ?? null;
        const backing = getBacking();
        if (!backing) return fallbackValues.get(key) ?? null;
        try {
            return backing.getItem?.(key) ?? null;
        } catch {
            return fallbackValues.get(key) ?? null;
        }
    };

    const writeRawString = (key: string, serialized: string | null): boolean => {
        const backing = getBacking();
        if (serialized === null) {
            if (!backing) {
                failedOverlay.set(key, null);
                fallbackValues.delete(key);
                return false;
            }
            if (typeof backing.removeItem !== 'function') {
                if (typeof backing.setItem !== 'function') {
                    failedOverlay.set(key, null);
                    fallbackValues.delete(key);
                    return false;
                }
                try {
                    backing.setItem(key, '');
                    failedOverlay.delete(key);
                    fallbackValues.delete(key);
                    return true;
                } catch {
                    failedOverlay.set(key, null);
                    fallbackValues.delete(key);
                    return false;
                }
            }
            try {
                backing.removeItem(key);
                failedOverlay.delete(key);
                fallbackValues.delete(key);
                return true;
            } catch {
                failedOverlay.set(key, null);
                fallbackValues.delete(key);
                return false;
            }
        }
        if (!backing || typeof backing.setItem !== 'function') {
            failedOverlay.set(key, serialized);
            fallbackValues.set(key, serialized);
            return false;
        }
        try {
            backing.setItem(key, serialized);
            failedOverlay.delete(key);
            fallbackValues.set(key, serialized);
            return true;
        } catch {
            failedOverlay.set(key, serialized);
            fallbackValues.set(key, serialized);
            return false;
        }
    };

    const notify = <K extends PreferenceKey>(key: K, next: PreferenceMap[K], prev: PreferenceMap[K]): void => {
        if (valuesEqual(key, prev, next)) return;
        const set = listeners.get(key);
        if (!set || set.size === 0) return;
        for (const listener of [...set]) {
            (listener as PreferenceListener<K>)(next, prev);
        }
    };

    const get = <K extends PreferenceKey>(key: K): PreferenceMap[K] => parsePreference(key, readRawString(key));

    const getRaw = (key: string): string | null => readRawString(key);

    const set = <K extends PreferenceKey>(key: K, value: PreferenceMap[K]): boolean => {
        const prev = get(key);
        const serialized = serializePreference(key, value);
        const persisted = writeRawString(key, serialized);
        const next = parsePreference(key, serialized);
        notify(key, next, prev);
        return persisted;
    };

    const setRaw = (key: string, value: string): boolean => {
        if (isPreferenceKey(key)) {
            const prev = get(key);
            const nextRaw = String(value);
            const persisted = writeRawString(key, nextRaw);
            notify(key, parsePreference(key, nextRaw), prev);
            return persisted;
        }
        return writeRawString(key, String(value));
    };

    const remove = (key: PreferenceKey): boolean => {
        const prev = get(key);
        const persisted = writeRawString(key, null);
        const next = parsePreference(key, null);
        notify(key, next, prev);
        return persisted;
    };

    const subscribe = <K extends PreferenceKey>(key: K, listener: PreferenceListener<K>): (() => void) => {
        let setForKey = listeners.get(key);
        if (!setForKey) {
            setForKey = new Set();
            listeners.set(key, setForKey);
        }
        const entry = listener as PreferenceListener<never>;
        setForKey.add(entry);
        return () => {
            setForKey.delete(entry);
        };
    };

    const seedDefaults = (): void => {
        for (const [key, value] of Object.entries(UI_SEEDED_PREFERENCES) as Array<
            [keyof typeof UI_SEEDED_PREFERENCES, string]
        >) {
            const existing = readRawString(key);
            if (existing == null || existing === '') {
                writeRawString(key, value);
            }
        }
    };

    const asStorageAdapter = (): StorageAdapter => ({
        getItem: (key) => readRawString(key),
        setItem: (key, value) => {
            setRaw(key, value);
        },
        removeItem: (key) => {
            if (isPreferenceKey(key)) {
                remove(key);
                return;
            }
            writeRawString(key, null);
        },
    });

    return {
        get,
        getRaw,
        set,
        setRaw,
        remove,
        subscribe,
        seedDefaults,
        migrateRetired,
        asStorageAdapter,
    };
}

let sharedPreferencesStore: PreferencesStore | null = null;

export const getSharedPreferencesStore = (): PreferencesStore => {
    sharedPreferencesStore ??= createPreferencesStore();
    return sharedPreferencesStore;
};

export const resetSharedPreferencesStore = (): void => {
    sharedPreferencesStore = null;
};
