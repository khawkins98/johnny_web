import { traceFilename } from '../scripting/trace.ts';
import type { TraceRecorder } from '../scripting/trace.ts';

export interface DownloadTraceOptions {
    filename?: string;
    documentRef?: Document;
    urlRef?: typeof URL;
}

export interface PersistTraceOptions {
    traceId?: string | null;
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
    trace: Pick<TraceRecorder, 'toJSONLines'>,
    url = '/__dgds_trace',
    { traceId = null }: PersistTraceOptions = {},
): Promise<{ path: string }> => {
    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-ndjson',
            ...(traceId ? { 'x-dgds-trace-id': traceId } : {}),
        },
        body: trace.toJSONLines(),
    });
    if (!response.ok) throw new Error(`Trace save failed: ${response.status}`);
    return response.json() as Promise<{ path: string }>;
};
