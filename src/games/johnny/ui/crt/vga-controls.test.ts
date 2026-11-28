// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createMemoryStorage,
    createPreferencesStore,
    resetSharedPreferencesStore,
} from '../../state/preferences-store.ts';
import { setupVgaControls } from './vga-controls.ts';

describe('setupVgaControls', () => {
    afterEach(() => {
        document.body.replaceChildren();
        localStorage.clear();
        resetSharedPreferencesStore();
    });

    const clickButton = (label: string): void => {
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent === label);
        expect(btn).toBeDefined();
        btn!.click();
    };

    it('reports session-only status when custom storageKey fails with QuotaExceededError and recovers when storage succeeds', () => {
        let shouldThrow = true;
        const backing = createMemoryStorage();
        const storage = {
            getItem: (key: string) => backing.getItem(key),
            setItem: (key: string, value: string) => {
                if (shouldThrow) throw new Error('QuotaExceededError');
                backing.setItem(key, value);
            },
            removeItem: (key: string) => backing.removeItem(key),
        };

        const onChange = vi.fn();
        const handle = setupVgaControls(document.body, onChange, {
            storageKey: 'jc-custom-vga-v1',
            storage,
        });

        clickButton('Sharper beam');
        const status = document.querySelector('[role="status"]');
        expect(status?.textContent).toBe('Tuning is session-only; browser storage is unavailable.');
        expect(backing.getItem('jc-custom-vga-v1')).toBeNull();
        expect(handle.getSettings().horizontal).toBe(0.25);
        expect(onChange).toHaveBeenCalledTimes(1);

        shouldThrow = false;
        clickButton('Softer focus');
        expect(status?.textContent).toBe('Tuning kept in this browser.');
        expect(JSON.parse(backing.getItem('jc-custom-vga-v1') ?? '{}').horizontal).toBe(0.55);
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    it('reports session-only status for custom storageKey when storage is null and recovers via PreferencesStore', () => {
        let shouldThrow = true;
        const backing = createMemoryStorage();
        const prefs = createPreferencesStore({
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

        setupVgaControls(document.body, vi.fn(), {
            storageKey: 'jc-custom-vga-v1',
            preferences: prefs,
        });
        clickButton('Sharper beam');
        expect(document.querySelector('[role="status"]')?.textContent).toBe(
            'Tuning is session-only; browser storage is unavailable.',
        );
        expect(JSON.parse(prefs.getRaw('jc-custom-vga-v1') ?? '{}').horizontal).toBe(0.25);

        shouldThrow = false;
        clickButton('VGA neutral');
        expect(document.querySelector('[role="status"]')?.textContent).toBe('Tuning kept in this browser.');
        expect(JSON.parse(backing.getItem('jc-custom-vga-v1') ?? '{}').horizontal).toBe(0.35);

        document.body.replaceChildren();
        setupVgaControls(document.body, vi.fn(), {
            storageKey: 'jc-custom-vga-v1',
            storage: null,
        });
        clickButton('Sharper beam');
        expect(document.querySelector('[role="status"]')?.textContent).toBe(
            'Tuning is session-only; browser storage is unavailable.',
        );
    });
});
