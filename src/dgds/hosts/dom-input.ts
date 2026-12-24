const TEXT_INPUT_SELECTOR = 'input, select, textarea';
const INTERACTIVE_CONTROL_SELECTOR = 'button, a, summary';

const isElement = (target: EventTarget | null | undefined): target is Element =>
    typeof Element === 'function' && target instanceof Element;

const isContentEditableElement = (element: Element): boolean => {
    const htmlEl = element as Partial<HTMLElement>;
    if (typeof htmlEl.isContentEditable === 'boolean') return htmlEl.isContentEditable;
    const ce = element.closest?.('[contenteditable]')?.getAttribute('contenteditable')?.toLowerCase();
    return ce !== undefined && ce !== 'false';
};

/** True for text/form fields (`input`, `select`, `textarea`, contenteditable), excluding `button`/`a`/`summary`. */
export function isTextInput(target: EventTarget | null | undefined): boolean {
    if (!isElement(target)) return false;
    return Boolean(target.matches?.(TEXT_INPUT_SELECTOR)) || isContentEditableElement(target);
}

/** True for form controls, contenteditable regions, and interactive `button`/`a`/`summary` targets. */
export function isTyping(target: EventTarget | null | undefined): boolean {
    if (!isElement(target)) return false;
    return isTextInput(target) || Boolean(target.matches?.(INTERACTIVE_CONTROL_SELECTOR));
}
