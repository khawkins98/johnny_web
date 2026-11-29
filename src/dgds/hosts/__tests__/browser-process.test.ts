// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('browser-process diagnostic trace initialization', () => {
    let prevHref = '/';
    let prevCreateObjectURL: PropertyDescriptor | undefined;
    let prevRevokeObjectURL: PropertyDescriptor | undefined;

    beforeEach(() => {
        vi.resetModules();
        prevHref = window.location.pathname + window.location.search + window.location.hash;
        prevCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
        prevRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    });

    afterEach(() => {
        window.history.replaceState(null, '', prevHref || '/');
        if (prevCreateObjectURL) {
            Object.defineProperty(URL, 'createObjectURL', prevCreateObjectURL);
        } else {
            Reflect.deleteProperty(URL, 'createObjectURL');
        }
        if (prevRevokeObjectURL) {
            Object.defineProperty(URL, 'revokeObjectURL', prevRevokeObjectURL);
        } else {
            Reflect.deleteProperty(URL, 'revokeObjectURL');
        }
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('initializes diagnostic trace on demand before startProcess when booting with ?debug', async () => {
        window.history.replaceState(null, '', '/?debug');
        const createObjectURL = vi.fn(() => 'blob:early-trace');
        const revokeObjectURL = vi.fn();
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
        Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL });
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        const { diagnostics } = await import('../browser-diagnostics.ts');
        const { __DEBUG__ } = await import('../browser-process.ts');

        diagnostics.record('host-event', { phase: 'selected' });
        const result = __DEBUG__.saveTrace();

        expect(result.filename).toMatch(/^dgds-.*\.jsonl$/);
        expect(createObjectURL).toHaveBeenCalledOnce();
        expect(clickSpy).toHaveBeenCalledOnce();
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:early-trace');
        expect(__DEBUG__.getTrace().map((event) => event.type)).toEqual(['session-start', 'host-event']);
    });

    it('throws in __DEBUG__.saveTrace when diagnostics are disabled', async () => {
        window.history.replaceState(null, '', '/');

        const { diagnostics } = await import('../browser-diagnostics.ts');
        const { __DEBUG__ } = await import('../browser-process.ts');

        expect(diagnostics.trace).toBe(false);
        expect(() => __DEBUG__.saveTrace()).toThrow(/Diagnostics are disabled/i);
    });
});
