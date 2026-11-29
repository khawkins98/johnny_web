import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BottleStorageAdapter } from '../../../../bottle/game-package.ts';
import {
    RETIRED_PREFERENCE_KEYS,
    createMemoryStorage,
    createPreferencesStore,
    getSharedPreferencesStore,
    resetSharedPreferencesStore,
    resolveBrowserStorage,
    vgaDefaults,
} from '../preferences-store.ts';

describe('PreferencesStore', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        resetSharedPreferencesStore();
    });

    it('provides defaults and sanitizes/persists all 17 active keys', () => {
        const storage = createMemoryStorage();
        const store = createPreferencesStore({ storage });

        expect(store.get('jc-sound')).toBe('on');
        expect(store.get('jc-scale-mode')).toBe('auto');
        expect(store.get('jc-clouds')).toBe('on');
        expect(store.get('jc-waves')).toBe('on');
        expect(store.get('jc-time')).toBe('original');
        expect(store.get('jc-shelf')).toBe('shown');
        expect(store.get('jc-tv-tab')).toBe('shown');
        expect(store.get('jc-start-time-hhmm')).toBe(900);
        expect(store.get('jc-story-day')).toBe(1);
        expect(store.get('jc-story-target')).toBe(1);
        expect(store.get('jc-story-date')).toBeNull();
        expect(store.get('jc-debug-story-day')).toBeNull();
        expect(store.get('jc-holiday-theme')).toBe('calendar');
        expect(store.get('jc-crt-presets-v1')).toEqual([]);
        expect(store.get('jc-game-vga-v1')).toEqual(vgaDefaults);
        expect(store.get('jc-lab-vga-v1')).toEqual(vgaDefaults);

        // jc-crt-v1 must NOT synthesize optional vga when unset or absent in JSON.
        expect('vga' in store.get('jc-crt-v1')).toBe(false);
        expect(store.get('jc-crt-v1')).toMatchObject({
            enabled: true,
            model: 'creative',
            lottes: { maskType: 3, bloom: 0.15, bypass: false },
        });

        expect(store.set('jc-sound', 'off')).toBe(true);
        expect(store.get('jc-sound')).toBe('off');
        expect(store.set('jc-scale-mode', 'integer')).toBe(true);
        expect(store.get('jc-scale-mode')).toBe('integer');
        expect(store.set('jc-clouds', 'off')).toBe(true);
        expect(store.set('jc-waves', 'off')).toBe(true);
        expect(store.set('jc-time', 'local')).toBe(true);
        expect(store.set('jc-shelf', 'receded')).toBe(true);
        expect(store.set('jc-tv-tab', 'hidden')).toBe(true);
        expect(store.set('jc-holiday-theme', 'halloween')).toBe(true);
        expect(store.get('jc-holiday-theme')).toBe('halloween');

        // Start time: writing 900 removes the key; 0 writes '0'.
        expect(store.set('jc-start-time-hhmm', 0)).toBe(true);
        expect(store.getRaw('jc-start-time-hhmm')).toBe('0');
        expect(store.set('jc-start-time-hhmm', 900)).toBe(true);
        expect(store.getRaw('jc-start-time-hhmm')).toBeNull();
        expect(store.get('jc-start-time-hhmm')).toBe(900);

        // Story keys: jc-story-target is uncapped at 11 (12 allowed), jc-story-day preserves raw >= 1, jc-story-date removes on null.
        expect(store.set('jc-story-day', 12)).toBe(true);
        expect(store.get('jc-story-day')).toBe(12);
        expect(store.set('jc-story-target', 12)).toBe(true);
        expect(store.get('jc-story-target')).toBe(12);
        expect(store.set('jc-story-date', '2026-0-15')).toBe(true);
        expect(store.get('jc-story-date')).toBe('2026-0-15');
        expect(store.set('jc-story-date', null)).toBe(true);
        expect(store.getRaw('jc-story-date')).toBeNull();

        // Debug story day clamped 1..11 and removable via null.
        expect(store.set('jc-debug-story-day', 99)).toBe(true);
        expect(store.get('jc-debug-story-day')).toBe(11);
        expect(store.set('jc-debug-story-day', null)).toBe(true);
        expect(store.get('jc-debug-story-day')).toBeNull();

        // VGA keys clamped.
        expect(store.set('jc-game-vga-v1', { ...vgaDefaults, beam: 99 })).toBe(true);
        expect(store.get('jc-game-vga-v1').beam).toBe(0.55);
        expect(store.set('jc-lab-vga-v1', { ...vgaDefaults, gamma: 0 })).toBe(true);
        expect(store.get('jc-lab-vga-v1').gamma).toBe(1.8);

        // Presets list bounded to 20 items & 40-char trimmed names.
        const many = Array.from({ length: 25 }, () => ({
            name: `  ${'x'.repeat(50)}  `,
            settings: { blur: 99, bleed: -1, bloom: 0, scanlines: 0, curvature: 0, vignette: 0, bypass: false },
        }));
        expect(store.set('jc-crt-presets-v1', many)).toBe(true);
        const savedPresets = store.get('jc-crt-presets-v1');
        expect(savedPresets).toHaveLength(20);
        expect(savedPresets[0]?.name.length).toBe(40);
        expect(savedPresets[0]?.settings.blur).toBe(2);
    });

    it('preserves optional vga absence in jc-crt-v1 and keeps partial JSON intact', () => {
        const storage = createMemoryStorage({ 'jc-crt-v1': JSON.stringify({ enabled: false }) });
        const store = createPreferencesStore({ storage });
        const crt = store.get('jc-crt-v1');
        expect(crt.enabled).toBe(false);
        expect(crt.model).toBe('creative');
        expect(crt.settings.blur).toBe(1);
        expect('vga' in crt).toBe(false);

        store.set('jc-crt-v1', { ...crt, vga: { ...vgaDefaults, beam: 0.45 } });
        expect(store.get('jc-crt-v1').vga?.beam).toBe(0.45);
    });

    it('cleans retired keys once on init unless migrateOnInit is false', () => {
        const storageA = createMemoryStorage({
            'jc-experience': 'classic',
            'jc-start-time': '1022',
            'jc-sound': 'off',
        });
        createPreferencesStore({ storage: storageA });
        for (const retired of RETIRED_PREFERENCE_KEYS) {
            expect(storageA.getItem(retired)).toBeNull();
        }
        expect(storageA.getItem('jc-sound')).toBe('off');

        const storageB = createMemoryStorage({ 'jc-experience': 'classic', 'jc-start-time': '1022' });
        createPreferencesStore({ storage: storageB, migrateOnInit: false });
        expect(storageB.getItem('jc-experience')).toBe('classic');
        expect(storageB.getItem('jc-start-time')).toBe('1022');
    });

    it('does not seed UI defaults in constructor, and seedDefaults only fills absent keys', () => {
        const storage = createMemoryStorage({ 'jc-shelf': 'receded' });
        const store = createPreferencesStore({ storage });
        expect(storage.getItem('jc-scale-mode')).toBeNull();
        expect(storage.getItem('jc-tv-tab')).toBeNull();

        store.seedDefaults();
        expect(storage.getItem('jc-shelf')).toBe('receded');
        expect(storage.getItem('jc-scale-mode')).toBe('auto');
        expect(storage.getItem('jc-clouds')).toBe('on');
        expect(storage.getItem('jc-waves')).toBe('on');
        expect(storage.getItem('jc-time')).toBe('original');
        expect(storage.getItem('jc-tv-tab')).toBe('shown');
        // Unseeded non-UI keys remain null.
        expect(storage.getItem('jc-sound')).toBeNull();
    });

    it('supports dynamic read-through for external storage mutations and raw asStorageAdapter', () => {
        const storage = createMemoryStorage();
        const store = createPreferencesStore({ storage });
        const adapter = store.asStorageAdapter();

        expect(adapter.getItem('jc-clouds')).toBeNull();
        storage.setItem('jc-clouds', 'off');
        expect(store.get('jc-clouds')).toBe('off');
        expect(adapter.getItem('jc-clouds')).toBe('off');

        adapter.setItem('jc-sound', 'off');
        expect(store.get('jc-sound')).toBe('off');
        adapter.removeItem('jc-sound');
        expect(store.get('jc-sound')).toBe('on');
    });

    it('notifies subscribers only on value changes and supports unsubscribe', () => {
        const storage = createMemoryStorage();
        const store = createPreferencesStore({ storage });
        const calls: Array<[string, string]> = [];
        const unsub = store.subscribe('jc-tv-tab', (next, prev) => {
            calls.push([next, prev]);
        });

        store.set('jc-tv-tab', 'shown'); // Same as default: no emit.
        store.set('jc-tv-tab', 'hidden');
        store.set('jc-tv-tab', 'hidden'); // Idempotent: no emit.
        store.remove('jc-tv-tab');
        unsub();
        store.set('jc-tv-tab', 'hidden');

        expect(calls).toEqual([
            ['hidden', 'shown'],
            ['shown', 'hidden'],
        ]);
    });

    it('handles throwing StorageAdapter on init, mid-session write/remove failure, and recovery', () => {
        let shouldThrow = false;
        const backing = createMemoryStorage({ 'jc-experience': 'classic' });
        const flaky = {
            getItem: (key: string) => backing.getItem(key),
            setItem: (key: string, value: string) => {
                if (shouldThrow) throw new Error('quota exceeded');
                backing.setItem(key, value);
            },
            removeItem: (key: string) => {
                if (shouldThrow) throw new Error('read-only');
                backing.removeItem(key);
            },
        };

        const store = createPreferencesStore({ storage: flaky });
        expect(backing.getItem('jc-experience')).toBeNull();

        shouldThrow = true;
        expect(store.set('jc-crt-v1', { ...store.get('jc-crt-v1'), enabled: false })).toBe(false);
        expect(store.get('jc-crt-v1').enabled).toBe(false);
        expect(backing.getItem('jc-crt-v1')).toBeNull();

        expect(store.set('jc-sound', 'off')).toBe(false);
        expect(store.get('jc-sound')).toBe('off');
        expect(store.remove('jc-sound')).toBe(false);
        expect(store.get('jc-sound')).toBe('on');

        // Recovery: subsequent non-throwing write clears per-key fallback and persists to backing.
        shouldThrow = false;
        expect(store.set('jc-crt-v1', { ...store.get('jc-crt-v1'), enabled: true })).toBe(true);
        expect(JSON.parse(backing.getItem('jc-crt-v1') ?? '{}').enabled).toBe(true);
    });

    it('degrades gracefully when localStorage getter throws at boot or storage is null', () => {
        vi.stubGlobal('localStorage', {
            get getItem() {
                throw new Error('SecurityError');
            },
        });
        expect(resolveBrowserStorage()).toBeNull();
        const shared = getSharedPreferencesStore();
        expect(shared.get('jc-sound')).toBe('on');
        expect(shared.set('jc-sound', 'off')).toBe(false);
        expect(shared.get('jc-sound')).toBe('off');

        const nullStore = createPreferencesStore({ storage: null });
        expect(nullStore.set('jc-scale-mode', 'stretch')).toBe(false);
        expect(nullStore.get('jc-scale-mode')).toBe('stretch');
        expect(nullStore.remove('jc-scale-mode')).toBe(false);
        expect(nullStore.get('jc-scale-mode')).toBe('auto');
    });

    it('resolves dynamic global localStorage mutations post-init via getSharedPreferencesStore', () => {
        const mem = createMemoryStorage();
        let throwWrite = false;
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => mem.getItem(key),
            setItem: (key: string, value: string) => {
                if (throwWrite) throw new Error('quota');
                mem.setItem(key, value);
            },
            removeItem: (key: string) => mem.removeItem(key),
        });

        const shared = getSharedPreferencesStore();
        expect(shared.set('jc-sound', 'off')).toBe(true);
        expect(mem.getItem('jc-sound')).toBe('off');

        throwWrite = true;
        expect(shared.set('jc-sound', 'on')).toBe(false);
        expect(shared.get('jc-sound')).toBe('on');
        expect(mem.getItem('jc-sound')).toBe('off');

        throwWrite = false;
        expect(shared.set('jc-sound', 'on')).toBe(true);
        expect(mem.getItem('jc-sound')).toBe('on');
    });

    it('supports setRaw/getRaw for custom keys with failure fallback and recovery while keeping asStorageAdapter non-throwing', () => {
        let shouldThrow = false;
        const backing = createMemoryStorage();
        const store = createPreferencesStore({
            storage: {
                getItem: (key) => backing.getItem(key),
                setItem: (key, value) => {
                    if (shouldThrow) throw new Error('QuotaExceededError');
                    backing.setItem(key, value);
                },
                removeItem: (key) => backing.removeItem(key),
            },
            migrateOnInit: false,
        });
        const adapter = store.asStorageAdapter();

        expect(store.setRaw('jc-custom-vga-v1', '{"horizontal":0.25}')).toBe(true);
        expect(store.getRaw('jc-custom-vga-v1')).toBe('{"horizontal":0.25}');
        expect(backing.getItem('jc-custom-vga-v1')).toBe('{"horizontal":0.25}');

        shouldThrow = true;
        expect(store.setRaw('jc-custom-vga-v1', '{"horizontal":0.55}')).toBe(false);
        expect(store.getRaw('jc-custom-vga-v1')).toBe('{"horizontal":0.55}');
        expect(backing.getItem('jc-custom-vga-v1')).toBe('{"horizontal":0.25}');
        expect(() => adapter.setItem('jc-custom-vga-v1', '{"horizontal":0.4}')).not.toThrow();

        shouldThrow = false;
        expect(store.setRaw('jc-custom-vga-v1', '{"horizontal":0.35}')).toBe(true);
        expect(backing.getItem('jc-custom-vga-v1')).toBe('{"horizontal":0.35}');
    });

    it('clears nullable/reset keys cleanly when BottleStorageAdapter omits optional removeItem', () => {
        const backingMap = new Map<string, string>();
        const adapterWithoutRemove: BottleStorageAdapter = {
            getItem: (key) => backingMap.get(key) ?? null,
            setItem: (key, value) => {
                backingMap.set(key, value);
            },
        };
        const store = createPreferencesStore({ storage: adapterWithoutRemove });

        expect(store.set('jc-start-time-hhmm', 1200)).toBe(true);
        expect(backingMap.get('jc-start-time-hhmm')).toBe('1200');
        expect(store.get('jc-start-time-hhmm')).toBe(1200);

        // Resetting back to default 900 (serialized === null) must succeed and overwrite stale '1200'
        expect(store.set('jc-start-time-hhmm', 900)).toBe(true);
        expect(backingMap.get('jc-start-time-hhmm')).toBe('');
        expect(store.get('jc-start-time-hhmm')).toBe(900);
        expect(createPreferencesStore({ storage: adapterWithoutRemove }).get('jc-start-time-hhmm')).toBe(900);

        // remove() also clears via empty-string sentinel without failing
        expect(store.set('jc-sound', 'off')).toBe(true);
        expect(store.remove('jc-sound')).toBe(true);
        expect(store.get('jc-sound')).toBe('on');
    });

    it('leaves store value and listeners untouched when fallbackInMemory is false and backing write fails or is absent', () => {
        let shouldThrow = true;
        const backing = createMemoryStorage();
        const store = createPreferencesStore({
            storage: {
                getItem: (key) => backing.getItem(key),
                setItem: (key, value) => {
                    if (shouldThrow) throw new Error('quota exceeded');
                    backing.setItem(key, value);
                },
                removeItem: (key) => backing.removeItem(key),
            },
        });
        const listener = vi.fn();
        store.subscribe('jc-crt-presets-v1', listener);

        expect(
            store.set(
                'jc-crt-presets-v1',
                [
                    {
                        name: 'Evening',
                        settings: {
                            blur: 0,
                            bleed: 0,
                            bloom: 0,
                            scanlines: 0,
                            curvature: 0,
                            vignette: 0,
                            bypass: false,
                        },
                    },
                ],
                { fallbackInMemory: false },
            ),
        ).toBe(false);
        expect(store.get('jc-crt-presets-v1')).toEqual([]);
        expect(listener).not.toHaveBeenCalled();

        shouldThrow = false;
        expect(
            store.set(
                'jc-crt-presets-v1',
                [
                    {
                        name: 'Evening',
                        settings: {
                            blur: 0,
                            bleed: 0,
                            bloom: 0,
                            scanlines: 0,
                            curvature: 0,
                            vignette: 0,
                            bypass: false,
                        },
                    },
                ],
                { fallbackInMemory: false },
            ),
        ).toBe(true);
        expect(store.get('jc-crt-presets-v1').map((p) => p.name)).toEqual(['Evening']);
        expect(listener).toHaveBeenCalledOnce();

        const nullStore = createPreferencesStore({ storage: null });
        expect(nullStore.set('jc-crt-presets-v1', [], { fallbackInMemory: false })).toBe(false);
        expect(nullStore.get('jc-crt-presets-v1')).toEqual([]);
    });
});
