// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage, createPreferencesStore } from '../../../state/preferences-store.ts';
import { createJohnnyUIState } from '../../../state/ui-events.ts';
import { createSettingsDialog } from '../../settings/settings-dialog.ts';
import { createTimelineDialog } from '../timeline-dialog.ts';

describe('timeline-dialog', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="root"><button id="bg-btn">Play</button></div>';
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    const createDialog = (overrides: Partial<Parameters<typeof createTimelineDialog>[0]> = {}) => {
        const uiState = overrides.uiState ?? createJohnnyUIState();
        const preferences = overrides.preferences ?? createPreferencesStore({ storage: createMemoryStorage() });
        const dialog = createTimelineDialog({
            resolveEntry: () => null,
            sequenceTools: null,
            preferences,
            uiState,
            ...overrides,
        });
        return { dialog, uiState, preferences };
    };

    it('manages open/close lifecycle, uiState.activeDialog, inert isolation, Tab trap, and focus restoration', () => {
        const { dialog, uiState } = createDialog();
        const overlay = document.getElementById('scene-flow-overlay')!;
        const modal = document.getElementById('scene-flow-modal')!;
        const closeBtn = modal.querySelector('.scene-flow-close') as HTMLButtonElement;
        const bgBtn = document.getElementById('bg-btn') as HTMLButtonElement;
        bgBtn.focus();

        expect(overlay.style.display).toBe('none');
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
        expect(uiState.getState().activeDialog).toBe('none');

        dialog.open();
        expect(overlay.style.display).toBe('flex');
        expect(overlay.getAttribute('aria-hidden')).toBe('false');
        expect(uiState.getState().activeDialog).toBe('timeline');
        expect(document.getElementById('root')!.inert).toBe(true);
        expect(document.activeElement).toBe(closeBtn);

        // Calling open() twice is a no-op
        dialog.open();
        expect(uiState.getState().activeDialog).toBe('timeline');

        // Tab wraps inside modal when controls have client rects
        const extraBtn = document.createElement('button');
        extraBtn.textContent = 'Extra';
        modal.appendChild(extraBtn);
        for (const el of [closeBtn, extraBtn]) {
            vi.spyOn(el, 'getClientRects').mockReturnValue([{ width: 10, height: 10 }] as unknown as DOMRectList);
        }
        extraBtn.focus();
        overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        expect(document.activeElement).toBe(closeBtn);
        overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
        expect(document.activeElement).toBe(extraBtn);

        dialog.close();
        expect(overlay.style.display).toBe('none');
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
        expect(uiState.getState().activeDialog).toBe('none');
        expect(document.getElementById('root')!.inert).toBe(false);
        expect(document.activeElement).toBe(bgBtn);

        dialog.destroy();
    });

    it('does not restore focus back to #scene-flow-cog when opened from the cog', () => {
        const { dialog } = createDialog();
        const cog = document.getElementById('scene-flow-cog') as HTMLButtonElement;
        cog.focus();
        cog.click();
        expect(document.getElementById('scene-flow-overlay')!.style.display).toBe('flex');
        dialog.close();
        expect(document.activeElement).not.toBe(cog);
        dialog.destroy();
    });

    it('closes on backdrop click and close button click, and dismisses About box on modal click', () => {
        const { dialog } = createDialog();
        const overlay = document.getElementById('scene-flow-overlay')!;
        const modal = document.getElementById('scene-flow-modal')!;
        const about = document.getElementById('scene-flow-about') as HTMLDetailsElement;

        dialog.open();
        about.open = true;
        modal.click();
        expect(overlay.style.display).toBe('flex');
        expect(about.open).toBe(false);

        overlay.click();
        expect(overlay.style.display).toBe('none');

        dialog.open();
        (modal.querySelector('.scene-flow-close') as HTMLButtonElement).click();
        expect(overlay.style.display).toBe('none');

        dialog.destroy();
    });

    it('reveals and auto-hides #scene-flow-cog on mousemove/focus and hides immediately on open', () => {
        vi.useFakeTimers();
        const { dialog } = createDialog();
        const cog = document.getElementById('scene-flow-cog') as HTMLButtonElement;

        expect(cog.dataset.tooltip).toBe('Story Timeline');
        expect(cog.dataset.shortcut).toBe('T');
        expect(cog.getAttribute('aria-keyshortcuts')).toBe('T');

        window.dispatchEvent(new MouseEvent('mousemove'));
        expect(cog.classList.contains('is-visible')).toBe(true);
        expect(cog.tabIndex).toBe(0);
        expect(cog.getAttribute('aria-hidden')).toBe('false');

        // Stays visible while focused, hides 2400ms after blur
        cog.focus();
        vi.advanceTimersByTime(2400);
        expect(cog.classList.contains('is-visible')).toBe(true);
        cog.blur();
        vi.advanceTimersByTime(2400);
        expect(cog.classList.contains('is-visible')).toBe(false);
        expect(cog.tabIndex).toBe(-1);
        expect(cog.getAttribute('aria-hidden')).toBe('true');

        // Opening hides cog immediately; mousemove while open keeps cog hidden
        window.dispatchEvent(new MouseEvent('mousemove'));
        expect(cog.classList.contains('is-visible')).toBe(true);
        dialog.open();
        expect(cog.classList.contains('is-visible')).toBe(false);
        window.dispatchEvent(new MouseEvent('mousemove'));
        expect(cog.classList.contains('is-visible')).toBe(false);

        dialog.destroy();
    });

    it('handles T and Escape shortcuts with isTextInput, modifier, About-first, and activeDialog guards', () => {
        const { dialog, uiState } = createDialog();
        const overlay = document.getElementById('scene-flow-overlay')!;
        const modal = document.getElementById('scene-flow-modal')!;
        const about = document.getElementById('scene-flow-about') as HTMLDetailsElement;
        const aboutSummary = about.querySelector('summary') as HTMLElement;

        const input = document.createElement('input');
        const textarea = document.createElement('textarea');
        const select = document.createElement('select');
        const editable = document.createElement('div');
        editable.setAttribute('contenteditable', 'true');
        const button = document.createElement('button');
        const anchor = document.createElement('a');
        anchor.href = '#test';
        modal.append(input, textarea, select, editable, button, anchor);

        // 'T' / 't' toggles open/close
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(overlay.style.display).toBe('flex');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'T' }));
        expect(overlay.style.display).toBe('none');

        // Modifiers and repeat ignored
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', ctrlKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', metaKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', altKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', repeat: true }));
        expect(overlay.style.display).toBe('none');

        // isTextInput blocks text targets, but allows button & anchor
        for (const textTarget of [input, textarea, select, editable]) {
            textTarget.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
            expect(overlay.style.display).toBe('none');
        }
        button.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
        expect(overlay.style.display).toBe('flex');
        anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'T', bubbles: true }));
        expect(overlay.style.display).toBe('none');

        // Escape closes About box first and focuses summary, then closes modal on second Escape
        dialog.open();
        about.open = true;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(about.open).toBe(false);
        expect(overlay.style.display).toBe('flex');
        expect(document.activeElement).toBe(aboutSummary);

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(overlay.style.display).toBe('none');

        // Blocked when settings holds activeDialog
        uiState.setActiveDialog('settings');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(overlay.style.display).toBe('none');

        dialog.destroy();
    });

    it('enforces mutual exclusion via uiState without DOM scraping and preserves focus on external takeover', () => {
        const { dialog, uiState } = createDialog();
        const overlay = document.getElementById('scene-flow-overlay')!;

        // Uncoordinated DOM #settings-overlay[aria-hidden="false"] must NOT block when activeDialog === 'none'
        const rogueSettings = document.createElement('div');
        rogueSettings.id = 'settings-overlay';
        rogueSettings.setAttribute('aria-hidden', 'false');
        document.body.appendChild(rogueSettings);

        dialog.open();
        expect(overlay.style.display).toBe('flex');
        expect(uiState.getState().activeDialog).toBe('timeline');
        dialog.close();
        rogueSettings.remove();

        // uiState.activeDialog === 'settings' blocks open() and close() does not clobber it
        uiState.setActiveDialog('settings');
        dialog.open();
        expect(overlay.style.display).toBe('none');
        expect(uiState.getState().activeDialog).toBe('settings');
        dialog.close();
        expect(uiState.getState().activeDialog).toBe('settings');

        // External takeover auto-closes timeline without stealing focus or clobbering 'settings'
        uiState.setActiveDialog('none');
        const bgBtn = document.getElementById('bg-btn') as HTMLButtonElement;
        bgBtn.focus();
        dialog.open();
        expect(overlay.style.display).toBe('flex');

        const externalTarget = document.createElement('button');
        document.body.appendChild(externalTarget);
        externalTarget.focus();
        uiState.setActiveDialog('settings');
        expect(overlay.style.display).toBe('none');
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
        expect(document.getElementById('root')!.inert).toBe(false);
        expect(uiState.getState().activeDialog).toBe('settings');
        expect(document.activeElement).toBe(externalTarget);

        dialog.destroy();
    });

    it('coordinates cleanly with createSettingsDialog over shared uiState', () => {
        const uiState = createJohnnyUIState();
        const settings = createSettingsDialog({ uiState, onRestart: vi.fn() });
        const { dialog: timeline } = createDialog({ uiState });

        settings.open();
        expect(uiState.getState().activeDialog).toBe('settings');
        timeline.open();
        expect(document.getElementById('scene-flow-overlay')!.style.display).toBe('none');
        expect(uiState.getState().activeDialog).toBe('settings');

        settings.close();
        expect(uiState.getState().activeDialog).toBe('none');
        timeline.open();
        expect(document.getElementById('scene-flow-overlay')!.style.display).toBe('flex');
        expect(document.activeElement).toBe(document.querySelector('#scene-flow-modal .scene-flow-close'));

        settings.open();
        expect(document.getElementById('settings-overlay')!.style.display).toBe('none');
        expect(uiState.getState().activeDialog).toBe('timeline');

        timeline.close();
        expect(uiState.getState().activeDialog).toBe('none');
        settings.open();
        expect(document.getElementById('settings-overlay')!.style.display).toBe('flex');
        expect(document.activeElement).toBe(document.querySelector('#settings-modal .close-btn'));

        timeline.destroy();
        settings.destroy();
    });

    it('cleans up DOM, timers, subscriptions, activeDialog, and window listeners on destroy', () => {
        vi.useFakeTimers();
        const unsubscribeSpy = vi.fn();
        const { dialog, uiState } = createDialog({
            sequenceTools: {
                subscribeStatus: () => unsubscribeSpy,
            },
        });

        window.dispatchEvent(new MouseEvent('mousemove'));
        dialog.open();
        expect(uiState.getState().activeDialog).toBe('timeline');
        expect(document.getElementById('root')!.inert).toBe(true);

        dialog.destroy();
        expect(document.getElementById('scene-flow-overlay')).toBeNull();
        expect(document.getElementById('scene-flow-cog')).toBeNull();
        expect(document.getElementById('timeline-clock-notice')).toBeNull();
        expect(uiState.getState().activeDialog).toBe('none');
        expect(document.getElementById('root')!.inert).toBe(false);
        expect(unsubscribeSpy).toHaveBeenCalledOnce();

        // Subsequent window events or timer ticks do nothing
        vi.advanceTimersByTime(3000);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(uiState.getState().activeDialog).toBe('none');
    });
});
