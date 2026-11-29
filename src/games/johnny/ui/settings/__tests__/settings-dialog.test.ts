// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJohnnyUIState } from '../../../state/ui-events.ts';
import { createSettingsDialog } from '../settings-dialog.ts';

describe('settings-dialog', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="root"><button id="bg-btn">Play</button></div>';
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it('manages open/close lifecycle, uiState.activeDialog, inert isolation, and focus restoration', () => {
        const uiState = createJohnnyUIState();
        const onRestart = vi.fn();
        const onBeforeOpen = vi.fn();
        const dialog = createSettingsDialog({ uiState, onRestart, onBeforeOpen });

        const bgBtn = document.getElementById('bg-btn') as HTMLButtonElement;
        bgBtn.focus();
        expect(dialog.overlay.style.display).toBe('none');
        expect(dialog.overlay.getAttribute('aria-hidden')).toBe('true');

        dialog.open();
        expect(onBeforeOpen).toHaveBeenCalledOnce();
        expect(dialog.overlay.style.display).toBe('flex');
        expect(dialog.overlay.getAttribute('aria-hidden')).toBe('false');
        expect(uiState.getState().activeDialog).toBe('settings');
        expect(document.getElementById('root')!.inert).toBe(true);
        expect(document.activeElement).toBe(dialog.modal.querySelector('.close-btn'));

        // Calling open() twice is a no-op and does not double-isolate.
        dialog.open();
        expect(onBeforeOpen).toHaveBeenCalledOnce();

        dialog.close();
        expect(dialog.overlay.style.display).toBe('none');
        expect(dialog.overlay.getAttribute('aria-hidden')).toBe('true');
        expect(uiState.getState().activeDialog).toBe('none');
        expect(document.getElementById('root')!.inert).toBe(false);
        expect(document.activeElement).toBe(bgBtn);

        dialog.destroy();
    });

    it('does not restore focus back to #settings-cog when opened from the cog', () => {
        const uiState = createJohnnyUIState();
        const dialog = createSettingsDialog({ uiState, onRestart: vi.fn() });
        const cog = document.getElementById('settings-cog') as HTMLButtonElement;
        cog.focus();
        cog.click();
        expect(dialog.overlay.style.display).toBe('flex');
        dialog.close();
        expect(document.activeElement).not.toBe(cog);
        dialog.destroy();
    });

    it('enforces mutual exclusion via uiState.activeDialog without clobbering another dialog', () => {
        const uiState = createJohnnyUIState();
        const dialog = createSettingsDialog({ uiState, onRestart: vi.fn() });

        uiState.setActiveDialog('timeline');
        dialog.open();
        expect(dialog.overlay.style.display).toBe('none');
        expect(uiState.getState().activeDialog).toBe('timeline');

        // Closing while another dialog is active must not reset activeDialog to 'none'.
        dialog.close();
        expect(uiState.getState().activeDialog).toBe('timeline');

        uiState.setActiveDialog('none');
        dialog.open();
        expect(dialog.overlay.style.display).toBe('flex');
        expect(uiState.getState().activeDialog).toBe('settings');

        // Taking over activeDialog auto-closes settings without clobbering 'timeline'.
        uiState.setActiveDialog('timeline');
        expect(dialog.overlay.style.display).toBe('none');
        expect(dialog.overlay.getAttribute('aria-hidden')).toBe('true');
        expect(uiState.getState().activeDialog).toBe('timeline');

        dialog.destroy();
    });

    it('closes on backdrop click and close button click, but ignores clicks inside modal', () => {
        const uiState = createJohnnyUIState();
        const dialog = createSettingsDialog({ uiState, onRestart: vi.fn() });

        dialog.open();
        dialog.modal.click();
        expect(dialog.overlay.style.display).toBe('flex');

        dialog.overlay.click();
        expect(dialog.overlay.style.display).toBe('none');

        dialog.open();
        (dialog.modal.querySelector('.close-btn') as HTMLButtonElement).click();
        expect(dialog.overlay.style.display).toBe('none');

        dialog.destroy();
    });

    it('handles S, R, and Escape shortcuts with activeDialog, modifier, and isTyping guards', () => {
        const uiState = createJohnnyUIState();
        const onRestart = vi.fn();
        const dialog = createSettingsDialog({ uiState, onRestart });
        const input = document.createElement('input');
        const btn = document.createElement('button');
        dialog.modal.append(input, btn);

        // 'S' toggles open/close
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
        expect(dialog.overlay.style.display).toBe('flex');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'S' }));
        expect(dialog.overlay.style.display).toBe('none');

        // Modifiers ignored
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', altKey: true }));
        expect(dialog.overlay.style.display).toBe('none');
        expect(onRestart).not.toHaveBeenCalled();

        // Typing targets (including focused buttons when closed) block opening on S and R
        btn.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
        expect(dialog.overlay.style.display).toBe('none');

        // When open, typing targets block S and R, while S still closes when closeBtn has focus and R stays blocked on buttons
        dialog.open();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
        btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
        expect(dialog.overlay.style.display).toBe('flex');
        expect(onRestart).not.toHaveBeenCalled();

        (document.activeElement as HTMLElement).dispatchEvent(
            new KeyboardEvent('keydown', { key: 's', bubbles: true }),
        );
        expect(dialog.overlay.style.display).toBe('none');

        dialog.open();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(dialog.overlay.style.display).toBe('none');

        // Blocked on #data-error overlay
        uiState.setOverlay('data-error');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
        expect(dialog.overlay.style.display).toBe('none');
        uiState.setOverlay('none');

        // Blocked when another modal holds activeDialog === 'timeline'
        uiState.setActiveDialog('timeline');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
        expect(dialog.overlay.style.display).toBe('none');
        expect(onRestart).not.toHaveBeenCalled();

        uiState.setActiveDialog('none');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
        expect(onRestart).toHaveBeenCalledOnce();

        dialog.destroy();
    });

    it('reveals and auto-hides #settings-cog on mousemove/focus and keeps it hidden when open', () => {
        vi.useFakeTimers();
        const uiState = createJohnnyUIState();
        const dialog = createSettingsDialog({ uiState, onRestart: vi.fn() });
        const cog = document.getElementById('settings-cog') as HTMLButtonElement;

        window.dispatchEvent(new MouseEvent('mousemove'));
        expect(cog.classList.contains('is-visible')).toBe(true);
        expect(cog.tabIndex).toBe(0);
        expect(cog.getAttribute('aria-hidden')).toBe('false');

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

    it('cleans up DOM nodes, listeners, and activeDialog state on destroy', () => {
        const uiState = createJohnnyUIState();
        const onRestart = vi.fn();
        const dialog = createSettingsDialog({ uiState, onRestart });

        dialog.open();
        expect(document.getElementById('settings-overlay')).not.toBeNull();
        expect(document.getElementById('settings-cog')).not.toBeNull();

        dialog.destroy();
        expect(document.getElementById('settings-overlay')).toBeNull();
        expect(document.getElementById('settings-cog')).toBeNull();
        expect(uiState.getState().activeDialog).toBe('none');
        expect(document.getElementById('root')!.inert).toBe(false);

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
        expect(onRestart).not.toHaveBeenCalled();
    });

    it('ignores repeated S/R keydowns and never steals focus on external takeover or destroy()', () => {
        const uiState = createJohnnyUIState();
        const onRestart = vi.fn();
        const dialog = createSettingsDialog({ uiState, onRestart });
        const bgBtn = document.getElementById('bg-btn') as HTMLButtonElement;
        const otherTarget = document.createElement('button');
        document.body.appendChild(otherTarget);

        // Repeat S and R are ignored
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', repeat: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', repeat: true }));
        expect(dialog.overlay.style.display).toBe('none');
        expect(onRestart).not.toHaveBeenCalled();

        // External activeDialog takeover preserves focus on the newly focused target
        bgBtn.focus();
        dialog.open();
        otherTarget.focus();
        uiState.setActiveDialog('timeline');
        expect(document.activeElement).toBe(otherTarget);
        expect(uiState.getState().activeDialog).toBe('timeline');

        // destroy() while open preserves current focus rather than stealing back to bgBtn
        uiState.setActiveDialog('none');
        bgBtn.focus();
        dialog.open();
        otherTarget.focus();
        dialog.destroy();
        expect(document.activeElement).toBe(otherTarget);
    });

    it('ignores R shortcut while title or data-error overlay is showing', () => {
        const uiState = createJohnnyUIState({ overlay: 'title' });
        const onRestart = vi.fn();
        const dialog = createSettingsDialog({ uiState, onRestart });

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'R' }));
        expect(onRestart).not.toHaveBeenCalled();

        uiState.setOverlay('data-error');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
        expect(onRestart).not.toHaveBeenCalled();

        uiState.setOverlay('none');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
        expect(onRestart).toHaveBeenCalledOnce();

        dialog.destroy();
    });
});
