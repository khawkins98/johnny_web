import { describe, expect, it, vi } from 'vitest';
import { createTraceRecorder, traceFilename } from '../trace.ts';
import { downloadJSONLines, persistTrace } from '../../hosts/browser-trace-export.ts';
import { traceEvent } from '../trace-event.ts';

describe('structured DGDS tracing', () => {
    it('records deterministic JSON Lines with engine and scene identity', () => {
        const trace = createTraceRecorder();
        const state = {
            trace,
            tick: 12,
            sceneIdx: 1,
            tagId: 9,
        };

        traceEvent(state, 'draw-sprite', { frame: 22, x: 366, y: 279 });

        expect(trace.snapshot()).toEqual([
            {
                sequence: 0,
                type: 'draw-sprite',
                tick: 12,
                sceneIdx: 1,
                tagId: 9,
                frame: 22,
                x: 366,
                y: 279,
            },
        ]);
        expect(trace.toJSONLines()).toBe(
            '{"sequence":0,"type":"draw-sprite","tick":12,"sceneIdx":1,"tagId":9,"frame":22,"x":366,"y":279}\n',
        );
    });

    it('can be reset between deterministic runs', () => {
        const trace = createTraceRecorder({ pixelHashes: true });
        trace.record('composition', { tick: 1 });
        trace.clear();
        trace.record('composition', { tick: 1 });

        expect(trace.pixelHashes).toBe(true);
        expect(trace.snapshot()[0]).toMatchObject({ sequence: 0, tick: 1 });
    });

    it('does not let payload detail overwrite the structured event type', () => {
        const trace = createTraceRecorder();
        trace.record('host-interlude', { type: 'walk', phase: 'start' });

        expect(trace.snapshot()).toEqual([{ sequence: 0, type: 'host-interlude', detailType: 'walk', phase: 'start' }]);
    });

    it('starts with a session header and stops recording when disabled', () => {
        const trace = createTraceRecorder();
        trace.startSession({ enabledAt: '2026-07-18T12:00:00.000Z', mode: 'trace' });
        trace.record('composition', { tick: 4 });
        trace.stopSession({ tick: 5 });
        trace.record('composition', { tick: 6 });

        expect(trace.snapshot().map((event) => event.type)).toEqual(['session-start', 'composition', 'session-stop']);
        expect(trace.active).toBe(false);
    });

    it('keeps a bounded rolling window and reports dropped events', () => {
        const trace = createTraceRecorder({ maxEvents: 2 });
        trace.record('first');
        trace.record('second');
        trace.record('third');

        expect(trace.snapshot().map((event) => event.type)).toEqual(['second', 'third']);
        expect(trace.dropped).toBe(1);
    });

    it('preserves chronological order across multiple circular-buffer wraps, JSONL, clear, and zero capacity', () => {
        const trace = createTraceRecorder({ maxEvents: 3 });
        for (let i = 0; i < 8; i++) {
            trace.record(`ev-${i}`);
        }

        expect(trace.dropped).toBe(5);
        expect(trace.snapshot()).toEqual([
            { sequence: 5, type: 'ev-5' },
            { sequence: 6, type: 'ev-6' },
            { sequence: 7, type: 'ev-7' },
        ]);
        expect(trace.toJSONLines()).toBe(
            '{"sequence":5,"type":"ev-5"}\n{"sequence":6,"type":"ev-6"}\n{"sequence":7,"type":"ev-7"}\n',
        );

        trace.clear();
        expect(trace.dropped).toBe(0);
        expect(trace.snapshot()).toEqual([]);
        expect(trace.toJSONLines()).toBe('\n');
        trace.record('after-clear');
        expect(trace.snapshot()).toEqual([{ sequence: 0, type: 'after-clear' }]);

        const zeroCap = createTraceRecorder({ maxEvents: 0 });
        zeroCap.record('dropped');
        expect(zeroCap.dropped).toBe(1);
        expect(zeroCap.snapshot()).toEqual([]);
        expect(zeroCap.toJSONLines()).toBe('\n');

        for (const nonFinite of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            const fallbackTrace = createTraceRecorder({ maxEvents: nonFinite });
            fallbackTrace.record('kept', { tick: 1 });
            expect(fallbackTrace.dropped).toBe(0);
            expect(fallbackTrace.snapshot()).toEqual([{ sequence: 0, type: 'kept', tick: 1 }]);
        }
    });

    it('persists JSONL to the localhost trace endpoint', async () => {
        const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ path: 'traces/example.jsonl' }) }));
        vi.stubGlobal('fetch', fetchMock);
        const trace = createTraceRecorder();
        trace.record('browser-presentation', { tick: 1 });

        await expect(persistTrace(trace)).resolves.toEqual({ path: 'traces/example.jsonl' });
        expect(fetchMock).toHaveBeenCalledWith('/__dgds_trace', {
            method: 'POST',
            headers: { 'content-type': 'application/x-ndjson' },
            body: '{"sequence":0,"type":"browser-presentation","tick":1}\n',
        });
        vi.unstubAllGlobals();
    });

    it('supplies a stable trace id when overwriting a localhost session snapshot', async () => {
        const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ path: 'traces/session.jsonl' }) }));
        vi.stubGlobal('fetch', fetchMock);
        const trace = createTraceRecorder();

        await persistTrace(trace, '/__dgds_trace', { traceId: 'session-7' });

        expect(
            (fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1].headers,
        ).toEqual({
            'content-type': 'application/x-ndjson',
            'x-dgds-trace-id': 'session-7',
        });
        vi.unstubAllGlobals();
    });

    it('accepts a pre-serialized JSONL snapshot and sends x-dgds-trace-seq when supplied', async () => {
        const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ path: 'traces/session-7.jsonl' }) }));
        vi.stubGlobal('fetch', fetchMock);

        await persistTrace('{"sequence":0,"type":"runtime-stop"}\n', '/__dgds_trace', {
            traceId: 'session-7',
            traceSeq: 3,
        });

        expect(fetchMock).toHaveBeenCalledWith('/__dgds_trace', {
            method: 'POST',
            headers: {
                'content-type': 'application/x-ndjson',
                'x-dgds-trace-id': 'session-7',
                'x-dgds-trace-seq': '3',
            },
            body: '{"sequence":0,"type":"runtime-stop"}\n',
        });
        vi.unstubAllGlobals();
    });

    it('downloads JSONL with a timestamped filename', () => {
        const click = vi.fn();
        const remove = vi.fn();
        const anchor = { style: {}, click, remove };
        const documentRef = {
            createElement: vi.fn(() => anchor),
            body: { appendChild: vi.fn() },
        } as unknown as Document;
        const urlRef = {
            createObjectURL: vi.fn(() => 'blob:trace'),
            revokeObjectURL: vi.fn(),
        } as unknown as typeof URL;
        const filename = traceFilename(new Date('2026-07-18T16:18:06.014Z'));

        expect(
            downloadJSONLines('{"type":"session-start"}\n', {
                filename,
                documentRef,
                urlRef,
            }),
        ).toEqual({ filename: 'dgds-2026-07-18T16:18:06.014Z.jsonl' });
        expect(anchor).toMatchObject({ href: 'blob:trace', download: filename });
        expect(documentRef.body.appendChild).toHaveBeenCalledWith(anchor);
        expect(click).toHaveBeenCalledOnce();
        expect(remove).toHaveBeenCalledOnce();
        expect(urlRef.revokeObjectURL).toHaveBeenCalledWith('blob:trace');
    });
});
