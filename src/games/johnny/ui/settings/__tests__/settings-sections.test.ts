// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diagnostics } from '../../../../../dgds/hosts/browser-diagnostics.ts';
import { createMemoryStorage, createPreferencesStore } from '../../../state/preferences-store.ts';
import { createJohnnyUIState } from '../../../state/ui-events.ts';
import { buildSettingsSections } from '../settings-sections.ts';

describe('settings-sections', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="root"><canvas></canvas></div><div id="modal"></div>';
        diagnostics.setMode('off');
    });

    afterEach(() => {
        diagnostics.setMode('off');
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it('wires Panel (D) to onOpenDebugPanel without dispatching synthetic KeyboardEvent', () => {
        const modal = document.getElementById('modal')!;
        const onOpenDebugPanel = vi.fn();
        const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

        const sections = buildSettingsSections(modal, {
            getAudioManager: () => null,
            storyController: null,
            preferences: createPreferencesStore({ storage: createMemoryStorage() }),
            uiState: createJohnnyUIState(),
            onClose: vi.fn(),
            onRestart: vi.fn(),
            onOpenDebugPanel,
            onScaleChange: vi.fn(),
            onCrtActiveChange: vi.fn(),
        });

        const debugBtn = [...modal.querySelectorAll('button')].find((b) => b.innerText === 'Panel (D)')!;
        expect(diagnostics.enabled).toBe(false);
        debugBtn.click();

        expect(diagnostics.enabled).toBe(true);
        expect(onOpenDebugPanel).toHaveBeenCalledOnce();
        expect(dispatchSpy).not.toHaveBeenCalled();
        sections.destroy();
    });

    it('handles clicking Panel (D) safely when onOpenDebugPanel is omitted', () => {
        const modal = document.getElementById('modal')!;
        const sections = buildSettingsSections(modal, {
            getAudioManager: () => null,
            storyController: null,
            preferences: createPreferencesStore({ storage: createMemoryStorage() }),
            uiState: createJohnnyUIState(),
            onClose: vi.fn(),
            onRestart: vi.fn(),
            onScaleChange: vi.fn(),
            onCrtActiveChange: vi.fn(),
        });

        const debugBtn = [...modal.querySelectorAll('button')].find((b) => b.innerText === 'Panel (D)')!;
        expect(() => debugBtn.click()).not.toThrow();
        expect(diagnostics.enabled).toBe(true);
        sections.destroy();
    });

    it('syncs diagnostics select and status text across internal and external changes', () => {
        const modal = document.getElementById('modal')!;
        const sections = buildSettingsSections(modal, {
            getAudioManager: () => null,
            storyController: null,
            preferences: createPreferencesStore({ storage: createMemoryStorage() }),
            uiState: createJohnnyUIState(),
            onClose: vi.fn(),
            onRestart: vi.fn(),
            onScaleChange: vi.fn(),
            onCrtActiveChange: vi.fn(),
        });

        const select = modal.querySelector('#jc-setting-diagnostics') as HTMLSelectElement;
        const status = modal.querySelector('#diagnostics-status') as HTMLElement;
        expect(status.innerText).toBe('Diagnostics disabled');

        select.value = 'on';
        select.dispatchEvent(new Event('change'));
        expect(diagnostics.mode).toBe('on');
        expect(status.innerText).toContain('Enabled ');

        diagnostics.setMode('verbose');
        expect(select.value).toBe('verbose');
        expect(status.innerText).toContain('verbose console');

        diagnostics.setMode('off');
        expect(select.value).toBe('off');
        expect(status.innerText).toBe('Diagnostics disabled');

        sections.destroy();
    });

    it('syncs preferences, audio manager, tvTab, scale callback, and start time controls', () => {
        const modal = document.getElementById('modal')!;
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const uiState = createJohnnyUIState();
        const audioManager = { setEnabled: vi.fn() };
        const onScaleChange = vi.fn();

        const sections = buildSettingsSections(modal, {
            getAudioManager: () => audioManager as never,
            storyController: null,
            preferences,
            uiState,
            onClose: vi.fn(),
            onRestart: vi.fn(),
            onScaleChange,
            onCrtActiveChange: vi.fn(),
        });

        const scale = modal.querySelector('[data-setting="scale"]') as HTMLSelectElement;
        scale.value = 'freeform';
        scale.dispatchEvent(new Event('change'));
        expect(onScaleChange).toHaveBeenCalledWith('freeform');
        expect(preferences.get('jc-scale-mode')).toBe('freeform');

        const sound = modal.querySelector('[data-setting="sound"]') as HTMLSelectElement;
        sound.value = 'off';
        sound.dispatchEvent(new Event('change'));
        expect(audioManager.setEnabled).toHaveBeenCalledWith(false);
        preferences.set('jc-sound', 'on');
        expect(sound.value).toBe('on');
        expect(audioManager.setEnabled).toHaveBeenCalledWith(true);

        const tvTab = modal.querySelector('[data-setting="tv-tab"]') as HTMLSelectElement;
        uiState.setTvTab('hidden');
        expect(tvTab.value).toBe('hidden');
        preferences.set('jc-tv-tab', 'hidden');
        expect(uiState.getState().tvTab).toBe('hidden');
        preferences.set('jc-tv-tab', 'shown');
        expect(tvTab.value).toBe('shown');
        expect(uiState.getState().tvTab).toBe('shown');

        const time = modal.querySelector('[data-setting="time"]') as HTMLSelectElement;
        preferences.set('jc-time', 'local');
        expect(time.value).toBe('local');

        const startOutput = modal.querySelector('[data-setting="start-time"]') as HTMLOutputElement;
        const laterBtn = modal.querySelector('[data-setting="start-time-later"]') as HTMLButtonElement;
        const resetBtn = modal.querySelector('[data-setting="start-time-reset"]') as HTMLButtonElement;
        laterBtn.click();
        expect(startOutput.textContent).toBe('09:30');
        expect(resetBtn.disabled).toBe(false);
        resetBtn.click();
        expect(startOutput.textContent).toBe('09:00');
        expect(resetBtn.disabled).toBe(true);
        expect(document.activeElement).toBe(laterBtn);

        preferences.set('jc-start-time-hhmm', 2100);
        expect(startOutput.textContent).toBe('21:00');

        sections.destroy();
    });

    it('omits story section completely when storyController is null and renders when provided', () => {
        const modal = document.getElementById('modal')!;
        const withoutStory = buildSettingsSections(modal, {
            getAudioManager: () => null,
            storyController: null,
            preferences: createPreferencesStore({ storage: createMemoryStorage() }),
            uiState: createJohnnyUIState(),
            onClose: vi.fn(),
            onRestart: vi.fn(),
            onScaleChange: vi.fn(),
            onCrtActiveChange: vi.fn(),
        });

        expect(modal.querySelector('#settings-story-tools')).toBeNull();
        expect(modal.querySelector('#settings-story-status')).toBeNull();
        expect(modal.querySelector('[data-setting="restart-story"]')).toBeNull();
        expect(
            [...modal.querySelectorAll('.settings-row')].some((el) => (el as HTMLElement).style.display === 'none'),
        ).toBe(false);
        withoutStory.destroy();

        modal.innerHTML = '';
        const storyController = { getStoryDay: vi.fn(() => 6), resetStory: vi.fn(() => 1) };
        const withStory = buildSettingsSections(modal, {
            getAudioManager: () => null,
            storyController,
            preferences: createPreferencesStore({ storage: createMemoryStorage() }),
            uiState: createJohnnyUIState(),
            onClose: vi.fn(),
            onRestart: vi.fn(),
            onScaleChange: vi.fn(),
            onCrtActiveChange: vi.fn(),
        });

        expect(modal.querySelector('#settings-story-tools')).not.toBeNull();
        expect((modal.querySelector('#settings-story-status') as HTMLElement).innerText).toBe('Day 6 of 11');
        storyController.getStoryDay.mockReturnValue(1);
        (modal.querySelector('[data-setting="restart-story"]') as HTMLButtonElement).click();
        expect(storyController.resetStory).toHaveBeenCalledOnce();
        expect((modal.querySelector('#settings-story-status') as HTMLElement).innerText).toBe('Day 1 of 11');
        withStory.destroy();
    });

    it('enables full view only when #enhanced-hud exists and preserves everyday vs disclosure grouping', () => {
        const modal = document.getElementById('modal')!;
        const uiState = createJohnnyUIState();
        const onClose = vi.fn();
        const sections = buildSettingsSections(modal, {
            getAudioManager: () => null,
            storyController: null,
            preferences: createPreferencesStore({ storage: createMemoryStorage() }),
            uiState,
            onClose,
            onRestart: vi.fn(),
            onScaleChange: vi.fn(),
            onCrtActiveChange: vi.fn(),
        });

        const fullBtn = modal.querySelector('[data-setting="fullscreen"]') as HTMLButtonElement;
        expect(fullBtn.disabled).toBe(true);

        const hud = document.createElement('section');
        hud.id = 'enhanced-hud';
        document.body.appendChild(hud);
        sections.syncOnOpen();
        expect(fullBtn.disabled).toBe(false);

        fullBtn.click();
        expect(onClose).toHaveBeenCalledOnce();
        expect(uiState.getState().fullView).toBe(true);

        const everyday = modal.querySelector('section[aria-label="Everyday options"]')!;
        expect(everyday.querySelector('.johnny-picture')).not.toBeNull();
        expect(everyday.querySelector('[data-setting="sound"]')).not.toBeNull();
        expect(everyday.querySelector('[data-setting="time"]')).not.toBeNull();
        expect(everyday.querySelector('[data-setting="fullscreen"]')).not.toBeNull();
        expect(everyday.querySelector('[data-setting="saver-link"]')).not.toBeNull();
        expect(everyday.querySelector('[data-setting="tv-tab"]')).not.toBeNull();

        expect(modal.querySelector('#settings-fine-tuning')).not.toBeNull();
        expect(modal.querySelector('.johnny-crt')).not.toBeNull();
        expect(modal.querySelector('#settings-diagnostics')).not.toBeNull();
        expect(modal.querySelector('#settings-shortcuts')).not.toBeNull();
        expect([...modal.querySelectorAll('details')].every((d) => !d.open)).toBe(true);

        sections.destroy();
    });

    it('unsubscribes preferences, uiState, and diagnostics listeners on destroy', () => {
        const modal = document.getElementById('modal')!;
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const uiState = createJohnnyUIState();
        const audioManager = { setEnabled: vi.fn() };

        const sections = buildSettingsSections(modal, {
            getAudioManager: () => audioManager as never,
            storyController: null,
            preferences,
            uiState,
            onClose: vi.fn(),
            onRestart: vi.fn(),
            onScaleChange: vi.fn(),
            onCrtActiveChange: vi.fn(),
        });

        sections.destroy();
        audioManager.setEnabled.mockClear();

        preferences.set('jc-sound', 'off');
        preferences.set('jc-time', 'local');
        preferences.set('jc-start-time-hhmm', 1500);
        uiState.setTvTab('hidden');
        diagnostics.setMode('on');

        expect(audioManager.setEnabled).not.toHaveBeenCalled();
        expect((modal.querySelector('[data-setting="time"]') as HTMLSelectElement).value).toBe('original');
        expect((modal.querySelector('[data-setting="tv-tab"]') as HTMLSelectElement).value).toBe('shown');
        expect((modal.querySelector('#diagnostics-status') as HTMLElement).innerText).toBe('Diagnostics disabled');
    });
});
