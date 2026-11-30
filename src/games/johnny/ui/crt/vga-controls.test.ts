// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createMemoryStorage,
    createPreferencesStore,
    resetSharedPreferencesStore,
} from '../../state/preferences-store.ts';
import { setupLottesControls, setupVgaControls } from './vga-controls.ts';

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

    it('toggles bypass idempotently via setBypass, updates controls, persists, and fires onChange', () => {
        const backing = createMemoryStorage();
        const onChange = vi.fn();
        const handle = setupVgaControls(document.body, onChange, {
            storageKey: 'jc-game-vga-v1',
            storage: backing,
        });

        const bypassCheckbox = document.querySelector<HTMLInputElement>('#vga-bypass')!;
        const horizontal = document.querySelector<HTMLInputElement>('#vga-horizontal')!;
        const gamma = document.querySelector<HTMLInputElement>('#vga-gamma')!;

        expect(handle.getSettings().bypass).toBe(false);
        expect(bypassCheckbox.checked).toBe(false);
        expect(horizontal.disabled).toBe(false);

        handle.setBypass(true);
        expect(handle.getSettings().bypass).toBe(true);
        expect(bypassCheckbox.checked).toBe(true);
        expect(horizontal.disabled).toBe(true);
        expect(gamma.disabled).toBe(true);
        expect(JSON.parse(backing.getItem('jc-game-vga-v1') ?? '{}').bypass).toBe(true);
        expect(onChange).toHaveBeenCalledTimes(1);

        handle.setBypass(true);
        expect(onChange).toHaveBeenCalledTimes(1);

        handle.setBypass(false);
        expect(handle.getSettings().bypass).toBe(false);
        expect(bypassCheckbox.checked).toBe(false);
        expect(horizontal.disabled).toBe(false);
        expect(gamma.disabled).toBe(false);
        expect(JSON.parse(backing.getItem('jc-game-vga-v1') ?? '{}').bypass).toBe(false);
        expect(onChange).toHaveBeenCalledTimes(2);
    });
});

describe('setupLottesControls', () => {
    afterEach(() => {
        document.body.replaceChildren();
    });

    it('toggles bypass idempotently via setBypass, updates disabled state, and fires onChange', () => {
        const onChange = vi.fn();
        const handle = setupLottesControls(document.body, onChange);

        const bypassCheckbox = document.querySelector<HTMLInputElement>('#lottes-bypass')!;
        const mask = document.querySelector<HTMLSelectElement>('#lottes-mask')!;
        const bloom = document.querySelector<HTMLInputElement>('#lottes-bloom')!;

        expect(handle.getSettings().bypass).toBe(false);
        expect(mask.disabled).toBe(false);
        expect(bloom.disabled).toBe(false);

        handle.setBypass(true);
        expect(handle.getSettings().bypass).toBe(true);
        expect(bypassCheckbox.checked).toBe(true);
        expect(mask.disabled).toBe(true);
        expect(bloom.disabled).toBe(true);
        expect(onChange).toHaveBeenCalledTimes(1);

        handle.setBypass(true);
        expect(onChange).toHaveBeenCalledTimes(1);

        handle.setBypass(false);
        expect(handle.getSettings().bypass).toBe(false);
        expect(bypassCheckbox.checked).toBe(false);
        expect(mask.disabled).toBe(false);
        expect(bloom.disabled).toBe(false);
        expect(onChange).toHaveBeenCalledTimes(2);
    });
});
