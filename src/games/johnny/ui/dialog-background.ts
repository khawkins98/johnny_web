import { isHtmlElementIn, ownerDoc, ownerWin } from './dom-context.ts';

/** Keep modal focus in the dialog, preserving hidden-UI and other inert state. */
export function isolateDialog(overlay: HTMLElement): () => void {
    const doc = ownerDoc(overlay);
    const win = ownerWin(overlay);
    const previous = new Map<HTMLElement, boolean>();
    for (const element of doc.body?.children ?? []) {
        if (element === overlay || /^(SCRIPT|STYLE|LINK)$/.test(element.tagName)) continue;
        if (isHtmlElementIn(win, element)) {
            previous.set(element, Boolean(element.inert));
            element.inert = true;
        }
    }
    const trapFocus = (event: KeyboardEvent): void => {
        if (event.key !== 'Tab') return;
        const controls = [
            ...overlay.querySelectorAll<HTMLElement>(
                'button,select,input,textarea,summary,a[href],[tabindex]:not([tabindex="-1"])',
            ),
        ].filter((element) => !(element as HTMLButtonElement).disabled && element.getClientRects().length);
        if (!controls.length) return;
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && doc.activeElement === first) {
            event.preventDefault();
            last?.focus();
        } else if (!event.shiftKey && doc.activeElement === last) {
            event.preventDefault();
            first?.focus();
        }
    };
    overlay.addEventListener('keydown', trapFocus);
    return () => {
        overlay.removeEventListener('keydown', trapFocus);
        for (const [element, inert] of previous) {
            if (element.isConnected) element.inert = inert;
        }
        previous.clear();
    };
}
