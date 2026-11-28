import { describe, expect, it } from 'vitest';
import { PRESET_KEY, presets, sanitizeSettings, readStored } from './presets.ts';
import { createPreferencesStore } from '../../state/preferences-store.ts';

describe('CRT preference boundaries', () => {
    it('bounds untrusted storage values and rejects coerced or nonfinite inputs', () => {
        expect(sanitizeSettings({ blur: 100, bleed: -1, bloom: '1', curvature: Infinity, bypass: 'true' })).toEqual({
            blur: 2,
            bleed: 0,
            bloom: 0,
            scanlines: 0,
            curvature: 0,
            vignette: 0,
            bypass: false,
        });
        expect(sanitizeSettings(null)).toEqual(sanitizeSettings());
    });

    it('retains the screenshot values exactly', () => {
        expect(presets.balanced).toEqual({
            blur: 1,
            bleed: 0.7,
            bloom: 0.08,
            scanlines: 0.1,
            curvature: 0.01,
            vignette: 0.05,
        });
    });

    it('recovers from corrupt, unavailable, or incompatible storage', () => {
        expect(readStored({ getItem: () => '{' }, 'key', 'fallback')).toBe('fallback');
        expect(createPreferencesStore({ storage: { getItem: () => '{"wrong":true}' } }).get(PRESET_KEY)).toEqual([]);
        expect(createPreferencesStore({ storage: null }).get(PRESET_KEY)).toEqual([]);
        expect(
            createPreferencesStore({
                storage: {
                    getItem: () => null,
                    setItem() {
                        throw Error('Quota exceeded');
                    },
                },
            }).set(PRESET_KEY, [{ name: 'test', settings: sanitizeSettings() }]),
        ).toBe(false);
    });

    it('bounds preset counts and names and sanitizes each preset', () => {
        const raw = Array.from({ length: 25 }, () => ({ name: ' x'.repeat(30), settings: { blur: 999 } }));
        const entries = createPreferencesStore({ storage: { getItem: () => JSON.stringify(raw) } }).get(PRESET_KEY);
        expect(entries).toHaveLength(20);
        expect(entries[0]?.name.length).toBe(40);
        expect(entries[0]?.settings.blur).toBe(2);
    });
});
