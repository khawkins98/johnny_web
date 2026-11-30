import { createMemoryStorage } from '../../../dgds/utils/memory-storage.ts';
import { johnnyCastaway } from '../manifest.ts';
import type { TvTabVisibility } from './ui-events.ts';
import {
    DEFAULT_START_TIME,
    LEGACY_START_TIME_KEY,
    START_TIME_KEY,
    normalizeStartTime,
    type StartTimeStorage,
} from '../start-time.ts';

export { createMemoryStorage };

export interface StorageAdapter {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export type SoundPreference = 'on' | 'off';
export type ScaleMode = 'auto' | 'native' | 'integer' | 'freeform' | 'stretch';
export type TogglePreference = 'on' | 'off';
export type TimeModePreference = 'original' | 'local';
type ShelfVisibility = 'shown' | 'receded';
export const HOLIDAY_THEME_VALUES = [
    'calendar',
    'none',
    'st-patricks-day',
    'halloween',
    'christmas',
    'new-year',
] as const;
export type HolidayThemePreference = (typeof HOLIDAY_THEME_VALUES)[number];

type CrtModelPreference = 'creative' | 'vga' | 'lottes';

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

interface LottesPreference {
    maskType: number;
    bloom: number;
    bypass: boolean;
}

interface StoredCrtState {
    enabled: boolean;
    model: CrtModelPreference;
    settings: CrtSettings;
    vga?: VgaSettings;
    lottes: LottesPreference;
}

interface StoredCrtStateInput {
    enabled?: boolean;
    model?: CrtModelPreference;
    settings?: Partial<Record<keyof CrtSettings, unknown>> | null;
    vga?: Partial<Record<keyof VgaSettings, unknown>> | null;
    lottes?: Partial<Record<keyof LottesPreference, unknown>> | null;
}

interface PreferenceMap {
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

type PreferenceKey = keyof PreferenceMap;

export const RETIRED_PREFERENCE_KEYS = ['jc-experience', LEGACY_START_TIME_KEY] as const;

export const PRESET_KEY = 'jc-crt-presets-v1';

const crtLimits: Readonly<CrtNumericSettings> = {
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

interface PreferenceCodec<T> {
    parse(raw: string | null): T;
    serialize(value: T): string | null;
}

const enumCodec = <T extends string>(values: readonly T[], fallback: T): PreferenceCodec<T> => {
    const allowed: ReadonlySet<string> = new Set(values);
    return {
        parse: (raw) => (raw != null && allowed.has(raw) ? (raw as T) : fallback),
        serialize: (value) => (allowed.has(value) ? value : fallback),
    };
};

const UI_SEEDED_PREFERENCES: Readonly<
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

const DEBUG_STORY_DAY_MAX = johnnyCastaway.debug.dayCount;

const clampDebugStoryDay = (value: unknown): number | null => {
    if (value == null || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 1) return null;
    return Math.max(1, Math.min(DEBUG_STORY_DAY_MAX, Math.trunc(n)));
};

const parseJson = (raw: string | null | undefined): unknown => {
    if (raw == null || raw === '') return undefined;
    try {
        return JSON.parse(raw) as unknown;
    } catch {
        return undefined;
    }
};

const positiveIntCodec: PreferenceCodec<number> = {
    parse: (raw) => parsePositiveInt(raw, 1),
    serialize: (value) => {
        const n = Number(value);
        return String(Number.isFinite(n) && n >= 1 ? Math.trunc(n) : 1);
    },
};

const jsonCodec = <T>(sanitize: (raw: unknown) => T): PreferenceCodec<T> => ({
    parse: (raw) => sanitize(parseJson(raw)),
    serialize: (value) => JSON.stringify(sanitize(value)),
});

const vgaCodec = jsonCodec((raw) =>
    sanitizeVgaSettings(
        raw && typeof raw === 'object' ? (raw as Partial<Record<keyof VgaSettings, unknown>>) : undefined,
    ),
);

const toggleCodec = enumCodec<TogglePreference>(['on', 'off'], 'on');

const PREFERENCE_CODECS: { [K in PreferenceKey]: PreferenceCodec<PreferenceMap[K]> } = {
    'jc-sound': enumCodec<SoundPreference>(['on', 'off'], 'on'),
    'jc-scale-mode': enumCodec<ScaleMode>(['auto', 'native', 'integer', 'freeform', 'stretch'], 'auto'),
    'jc-clouds': toggleCodec,
    'jc-waves': toggleCodec,
    'jc-time': enumCodec<TimeModePreference>(['original', 'local'], 'original'),
    'jc-shelf': enumCodec<ShelfVisibility>(['shown', 'receded'], 'shown'),
    'jc-tv-tab': enumCodec<TvTabVisibility>(['shown', 'hidden'], 'shown'),
    [START_TIME_KEY]: {
        parse: (raw) =>
            raw == null || raw === '' ? DEFAULT_START_TIME : (normalizeStartTime(raw) ?? DEFAULT_START_TIME),
        serialize: (value) => {
            const normalized = normalizeStartTime(value) ?? DEFAULT_START_TIME;
            return normalized === DEFAULT_START_TIME ? null : String(normalized);
        },
    },
    'jc-story-day': positiveIntCodec,
    'jc-story-target': positiveIntCodec,
    'jc-story-date': {
        parse: (raw) => (raw && raw.length > 0 ? raw : null),
        serialize: (value) => (value == null || value === '' ? null : String(value)),
    },
    'jc-debug-story-day': {
        parse: clampDebugStoryDay,
        serialize: (value) => {
            const clamped = clampDebugStoryDay(value);
            return clamped === null ? null : String(clamped);
        },
    },
    'jc-holiday-theme': enumCodec<HolidayThemePreference>(HOLIDAY_THEME_VALUES, 'calendar'),
    'jc-crt-v1': jsonCodec(sanitizeStoredCrtState),
    [PRESET_KEY]: jsonCodec(sanitizeCrtPresetsList),
    'jc-game-vga-v1': vgaCodec,
    'jc-lab-vga-v1': vgaCodec,
};

const parsePreference = <K extends PreferenceKey>(key: K, raw: string | null): PreferenceMap[K] =>
    PREFERENCE_CODECS[key].parse(raw);

const serializePreference = <K extends PreferenceKey>(key: K, value: PreferenceMap[K]): string | null =>
    PREFERENCE_CODECS[key].serialize(value);

const isPreferenceKey = (key: string): key is PreferenceKey => Object.hasOwn(PREFERENCE_CODECS, key);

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

type PreferenceListener<K extends PreferenceKey> = (value: PreferenceMap[K], previous: PreferenceMap[K]) => void;

export interface PreferencesStore {
    get<K extends PreferenceKey>(key: K): PreferenceMap[K];
    getRaw(key: string): string | null;
    set<K extends PreferenceKey>(
        key: K,
        value: PreferenceMap[K],
        options?: { readonly fallbackInMemory?: boolean },
    ): boolean;
    setRaw(key: string, value: string): boolean;
    remove(key: PreferenceKey): boolean;
    subscribe<K extends PreferenceKey>(key: K, listener: PreferenceListener<K>): () => void;
    seedDefaults(): void;
    migrateRetired(): void;
    asStorageAdapter(): StorageAdapter;
}

interface PreferencesStoreOptions {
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

    const persistToBacking = (backing: StartTimeStorage | null, key: string, serialized: string | null): boolean => {
        if (!backing) return false;
        try {
            if (serialized === null) {
                if (typeof backing.removeItem === 'function') {
                    backing.removeItem(key);
                    return true;
                }
                if (typeof backing.setItem === 'function') {
                    backing.setItem(key, '');
                    return true;
                }
                return false;
            }
            if (typeof backing.setItem !== 'function') return false;
            backing.setItem(key, serialized);
            return true;
        } catch {
            return false;
        }
    };

    const writeRawString = (key: string, serialized: string | null, fallbackInMemory = true): boolean => {
        const persisted = persistToBacking(getBacking(), key, serialized);
        if (!persisted && !fallbackInMemory) {
            return false;
        }
        if (serialized === null) fallbackValues.delete(key);
        else fallbackValues.set(key, serialized);
        if (persisted) failedOverlay.delete(key);
        else failedOverlay.set(key, serialized);
        return persisted;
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

    const set = <K extends PreferenceKey>(
        key: K,
        value: PreferenceMap[K],
        options: { readonly fallbackInMemory?: boolean } = {},
    ): boolean => {
        const fallbackInMemory = options.fallbackInMemory ?? true;
        const prev = get(key);
        const serialized = serializePreference(key, value);
        const persisted = writeRawString(key, serialized, fallbackInMemory);
        if (!persisted && !fallbackInMemory) {
            return false;
        }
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

export const resolveControlsPreferences = ({
    preferences,
    storage,
}: {
    preferences?: PreferencesStore;
    storage?: StorageAdapter | StartTimeStorage | null;
}): PreferencesStore =>
    preferences ??
    (storage !== undefined ? createPreferencesStore({ storage, migrateOnInit: false }) : getSharedPreferencesStore());
