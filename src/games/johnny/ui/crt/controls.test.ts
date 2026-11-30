// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createMemoryStorage,
    createPreferencesStore,
    resetSharedPreferencesStore,
} from '../../state/preferences-store.ts';
import { setupCrtControls } from './controls.ts';
import { presets, PRESET_KEY } from './presets.ts';

describe('named CRT presets', () => {
    beforeEach(() => {
        document.body.replaceChildren();
        localStorage.clear();
        resetSharedPreferencesStore();
    });

    afterEach(() => {
        localStorage.clear();
        resetSharedPreferencesStore();
    });
    const button = (text: string): HTMLButtonElement | undefined =>
        [...document.querySelectorAll('button')].find((b) => b.textContent === text);

    it('saves, updates, reloads and deletes a named preset without inserting name markup', () => {
        let controls = setupCrtControls(document.body, vi.fn(), { initial: presets.balanced });
        const name = document.querySelector<HTMLInputElement>('input[type=text]')!;
        name.value = '<b>My CRT</b>';
        button('Save preset')?.click();
        expect(document.querySelector('select')?.selectedOptions[0]?.textContent).toBe(name.value);
        expect(document.querySelector('b')).toBeNull();
        document.querySelector<HTMLButtonElement>('#crt-preset-soft')?.click();
        button('Save preset')?.click();
        expect(JSON.parse(localStorage.getItem(PRESET_KEY) ?? 'null')).toHaveLength(1);
        document.body.replaceChildren();
        controls = setupCrtControls(document.body, vi.fn());
        const select = document.querySelector<HTMLSelectElement>('select')!;
        select.value = '0';
        select.dispatchEvent(new Event('change'));
        expect(controls.getSettings()).toEqual({ ...presets.soft, bypass: false });
        button('Delete preset')?.click();
        expect(JSON.parse(localStorage.getItem(PRESET_KEY) ?? 'null')).toEqual([]);
        expect(button('Delete preset')?.disabled).toBe(true);
    });

    it('keeps current edits usable and leaves preset lists identical before and after reopen when saving or deleting fails', () => {
        let shouldFailWrite = true;
        const backing = createMemoryStorage();
        const store = createPreferencesStore({
            storage: {
                getItem: (key) => backing.getItem(key),
                setItem: (key, value) => {
                    if (shouldFailWrite) throw Error('quota');
                    backing.setItem(key, value);
                },
                removeItem: (key) => backing.removeItem(key),
            },
        });
        const controls = setupCrtControls(document.body, vi.fn(), {
            initial: presets.balanced,
            preferences: store,
        });
        document.querySelector<HTMLInputElement>('input[type=text]')!.value = 'Evening';
        button('Save preset')?.click();
        expect(document.querySelector('[role=status]')?.textContent).toMatch(/not saved/);
        expect(controls.getSettings()).toEqual({ ...presets.balanced, bypass: false });
        expect([...document.querySelectorAll('select option')].map((o) => o.textContent)).toEqual([
            'Choose saved preset…',
        ]);
        expect(store.get(PRESET_KEY)).toEqual([]);

        // Reopen with the same store -> still empty, no unpersisted "Evening" leak.
        document.body.replaceChildren();
        setupCrtControls(document.body, vi.fn(), { initial: presets.balanced, preferences: store });
        expect([...document.querySelectorAll('select option')].map((o) => o.textContent)).toEqual([
            'Choose saved preset…',
        ]);

        // Now save one preset successfully, then fail deletion: both UI and store retain 'SavedOne' across reopen.
        shouldFailWrite = false;
        document.querySelector<HTMLInputElement>('input[type=text]')!.value = 'SavedOne';
        button('Save preset')?.click();
        expect([...document.querySelectorAll('select option')].map((o) => o.textContent)).toEqual([
            'Choose saved preset…',
            'SavedOne',
        ]);

        shouldFailWrite = true;
        const select = document.querySelector<HTMLSelectElement>('select')!;
        select.value = '0';
        select.dispatchEvent(new Event('change'));
        button('Delete preset')?.click();
        expect(document.querySelector('[role=status]')?.textContent).toMatch(/not deleted/);
        expect([...document.querySelectorAll('select option')].map((o) => o.textContent)).toEqual([
            'Choose saved preset…',
            'SavedOne',
        ]);
        expect(store.get(PRESET_KEY).map((p) => p.name)).toEqual(['SavedOne']);

        document.body.replaceChildren();
        setupCrtControls(document.body, vi.fn(), { preferences: store });
        expect([...document.querySelectorAll('select option')].map((o) => o.textContent)).toEqual([
            'Choose saved preset…',
            'SavedOne',
        ]);
    });
});
