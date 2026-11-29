import type { TraceSink } from './trace-event.ts';

interface TraceEventEntry {
    readonly sequence: number;
    readonly type: string;
    readonly [key: string]: unknown;
}

interface TraceRecorderOptions {
    pixelHashes?: boolean;
    /** Maximum events retained in the rolling buffer (default `50000`; non-finite falls back to `50000`; `0` drops all). */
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
    const capacity = Number.isFinite(maxEvents) ? Math.max(0, Math.floor(maxEvents)) : 50000;
    const ring: (TraceEventEntry | undefined)[] = [];
    let head = 0;
    let count = 0;
    let sequence = 0;
    let active = true;
    let dropped = 0;

    const resetBuffer = () => {
        ring.length = 0;
        head = 0;
        count = 0;
        sequence = 0;
        dropped = 0;
    };

    const append = (type: string, data: Record<string, unknown> = {}) => {
        const eventData: Record<string, unknown> = { ...data };
        if (Object.hasOwn(eventData, 'type')) {
            eventData.detailType = eventData.type;
            delete eventData.type;
        }
        const entry: TraceEventEntry = { sequence: sequence++, type, ...eventData };
        if (capacity === 0) {
            dropped++;
            return;
        }
        if (count < capacity) {
            ring[(head + count) % capacity] = entry;
            count++;
        } else {
            ring[head] = entry;
            head = (head + 1) % capacity;
            dropped++;
        }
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
            resetBuffer();
            active = true;
            append('session-start', info);
        },
        stopSession(info: Record<string, unknown> = {}) {
            if (active) append('session-stop', info);
            active = false;
        },
        clear() {
            resetBuffer();
        },
        snapshot: () => {
            const result: TraceEventEntry[] = new Array<TraceEventEntry>(count);
            for (let i = 0; i < count; i++) {
                result[i] = { ...ring[(head + i) % capacity]! };
            }
            return result;
        },
        toJSONLines: () => {
            if (count === 0) return '\n';
            const lines: string[] = new Array<string>(count);
            for (let i = 0; i < count; i++) {
                lines[i] = JSON.stringify(ring[(head + i) % capacity]);
            }
            return lines.join('\n') + '\n';
        },
    };
};
