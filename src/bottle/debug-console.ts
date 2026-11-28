import { diagnostics } from '../dgds/hosts/browser-diagnostics.ts';
import type { BrowserLogEntry, BrowserLogSource } from '../dgds/hosts/browser-logger.ts';
import { formatLogArg } from '../dgds/scripting/log.ts';

const MAX_RENDERED_LOGS = 500;

export interface DebugConsoleHandle {
    readonly element: HTMLDivElement;
    syncBufferedLogs: () => void;
    destroy: () => void;
}

export const createDebugConsole = ({
    logSource,
    isDestroyed,
}: {
    logSource: BrowserLogSource | null;
    isDestroyed: () => boolean;
}): DebugConsoleHandle => {
    const consoleArea = document.createElement('div');
    consoleArea.className = 'debug-console';

    const renderedLogIds = new Set<number>();

    const appendLog = (entry: BrowserLogEntry): void => {
        if (isDestroyed() || !diagnostics.console || renderedLogIds.has(entry.id)) return;
        renderedLogIds.add(entry.id);
        const line = document.createElement('div');
        line.className = `debug-log-line debug-log-line--${entry.level}`;
        line.textContent = entry.message || entry.args.map(formatLogArg).join(' ');
        consoleArea.appendChild(line);
        while (consoleArea.childElementCount > MAX_RENDERED_LOGS) {
            consoleArea.firstElementChild?.remove();
            const oldestId = renderedLogIds.values().next().value;
            if (oldestId !== undefined) renderedLogIds.delete(oldestId);
        }
        consoleArea.scrollTop = consoleArea.scrollHeight;
    };

    const syncBufferedLogs = (): void => {
        if (!diagnostics.console || !logSource) return;
        const entries = MAX_RENDERED_LOGS > 0 ? logSource.getEntries().slice(-MAX_RENDERED_LOGS) : [];
        for (const entry of entries) {
            appendLog(entry);
        }
    };

    const unsubscribeLogs = logSource?.subscribe(appendLog) ?? null;
    const unsubscribeLogClear =
        logSource?.subscribeClear?.(() => {
            consoleArea.replaceChildren();
            renderedLogIds.clear();
        }) ?? null;

    syncBufferedLogs();

    return {
        element: consoleArea,
        syncBufferedLogs,
        destroy() {
            unsubscribeLogs?.();
            unsubscribeLogClear?.();
            renderedLogIds.clear();
        },
    };
};
