import { traceFilename } from '../scripting/trace.ts';
import type { TraceRecorder } from '../scripting/trace.ts';

interface DownloadTraceOptions {
    filename?: string;
    documentRef?: Document;
    urlRef?: typeof URL;
}

interface PersistTraceOptions {
    traceId?: string | null;
    traceSeq?: number | null;
}

export const downloadJSONLines = (
    jsonLines: string,
    { filename = traceFilename(), documentRef = document, urlRef = URL }: DownloadTraceOptions = {},
): { filename: string } => {
    const blob = new Blob([jsonLines], { type: 'application/x-ndjson' });
    const objectUrl = urlRef.createObjectURL(blob);
    const anchor = documentRef.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = 'none';
    documentRef.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    urlRef.revokeObjectURL(objectUrl);
    return { filename };
};

export const persistTrace = async (
    trace: Pick<TraceRecorder, 'toJSONLines'> | string,
    url = '/__dgds_trace',
    { traceId = null, traceSeq = null }: PersistTraceOptions = {},
): Promise<{ path: string }> => {
    const body = typeof trace === 'string' ? trace : trace.toJSONLines();
    const headers: Record<string, string> = {
        'content-type': 'application/x-ndjson',
        ...(traceId ? { 'x-dgds-trace-id': traceId } : {}),
        ...(typeof traceSeq === 'number' && Number.isSafeInteger(traceSeq)
            ? { 'x-dgds-trace-seq': String(traceSeq) }
            : {}),
    };
    const response = await fetch(url, {
        method: 'POST',
        headers,
        body,
    });
    if (!response.ok) throw new Error(`Trace save failed: ${response.status}`);
    return response.json() as Promise<{ path: string }>;
};
