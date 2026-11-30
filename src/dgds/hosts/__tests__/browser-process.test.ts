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

    it('completes runtime teardown cleanly even if diagnostic trace serialization throws in DEV mode', async () => {
        window.history.replaceState(null, '', '/?debug');
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn(() => 29),
        );
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const { diagnostics } = await import('../browser-diagnostics.ts');
        const { __DEBUG__, startProcess, stopProcess } = await import('../browser-process.ts');

        const makeCtx = () =>
            ({
                clearRect: vi.fn(),
                createImageData: vi.fn(),
                putImageData: vi.fn(),
            }) as unknown as CanvasRenderingContext2D;
        const fgCtx = makeCtx();
        const bgCtx = makeCtx();
        const owner = {};
        const onComplete = vi.fn();

        startProcess({
            type: 'ADS',
            owner,
            context: fgCtx,
            mainContext: bgCtx,
            data: { name: 'test', resources: [], scenes: [] } as never,
            entries: [],
            game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
            onComplete,
        });

        diagnostics.record('host-event', { counter: 1n });
        (fgCtx.clearRect as ReturnType<typeof vi.fn>).mockClear();

        expect(stopProcess('error', owner)).toBe(true);
        expect(stopProcess('error', owner)).toBe(false);
        expect(__DEBUG__.getState()).toBeNull();
        expect(fgCtx.clearRect).toHaveBeenCalled();
        expect(onComplete).toHaveBeenCalledWith({ reason: 'error' });
        if (import.meta.env?.DEV) {
            expect(warnSpy).toHaveBeenCalledWith(
                expect.stringContaining('Flight recorder could not be serialized'),
                expect.any(TypeError),
            );
        }
    });

    it('keeps only the newest scheduler alive when activeStop synchronously starts another process', async () => {
        window.history.replaceState(null, '', '/');
        let nextFrameId = 1;
        const pendingFrames = new Map<number, FrameRequestCallback>();
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn((cb: FrameRequestCallback) => {
                const id = nextFrameId++;
                pendingFrames.set(id, cb);
                return id;
            }),
        );
        vi.stubGlobal(
            'cancelAnimationFrame',
            vi.fn((id: number) => {
                pendingFrames.delete(id);
            }),
        );

        const { __DEBUG__, startProcess, stopProcess } = await import('../browser-process.ts');

        const makeCtx = () =>
            ({
                clearRect: vi.fn(),
                createImageData: vi.fn(),
                putImageData: vi.fn(),
            }) as unknown as CanvasRenderingContext2D;
        const fgCtx = makeCtx();
        const bgCtx = makeCtx();
        const adsData = { name: 'test', resources: [], scenes: [] } as never;

        const ownerA = {};
        const ownerB = {};
        const ownerC = {};
        let startedB = false;
        const onCompleteB = vi.fn();
        const onCompleteC = vi.fn();

        startProcess({
            type: 'ADS',
            owner: ownerA,
            context: fgCtx,
            mainContext: bgCtx,
            data: adsData,
            entries: [],
            game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
            onComplete: ({ reason }) => {
                if (reason === 'replaced' && !startedB) {
                    startedB = true;
                    startProcess({
                        type: 'ADS',
                        owner: ownerB,
                        context: fgCtx,
                        mainContext: bgCtx,
                        data: adsData,
                        entries: [],
                        game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
                        random: () => 0,
                        onComplete: onCompleteB,
                    });
                }
            },
        });
        expect(pendingFrames.size).toBe(1);

        startProcess({
            type: 'ADS',
            owner: ownerC,
            context: fgCtx,
            mainContext: bgCtx,
            data: adsData,
            entries: [],
            game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
            onComplete: onCompleteC,
        });

        expect(onCompleteC).toHaveBeenCalledWith({ reason: 'replaced' });
        expect(onCompleteB).not.toHaveBeenCalled();
        expect(pendingFrames.size).toBe(1);
        expect(stopProcess('stopped', ownerC)).toBe(false);
        expect(stopProcess('stopped', ownerB)).toBe(true);
        expect(pendingFrames.size).toBe(0);
        expect(__DEBUG__.getState()).toBeNull();
    });
});
