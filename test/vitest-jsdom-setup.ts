if (typeof HTMLCanvasElement !== 'undefined') {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        configurable: true,
        writable: true,
        value: () => null,
    });
}

// Newer Node versions define their own Web Storage globals, and Vitest does not
// replace existing globals with jsdom's. Node's `localStorage` is undefined
// without `--localstorage-file`, so expose jsdom's storage explicitly.
const jsdomWindow = (globalThis as { jsdom?: { window: Window & typeof globalThis } }).jsdom?.window;
if (jsdomWindow) {
    for (const key of ['Storage', 'localStorage', 'sessionStorage'] as const) {
        Object.defineProperty(globalThis, key, {
            configurable: true,
            writable: true,
            value: jsdomWindow[key],
        });
    }
}
