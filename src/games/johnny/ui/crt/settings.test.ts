// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { resetSharedPreferencesStore } from '../../state/preferences-store.ts';
import { setupCrtSettings } from './settings.ts';

const renderer = vi.hoisted(() => ({ notify: null as ((text: string) => void) | null }));
vi.mock('./presentation.ts', () => ({
    createCrtPresentation: ({ onStatus }: { onStatus: (text: string) => void }) => {
        renderer.notify = onStatus;
        return { update: vi.fn(), setResample: vi.fn(), dispose: vi.fn() };
    },
}));
afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    resetSharedPreferencesStore();
    document.body.replaceChildren();
});

it('keeps a failed-save warning through asynchronous renderer status, then clears it after a successful save', () => {
    document.body.innerHTML = '<div id="root"></div><section id="settings"></section>';
    localStorage.clear();
    resetSharedPreferencesStore();
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw Error('quota');
    });
    setupCrtSettings(document.getElementById('settings')!);
    renderer.notify?.('CRT off.');
    const enabled = document.getElementById('jc-crt-enabled') as HTMLInputElement;
    enabled.checked = true;
    enabled.dispatchEvent(new Event('change'));
    renderer.notify?.('CRT enabled.');
    const warning = document.querySelector<HTMLElement>('[data-crt-save-status]')!;
    expect(warning.hidden).toBe(false);
    expect(warning.textContent).toContain('could not be saved');
    expect(document.querySelector('.johnny-picture')?.textContent).toContain('CRT enabled.');
    write.mockRestore();
    enabled.checked = false;
    enabled.dispatchEvent(new Event('change'));
    expect(warning.hidden).toBe(true);
    expect(warning.textContent).toBe('');
    expect(JSON.parse(localStorage.getItem('jc-crt-v1') ?? '{}').enabled).toBe(false);
});

it('offers presets before advanced controls and keeps the dial and custom tuning synchronized', () => {
    document.body.innerHTML = '<div id="root"></div><section id="settings"></section>';
    const controls = setupCrtSettings(document.querySelector<HTMLElement>('#settings')!);
    const look = document.querySelector<HTMLSelectElement>('#jc-crt-look')!;
    expect(look.closest('details')).toBeNull();
    expect(document.querySelector<HTMLDetailsElement>('.johnny-crt')?.open).toBe(false);
    expect(look.value).toBe('balanced');
    look.value = 'balanced';
    look.dispatchEvent(new Event('change'));
    expect(JSON.parse(localStorage.getItem('jc-crt-v1') ?? '{}')).toMatchObject({
        enabled: true,
        model: 'creative',
        settings: { blur: 1 },
    });
    expect(look.value).toBe('balanced');
    expect(controls.cyclePreset?.()).toBe('Soft CRT');
    expect(look.value).toBe('soft');
    const blur = document.querySelector<HTMLInputElement>('#crt-blur')!;
    blur.value = '1.35';
    blur.dispatchEvent(new Event('input'));
    expect(look.value).toBe('custom');
    look.value = 'original';
    look.dispatchEvent(new Event('change'));
    expect(document.querySelector<HTMLInputElement>('#jc-crt-enabled')?.checked).toBe(false);
    controls.dispose();
});

it('keeps the dial moving past a saved preset that matches a built-in look', () => {
    document.body.innerHTML = '<div id="root"></div><section id="settings"></section>';
    const controls = setupCrtSettings(document.querySelector<HTMLElement>('#settings')!);
    document.querySelector('#jc-crt-look')!.dispatchEvent(new Event('change'));
    const settings = JSON.parse(localStorage.getItem('jc-crt-v1') ?? '{}').settings;
    localStorage.setItem(
        'jc-crt-presets-v1',
        JSON.stringify([
            { name: 'My look', settings },
            { name: 'Blurry', settings: { ...settings, blur: 1.35 } },
        ]),
    );
    resetSharedPreferencesStore();
    controls.dispose();
    document.body.innerHTML = '<div id="root"></div><section id="settings"></section>';
    const reopened = setupCrtSettings(document.querySelector<HTMLElement>('#settings')!);
    const look = document.querySelector<HTMLSelectElement>('#jc-crt-look')!;
    look.value = 'lottes';
    look.dispatchEvent(new Event('change'));
    expect(reopened.cyclePreset?.()).toBe('My look');
    expect(look.value).toBe('saved-0');
    expect(reopened.cyclePreset?.()).toBe('Blurry');
    expect(reopened.cyclePreset?.()).toBe('Original picture');
    reopened.dispose();
});

