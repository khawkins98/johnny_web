import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __DEBUG__, startProcess, stopProcess } from '../../hosts/browser-process.ts';
import { diagnostics } from '../../hosts/browser-diagnostics.ts';

const context = () =>
    ({
        clearRect: vi.fn(),
        createImageData: vi.fn(),
        putImageData: vi.fn(),
    }) as unknown as CanvasRenderingContext2D;

describe('browser process lifecycle', () => {
    beforeEach(() => {
        diagnostics.setMode('off');
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn(() => 17),
        );
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
    });

    afterEach(() => {
        stopProcess('test-cleanup');
        diagnostics.setMode('off');
        vi.unstubAllGlobals();
    });

    it('stops an active process with a structured restart outcome', () => {
        const onComplete = vi.fn();
        startProcess({
            type: 'ADS',
            context: context(),
            mainContext: context(),
            data: { name: 'test', resources: [], scenes: [] } as never,
            entries: [],
            game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
            onComplete,
        });

        expect(stopProcess('restart')).toBe(true);
        expect(onComplete).toHaveBeenCalledWith({ reason: 'restart' });
        expect(cancelAnimationFrame).toHaveBeenCalledWith(17);
        expect(stopProcess('restart')).toBe(false);
    });

    it('automatically persists the localhost flight recorder when a runtime stops', async () => {
        const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ path: 'traces/flight.jsonl' }) }));
        vi.stubGlobal('fetch', fetchMock);
        diagnostics.setMode('on');
        startProcess({
            type: 'ADS',
            context: context(),
            mainContext: context(),
            data: { name: 'test', resources: [], scenes: [] } as never,
            entries: [],
            game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
        });

        stopProcess('observed-glitch');

        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const call = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }];
        expect(call[0]).toBe('/__dgds_trace');
        expect(call[1].headers['x-dgds-trace-id']).toMatch(/^dgds-/);
        expect(call[1].headers['x-dgds-trace-seq']).toBe('1');
        expect(call[1].body).toContain('"type":"runtime-stop"');
        expect(call[1].body).toContain('"reason":"observed-glitch"');
    });

    it('serializes cumulative trace uploads per recording with strictly increasing sequence numbers even after failure', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            let resolveFirst!: (res: { ok: boolean; json: () => Promise<{ path: string }> }) => void;
            let rejectFirst!: (err: Error) => void;
            const firstFetchGate = new Promise<{ ok: boolean; json: () => Promise<{ path: string }> }>((resolve) => {
                resolveFirst = resolve;
            });
            const fetchMock = vi
                .fn()
                .mockImplementationOnce(() => firstFetchGate)
                .mockImplementationOnce(async () => ({
                    ok: true,
                    json: async () => ({ path: 'traces/flight.jsonl' }),
                }))
                .mockImplementationOnce(
                    () =>
                        new Promise((_, reject) => {
                            rejectFirst = reject;
                        }),
                )
                .mockImplementationOnce(async () => ({
                    ok: true,
                    json: async () => ({ path: 'traces/flight2.jsonl' }),
                }));
            vi.stubGlobal('fetch', fetchMock);

            // Recording 1: stopProcess followed synchronously by diagnostics disable.
            diagnostics.setMode('on');
            startProcess({
                type: 'ADS',
                context: context(),
                mainContext: context(),
                data: { name: 'test', resources: [], scenes: [] } as never,
                entries: [],
                game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
                random: () => 0,
            });

            stopProcess('observed-glitch');
            diagnostics.setMode('off');

            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
            // Give queued microtasks a chance to flush: upload #2 must wait for upload #1 to settle.
            await Promise.resolve();
            await Promise.resolve();
            expect(fetchMock).toHaveBeenCalledTimes(1);

            resolveFirst({ ok: true, json: async () => ({ path: 'traces/flight.jsonl' }) });
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

            const call1 = fetchMock.mock.calls[0] as unknown as [
                string,
                { headers: Record<string, string>; body: string },
            ];
            const call2 = fetchMock.mock.calls[1] as unknown as [
                string,
                { headers: Record<string, string>; body: string },
            ];
            expect(call1[1].headers['x-dgds-trace-id']).toMatch(/^dgds-/);
            expect(call2[1].headers['x-dgds-trace-id']).toBe(call1[1].headers['x-dgds-trace-id']);
            expect(call1[1].headers['x-dgds-trace-seq']).toBe('1');
            expect(call2[1].headers['x-dgds-trace-seq']).toBe('2');
            expect(call1[1].body).toContain('"type":"runtime-stop"');
            expect(call1[1].body).not.toContain('"type":"session-stop"');
            expect(call2[1].body).toContain('"type":"runtime-stop"');
            expect(call2[1].body).toContain('"type":"session-stop"');

            // Recording 2: a rejected earlier upload does not wedge the following upload in the same recording.
            diagnostics.setMode('on');
            startProcess({
                type: 'ADS',
                context: context(),
                mainContext: context(),
                data: { name: 'test2', resources: [], scenes: [] } as never,
                entries: [],
                game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
                random: () => 0,
            });
            stopProcess('observed-glitch-2');
            diagnostics.setMode('off');

            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
            rejectFirst(new Error('network blip'));
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));

            const call3 = fetchMock.mock.calls[2] as unknown as [
                string,
                { headers: Record<string, string>; body: string },
            ];
            const call4 = fetchMock.mock.calls[3] as unknown as [
                string,
                { headers: Record<string, string>; body: string },
            ];
            expect(call3[1].headers['x-dgds-trace-id']).not.toBe(call1[1].headers['x-dgds-trace-id']);
            expect(call4[1].headers['x-dgds-trace-id']).toBe(call3[1].headers['x-dgds-trace-id']);
            expect(call3[1].headers['x-dgds-trace-seq']).toBe('1');
            expect(call4[1].headers['x-dgds-trace-seq']).toBe('2');
            expect(call4[1].body).toContain('"type":"session-stop"');
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('stops only the runtime belonging to a matching owner token', () => {
        const ownerA = {};
        const ownerB = {};
        const onCompleteA = vi.fn();
        const onCompleteB = vi.fn();

        startProcess({
            type: 'ADS',
            owner: ownerA,
            context: context(),
            mainContext: context(),
            data: { name: 'a', resources: [], scenes: [] } as never,
            entries: [],
            game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
            onComplete: onCompleteA,
        });

        startProcess({
            type: 'ADS',
            owner: ownerB,
            context: context(),
            mainContext: context(),
            data: { name: 'b', resources: [], scenes: [] } as never,
            entries: [],
            game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
            onComplete: onCompleteB,
        });

        expect(onCompleteA).toHaveBeenCalledWith({ reason: 'replaced' });
        expect(stopProcess('teardown', ownerA)).toBe(false);
        expect(onCompleteB).not.toHaveBeenCalled();
        expect(__DEBUG__.getState()).not.toBeNull();

        expect(stopProcess('restart', ownerB)).toBe(true);
        expect(onCompleteB).toHaveBeenCalledWith({ reason: 'restart' });
        expect(__DEBUG__.getState()).toBeNull();
    });

    it('catches errors thrown inside a scheduled tick, logs them, and finishes cleanly without wedging playback', () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        let rafCallback: ((timestamp: number) => void) | null = null;
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn((cb: (timestamp: number) => void) => {
                rafCallback = cb;
                return 29;
            }),
        );

        const onComplete = vi.fn();
        startProcess({
            type: 'ADS',
            context: context(),
            mainContext: context(),
            data: { name: 'BAD.ADS', resources: [], scenes: [] } as never,
            resourceProvider: {
                resolve: () => {
                    throw new RangeError('Truncated pixel data');
                },
                names: () => [],
            },
            game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
            onComplete,
        });

        expect(() => rafCallback?.(100)).not.toThrow();
        expect(cancelAnimationFrame).toHaveBeenCalledWith(29);
        expect(onComplete).toHaveBeenCalledWith({ reason: 'error' });
        expect(__DEBUG__.getState()).toBeNull();
        expect(errSpy).toHaveBeenCalled();
    });

    it('handles ADS startProcess when data is null without TypeError and errors clearly when adsSceneTag is requested', () => {
        expect(() =>
            startProcess({
                type: 'ADS',
                context: context(),
                mainContext: context(),
                data: null as never,
                entries: [],
                game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
                random: () => 0,
            }),
        ).not.toThrow();
        expect(__DEBUG__.jumpToScene(1)).toBe(false);
        expect(() => __DEBUG__.stepScene(1)).not.toThrow();

        expect(() =>
            startProcess({
                type: 'ADS',
                adsSceneTag: 1,
                context: context(),
                mainContext: context(),
                data: null as never,
                entries: [],
                game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
                random: () => 0,
            }),
        ).toThrow(RangeError);
    });

    it('retains owner on completed runtimes so only the owning mount can retire the retained frame presenter', () => {
        const rafCallbacks: Array<(timestamp: number) => void> = [];
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn((cb: (timestamp: number) => void) => {
                rafCallbacks.push(cb);
                return 31;
            }),
        );

        const ownerA = {};
        const ownerB = {};
        const fgCtx = context();
        const bgCtx = context();
        const onComplete = vi.fn();

        startProcess({
            type: 'TTM',
            owner: ownerA,
            context: fgCtx,
            mainContext: bgCtx,
            data: null as never,
            entries: [],
            game: { background: { driftingSprite: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
            onComplete,
        });

        for (let i = 0; i < 4; i += 1) {
            rafCallbacks.at(-1)?.(100 + i * 20);
        }
        expect(onComplete).toHaveBeenCalledWith({ reason: 'completed' });
        expect(__DEBUG__.getState()).not.toBeNull();

        expect(stopProcess('teardown', ownerB)).toBe(false);
        expect(__DEBUG__.getState()).not.toBeNull();

        expect(stopProcess('teardown', ownerA)).toBe(true);
        expect(__DEBUG__.getState()).toBeNull();

        (fgCtx.clearRect as ReturnType<typeof vi.fn>).mockClear();
        (bgCtx.clearRect as ReturnType<typeof vi.fn>).mockClear();
        __DEBUG__.refreshBackground();
        expect(fgCtx.clearRect).not.toHaveBeenCalled();
        expect(bgCtx.clearRect).not.toHaveBeenCalled();
    });
});
