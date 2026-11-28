import { isolateDialog } from '../dialog-background.ts';
import { labelIconShortcut } from '../icon-tooltip.ts';
import { isTyping } from '../../../../dgds/hosts/dom-input.ts';
import type { JohnnyUIState } from '../../state/ui-events.ts';

export interface SettingsDialogOptions {
    uiState: JohnnyUIState;
    onRestart: () => void;
    onBeforeOpen?: () => void;
}

export interface SettingsDialogHandle {
    overlay: HTMLDivElement;
    modal: HTMLDivElement;
    open: () => void;
    close: () => void;
    setBeforeOpen: (handler: () => void) => void;
    destroy: () => void;
}

export function createSettingsDialog({
    uiState,
    onRestart,
    onBeforeOpen = () => {},
}: SettingsDialogOptions): SettingsDialogHandle {
    let beforeOpen = onBeforeOpen;
    let previousFocus: HTMLElement | null = null;
    let releaseBackground: (() => void) | null = null;
    let cogTimer: number | null = null;
    let isOpen = false;
    let destroyed = false;

    const overlay = document.createElement('div');
    overlay.id = 'settings-overlay';
    overlay.style.display = 'none';
    overlay.setAttribute('aria-hidden', 'true');

    const modal = document.createElement('div');
    modal.id = 'settings-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'settings-title');

    const closeBtn = document.createElement('button');
    closeBtn.className = 'close-btn';
    closeBtn.type = 'button';
    closeBtn.innerText = '×';
    closeBtn.setAttribute('aria-label', 'Close settings');

    const header = document.createElement('header');
    header.className = 'settings-header';
    header.appendChild(closeBtn);

    const title = document.createElement('h2');
    title.id = 'settings-title';
    title.innerText = 'Island Options';
    header.appendChild(title);
    modal.appendChild(header);

    const cog = document.createElement('button');
    cog.id = 'settings-cog';
    cog.type = 'button';
    cog.innerText = '⚙';
    cog.tabIndex = -1;
    labelIconShortcut(cog, 'Island Options', 'S');
    cog.setAttribute('aria-hidden', 'true');

    const hideCog = (): void => {
        if (cogTimer !== null) window.clearTimeout(cogTimer);
        cogTimer = null;
        cog.classList.remove('is-visible');
        cog.tabIndex = -1;
        cog.setAttribute('aria-hidden', 'true');
    };

    const scheduleCogHide = (): void => {
        if (cogTimer !== null) window.clearTimeout(cogTimer);
        cogTimer = null;
        if (destroyed) return;
        cogTimer = window.setTimeout(() => {
            if (destroyed) return;
            if (document.activeElement === cog || cog.matches(':hover')) scheduleCogHide();
            else hideCog();
        }, 2400);
    };

    const showCog = (): void => {
        if (destroyed || isOpen) return;
        cog.classList.add('is-visible');
        cog.tabIndex = 0;
        cog.setAttribute('aria-hidden', 'false');
        scheduleCogHide();
    };

    const close = (): void => {
        if (!isOpen) {
            if (uiState.getState().activeDialog === 'settings') {
                uiState.setActiveDialog('none');
            }
            return;
        }
        isOpen = false;
        overlay.style.display = 'none';
        overlay.setAttribute('aria-hidden', 'true');
        releaseBackground?.();
        releaseBackground = null;
        const focusTarget = previousFocus;
        previousFocus = null;
        const activeDialog = uiState.getState().activeDialog;
        if (!destroyed && (activeDialog === 'settings' || activeDialog === 'none')) {
            focusTarget?.focus?.();
        }
        if (activeDialog === 'settings') {
            uiState.setActiveDialog('none');
        }
    };

    const open = (): void => {
        if (destroyed || isOpen || uiState.getState().activeDialog !== 'none') {
            return;
        }
        beforeOpen();
        isOpen = true;
        uiState.setActiveDialog('settings');
        previousFocus = document.activeElement === cog ? null : (document.activeElement as HTMLElement | null);
        overlay.style.display = 'flex';
        overlay.setAttribute('aria-hidden', 'false');
        releaseBackground = isolateDialog(overlay);
        hideCog();
        closeBtn.focus();
    };

    const onOverlayClick = (event: MouseEvent): void => {
        if (event.target === overlay) close();
    };

    const onKeyDown = (e: KeyboardEvent): void => {
        if (destroyed || e.repeat) return;
        const activeDialog = uiState.getState().activeDialog;
        if (activeDialog !== 'none' && activeDialog !== 'settings') return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (isTyping(e.target) && e.key !== 'Escape') return;

        if (e.key === 's' || e.key === 'S') {
            e.preventDefault();
            if (isOpen) close();
            else open();
        }
        if (e.key === 'r' || e.key === 'R') {
            e.preventDefault();
            onRestart();
        }
        if (e.key === 'Escape' && isOpen) {
            close();
        }
    };

    closeBtn.addEventListener('click', close);
    cog.addEventListener('click', open);
    cog.addEventListener('focus', showCog);
    cog.addEventListener('blur', scheduleCogHide);
    window.addEventListener('mousemove', showCog, { passive: true });
    overlay.addEventListener('click', onOverlayClick);
    window.addEventListener('keydown', onKeyDown);

    const unsubscribeActiveDialog = uiState.on('activeDialog', (dialog) => {
        if (isOpen && dialog !== 'settings') {
            close();
        }
    });

    overlay.appendChild(modal);
    document.body.appendChild(cog);
    document.body.appendChild(overlay);

    return {
        overlay,
        modal,
        open,
        close,
        setBeforeOpen: (handler) => {
            beforeOpen = handler;
        },
        destroy: () => {
            if (destroyed) return;
            destroyed = true;
            if (isOpen) close();
            hideCog();
            unsubscribeActiveDialog();
            closeBtn.removeEventListener('click', close);
            cog.removeEventListener('click', open);
            cog.removeEventListener('focus', showCog);
            cog.removeEventListener('blur', scheduleCogHide);
            window.removeEventListener('mousemove', showCog);
            overlay.removeEventListener('click', onOverlayClick);
            window.removeEventListener('keydown', onKeyDown);
            overlay.remove();
            cog.remove();
        },
    };
}
