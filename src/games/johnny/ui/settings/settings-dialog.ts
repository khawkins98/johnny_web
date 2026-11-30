import { isolateDialog } from '../dialog-background.ts';
import { ownerDoc, ownerWin } from '../dom-context.ts';
import { createFloatingCog } from '../floating-cog.ts';
import { isTextInput, isTyping } from '../../../../dgds/hosts/dom-input.ts';
import type { JohnnyUIState } from '../../state/ui-events.ts';

interface SettingsDialogOptions {
    uiState: JohnnyUIState;
    onRestart: () => void;
    onBeforeOpen?: () => void;
    doc?: Document;
}

interface SettingsDialogHandle {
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
    doc,
}: SettingsDialogOptions): SettingsDialogHandle {
    const resolvedDoc = ownerDoc(doc);
    const win = ownerWin(resolvedDoc);
    let beforeOpen = onBeforeOpen;
    let previousFocus: HTMLElement | null = null;
    let releaseBackground: (() => void) | null = null;
    let isOpen = false;
    let destroyed = false;

    const overlay = resolvedDoc.createElement('div');
    overlay.id = 'settings-overlay';
    overlay.style.display = 'none';
    overlay.setAttribute('aria-hidden', 'true');

    const modal = resolvedDoc.createElement('div');
    modal.id = 'settings-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'settings-title');

    const closeBtn = resolvedDoc.createElement('button');
    closeBtn.className = 'close-btn';
    closeBtn.type = 'button';
    closeBtn.innerText = '×';
    closeBtn.setAttribute('aria-label', 'Close settings');

    const header = resolvedDoc.createElement('header');
    header.className = 'settings-header';
    header.appendChild(closeBtn);

    const title = resolvedDoc.createElement('h2');
    title.id = 'settings-title';
    title.innerText = 'Island Options';
    header.appendChild(title);
    modal.appendChild(header);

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
        previousFocus =
            resolvedDoc.activeElement === cog.element ? null : (resolvedDoc.activeElement as HTMLElement | null);
        overlay.style.display = 'flex';
        overlay.setAttribute('aria-hidden', 'false');
        releaseBackground = isolateDialog(overlay);
        cog.hide();
        closeBtn.focus();
    };

    const cog = createFloatingCog({
        id: 'settings-cog',
        icon: '⚙',
        label: 'Island Options',
        shortcut: 'S',
        isOpen: () => isOpen,
        onOpen: open,
        doc: resolvedDoc,
    });

    const onOverlayClick = (event: MouseEvent): void => {
        if (event.target === overlay) close();
    };

    const onKeyDown = (e: KeyboardEvent): void => {
        if (destroyed || e.repeat) return;
        const { activeDialog, overlay: activeOverlay } = uiState.getState();
        if (activeDialog !== 'none' && activeDialog !== 'settings') return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;

        if (e.key === 'Escape' && isOpen) {
            close();
            return;
        }
        if (e.key === 's' || e.key === 'S') {
            if (isOpen) {
                if (isTextInput(e.target)) return;
                e.preventDefault();
                close();
            } else {
                if (activeOverlay === 'data-error' || isTyping(e.target)) return;
                e.preventDefault();
                open();
            }
            return;
        }
        if ((e.key === 'r' || e.key === 'R') && activeOverlay === 'none' && !isTyping(e.target)) {
            e.preventDefault();
            onRestart();
        }
    };

    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', onOverlayClick);
    win.addEventListener('keydown', onKeyDown);

    const unsubscribeActiveDialog = uiState.on('activeDialog', (dialog) => {
        if (isOpen && dialog !== 'settings') {
            close();
        }
    });

    overlay.appendChild(modal);
    resolvedDoc.body?.appendChild(overlay);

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
            cog.destroy();
            unsubscribeActiveDialog();
            closeBtn.removeEventListener('click', close);
            overlay.removeEventListener('click', onOverlayClick);
            win.removeEventListener('keydown', onKeyDown);
            overlay.remove();
        },
    };
}