it('clears VGA and Lottes bypass via control handles without synthetic change events', () => {
    document.body.innerHTML = '<div id="root"></div><section id="settings"></section>';
    localStorage.setItem(
        'jc-crt-v1',
        JSON.stringify({
            enabled: false,
            model: 'vga',
            vga: { bypass: true },
            lottes: { bypass: true },
        }),
    );

    const vgaBypass = () => document.querySelector<HTMLInputElement>('#vga-bypass')!;
    const lottesBypass = () => document.querySelector<HTMLInputElement>('#lottes-bypass')!;
    const controls = setupCrtSettings(document.querySelector<HTMLElement>('#settings')!);
    const vgaChangeSpy = vi.fn();
    const lottesChangeSpy = vi.fn();
    vgaBypass().addEventListener('change', vgaChangeSpy);
    lottesBypass().addEventListener('change', lottesChangeSpy);

    expect(vgaBypass().checked).toBe(true);
    expect(lottesBypass().checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#vga-horizontal')!.disabled).toBe(true);
    expect(document.querySelector<HTMLSelectElement>('#lottes-mask')!.disabled).toBe(true);

    const look = document.querySelector<HTMLSelectElement>('#jc-crt-look')!;
    look.value = 'vga';
    look.dispatchEvent(new Event('change'));
    expect(vgaChangeSpy).not.toHaveBeenCalled();
    expect(vgaBypass().checked).toBe(false);
    expect(document.querySelector<HTMLInputElement>('#vga-horizontal')!.disabled).toBe(false);
    expect(JSON.parse(localStorage.getItem('jc-crt-v1') ?? '{}')).toMatchObject({
        enabled: true,
        model: 'vga',
        vga: { bypass: false },
    });

    look.value = 'lottes';
    look.dispatchEvent(new Event('change'));
    expect(lottesChangeSpy).not.toHaveBeenCalled();
    expect(lottesBypass().checked).toBe(false);
    expect(document.querySelector<HTMLSelectElement>('#lottes-mask')!.disabled).toBe(false);
    expect(JSON.parse(localStorage.getItem('jc-crt-v1') ?? '{}')).toMatchObject({
        enabled: true,
        model: 'lottes',
        lottes: { bypass: false },
    });

    controls.dispose();
});

it('syncs #jc-crt-look immediately when custom presets are saved or deleted', () => {
    document.body.innerHTML = '<div id="root"></div><section id="settings"></section>';
    localStorage.clear();
    const controls = setupCrtSettings(document.querySelector<HTMLElement>('#settings')!);
    const look = document.querySelector<HTMLSelectElement>('#jc-crt-look')!;
    const blur = document.querySelector<HTMLInputElement>('#crt-blur')!;
    blur.value = '1.45';
    blur.dispatchEvent(new Event('input'));
    expect(look.value).toBe('custom');

    const presetName = document.querySelector<HTMLInputElement>('.crt-saved input')!;
    const presetButtons = [...document.querySelectorAll<HTMLButtonElement>('.crt-saved button')];
    const saveBtn = presetButtons.find((b) => b.textContent === 'Save preset')!;
    const deleteBtn = presetButtons.find((b) => b.textContent === 'Delete preset')!;

    presetName.value = 'Beach Glow';
    saveBtn.click();
    expect([...look.options].some((o) => o.textContent === 'Beach Glow')).toBe(true);
    expect(look.value).toBe('saved-0');

    deleteBtn.click();
    expect([...look.options].some((o) => o.textContent === 'Beach Glow')).toBe(false);
    expect(look.value).toBe('custom');
    controls.dispose();
});
