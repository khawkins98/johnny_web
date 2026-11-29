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
            game: { background: { cloud: { source: 'bkgRes', frames: [0] }, oceans: [] } },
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
            game: { background: { cloud: { source: 'bkgRes', frames: [0] }, oceans: [] } },
            random: () => 0,
        });

        stopProcess('observed-glitch');

        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const call = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }];
        expect(call[0]).toBe('/__dgds_trace');
        expect(call[1].headers['x-dgds-trace-id']).toMatch(/^dgds-/);
        expect(call[1].body).toContain('"type":"runtime-stop"');
        expect(call[1].body).toContain('"reason":"observed-glitch"');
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
            game: { background: { cloud: { source: 'bkgRes', frames: [0] }, oceans: [] } },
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
            game: { background: { cloud: { source: 'bkgRes', frames: [0] }, oceans: [] } },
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
            game: { background: { cloud: { source: 'bkgRes', frames: [0] }, oceans: [] } },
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
                game: { background: { cloud: { source: 'bkgRes', frames: [0] }, oceans: [] } },
                random: () => 0,
            }),
        ).not.toThrow();

        expect(() =>
            startProcess({
                type: 'ADS',
                adsSceneTag: 1,
                context: context(),
                mainContext: context(),
                data: null as never,
                entries: [],
                game: { background: { cloud: { source: 'bkgRes', frames: [0] }, oceans: [] } },
                random: () => 0,
            }),
        ).toThrow(RangeError);
    });
});
