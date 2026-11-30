import { ownerDoc, ownerWin } from './dom-context.ts';

const labelIconShortcut = (button: HTMLElement, label: string, shortcut: string): void => {
    button.dataset.tooltip = label;
    button.dataset.shortcut = shortcut;
    button.setAttribute('aria-label', `Open ${label} (shortcut ${shortcut})`);
    button.setAttribute('aria-keyshortcuts', shortcut);
};

interface FloatingCogHandle {
    readonly element: HTMLButtonElement;
    hide: () => void;
    destroy: () => void;
}

export function createFloatingCog({
    id,
    icon,
    label,
    shortcut,
    isOpen,
    onOpen,
    doc,
}: {
    id: string;
    icon: string;
    label: string;
    shortcut: string;
    isOpen: () => boolean;
    onOpen: () => void;
    doc?: Document;
}): FloatingCogHandle {
    const resolvedDoc = ownerDoc(doc);
    const win = ownerWin(resolvedDoc);
    const cog = resolvedDoc.createElement('button');
    cog.className = 'jc-floating-cog';
    cog.id = id;
    cog.type = 'button';
    cog.textContent = icon;
    cog.tabIndex = -1;
    labelIconShortcut(cog, label, shortcut);
    cog.setAttribute('aria-hidden', 'true');
    resolvedDoc.body?.appendChild(cog);

    let timer: number | null = null;
    let destroyed = false;

    const hide = (): void => {
        if (timer !== null) win.clearTimeout(timer);
        timer = null;
        cog.classList.remove('is-visible');
        cog.tabIndex = -1;
        cog.setAttribute('aria-hidden', 'true');
    };

    const scheduleHide = (): void => {
        if (timer !== null) win.clearTimeout(timer);
        timer = null;
        if (destroyed) return;
        timer = win.setTimeout(() => {
            if (destroyed) return;
            if (resolvedDoc.activeElement === cog || cog.matches(':hover')) scheduleHide();
            else hide();
        }, 2400);
    };

    const show = (): void => {
        if (destroyed || isOpen()) return;
        cog.classList.add('is-visible');
        cog.tabIndex = 0;
        cog.setAttribute('aria-hidden', 'false');
        scheduleHide();
    };

    cog.addEventListener('click', onOpen);
    cog.addEventListener('focus', show);
    cog.addEventListener('blur', scheduleHide);
    win.addEventListener('mousemove', show, { passive: true });

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        hide();
        cog.removeEventListener('click', onOpen);
        cog.removeEventListener('focus', show);
        cog.removeEventListener('blur', scheduleHide);
        win.removeEventListener('mousemove', show);
        cog.remove();
    };

    return { element: cog, hide, destroy };
}
