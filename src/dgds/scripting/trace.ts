import type { TraceSink } from './trace-event.ts';

export interface TraceEventEntry {
    readonly sequence: number;
    readonly type: string;
    readonly [key: string]: unknown;
}

export interface TraceRecorderOptions {
    pixelHashes?: boolean;
    maxEvents?: number;
}

export interface TraceRecorder extends TraceSink {
    readonly pixelHashes: boolean;
    readonly active: boolean;
    readonly dropped: number;
    record: (type: string, data?: Record<string, unknown>) => void;
    startSession: (info: Record<string, unknown>) => void;
    stopSession: (info?: Record<string, unknown>) => void;
    clear: () => void;
    snapshot: () => TraceEventEntry[];
    toJSONLines: () => string;
}

export const traceFilename = (now = new Date()): string => `dgds-${now.toISOString()}.jsonl`;

export const createTraceRecorder = ({
    pixelHashes = false,
    maxEvents = 50000,
}: TraceRecorderOptions = {}): TraceRecorder => {
    const events: TraceEventEntry[] = [];
    let sequence = 0;
    let active = true;
    let dropped = 0;

    const append = (type: string, data: Record<string, unknown> = {}) => {
        if (events.length >= maxEvents) {
            events.shift();
            dropped++;
        }
        const eventData: Record<string, unknown> = { ...data };
        if (Object.hasOwn(eventData, 'type')) {
            eventData.detailType = eventData.type;
            delete eventData.type;
        }
        events.push({ sequence: sequence++, type, ...eventData });
    };

    return {
        pixelHashes,
        get active() {
            return active;
        },
        get dropped() {
            return dropped;
        },
        record(type: string, data: Record<string, unknown> = {}) {
            if (active) append(type, data);
        },
        startSession(info: Record<string, unknown>) {
            events.length = 0;
            sequence = 0;
            dropped = 0;
            active = true;
            append('session-start', info);
        },
        stopSession(info: Record<string, unknown> = {}) {
            if (active) append('session-stop', info);
            active = false;
        },
        clear() {
            events.length = 0;
            sequence = 0;
            dropped = 0;
        },
        snapshot: () => events.map((event) => ({ ...event })),
        toJSONLines: () => events.map((event) => JSON.stringify(event)).join('\n') + '\n',
    };
};
