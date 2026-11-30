type WindowGlobals = Window & typeof globalThis;

/** Resolve the owning Document for a DOM node (or Document itself), falling back to global document. */
export function ownerDoc(node?: Node | null): Document {
    return node ? (node.nodeType === 9 ? (node as Document) : (node.ownerDocument ?? document)) : document;
}

/** Resolve the owning Window for a DOM node or Document, falling back to global window. */
export function ownerWin(node?: Node | null): Window {
    return ownerDoc(node).defaultView ?? window;
}

/** Create an `<option>` owned by `doc` (unlike global `new Option()`, which always uses global `document`). */
export function createOption(doc: Document, text: string, value: string): HTMLOptionElement {
    const option = doc.createElement('option');
    option.textContent = text;
    option.value = value;
    return option;
}

/** Cross-realm safe `instanceof Node` check against `win`. */
export function isNodeIn(win: Window, value: unknown): value is Node {
    const ctor = (win as WindowGlobals).Node;
    return (typeof ctor === 'function' && value instanceof ctor) || value instanceof Node;
}

/** Cross-realm safe `instanceof Element` check against `win`. */
export function isElementIn(win: Window, value: unknown): value is Element {
    const ctor = (win as WindowGlobals).Element;
    return (typeof ctor === 'function' && value instanceof ctor) || value instanceof Element;
}

/** Cross-realm safe `instanceof HTMLElement` check against `win`. */
export function isHtmlElementIn(win: Window, value: unknown): value is HTMLElement {
    const ctor = (win as WindowGlobals).HTMLElement;
    return (typeof ctor === 'function' && value instanceof ctor) || value instanceof HTMLElement;
}
