type StageHashChangeHandler = (hash: string) => void;

interface UrlSyncLocationLike {
    readonly href: string;
    readonly pathname: string;
    readonly search: string;
    readonly hash: string;
    readonly origin?: string;
}

interface UrlSyncHistoryLike {
    readonly state: unknown;
    replaceState(data: unknown, unused: string, url?: string | URL | null): void;
}

export interface UrlSyncWindowLike {
    readonly location: UrlSyncLocationLike;
    readonly history: UrlSyncHistoryLike;
    addEventListener(type: 'hashchange', listener: (event?: HashChangeEvent) => void): void;
    removeEventListener(type: 'hashchange', listener: (event?: HashChangeEvent) => void): void;
}

export interface UrlSyncService {
    isResetRequested(): boolean;
    consumeResetParam(): boolean;
    isSaverRequested(): boolean;
    setSaverParam(enabled: boolean): void;
    getStageHash(): string;
    setStageHash(hash: string): void;
    readonly onStageHashChange: StageHashChangeHandler;
    subscribeStageHashChange(listener: (hash: string) => void): () => void;
    destroy(): void;
}

export const SAVER_PARAM = 'saver';
const RESET_PARAM = 'reset';
const OFF_VALUES = new Set(['0', 'off', 'false']);

const parseWindowUrl = (win: UrlSyncWindowLike): URL | null => {
    try {
        return new URL(win.location.href, 'http://localhost');
    } catch {
        return null;
    }
};

export function createUrlSyncService({
    win = typeof window !== 'undefined' ? window : null,
}: {
    win?: UrlSyncWindowLike | null;
} = {}): UrlSyncService {
    let lastWrittenHash: string | null = null;
    let destroyed = false;
    let listening = false;
    const hashListeners = new Set<(hash: string) => void>();

    const onHashChange = (event?: HashChangeEvent): void => {
        if (!win) return;
        // Playback may have replaced the address since the browser queued this navigation.
        const currentHash = event?.newURL ? new URL(event.newURL, win.location.href).hash : win.location.hash;
        if (currentHash === lastWrittenHash) return;
        lastWrittenHash = null;
        for (const listener of [...hashListeners]) {
            listener(currentHash);
        }
    };

    const ensureHashListener = (): void => {
        if (!win || destroyed || listening || hashListeners.size === 0) return;
        win.addEventListener('hashchange', onHashChange);
        listening = true;
    };

    const dropHashListenerIfUnused = (): void => {
        if (!win || !listening || hashListeners.size > 0) return;
        win.removeEventListener('hashchange', onHashChange);
        listening = false;
    };

    const replaceRelativeUrl = (url: URL): void => {
        if (!win) return;
        try {
            win.history.replaceState(win.history.state, '', `${url.pathname}${url.search}${url.hash}`);
        } catch {
            // A sandboxed or locked-down page may refuse history mutation.
        }
    };

    const isResetRequested = (): boolean => {
        if (destroyed || !win) return false;
        const url = parseWindowUrl(win);
        return Boolean(url?.searchParams.has(RESET_PARAM));
    };

    const consumeResetParam = (): boolean => {
        if (destroyed || !win) return false;
        const url = parseWindowUrl(win);
        if (!url || !url.searchParams.has(RESET_PARAM)) return false;
        url.searchParams.delete(RESET_PARAM);
        replaceRelativeUrl(url);
        return true;
    };

    const isSaverRequested = (): boolean => {
        if (!win) return false;
        try {
            const value = new URLSearchParams(win.location.search ?? '').get(SAVER_PARAM);
            return value !== null && !OFF_VALUES.has(value.toLowerCase());
        } catch {
            return false;
        }
    };

    const setSaverParam = (enabled: boolean): void => {
        if (destroyed || !win) return;
        const url = parseWindowUrl(win);
        if (!url) return;
        const current = url.searchParams.get(SAVER_PARAM);
        const currentlyEnabled = current !== null && !OFF_VALUES.has(current.toLowerCase());
        if (enabled) {
            if (currentlyEnabled) return;
            url.searchParams.set(SAVER_PARAM, '1');
            replaceRelativeUrl(url);
            return;
        }
        if (!url.searchParams.has(SAVER_PARAM)) return;
        url.searchParams.delete(SAVER_PARAM);
        replaceRelativeUrl(url);
    };

    const getStageHash = (): string => win?.location.hash ?? '';

    const setStageHash = (hash: string): void => {
        if (destroyed || !hash) return;
        const normalized = hash.startsWith('#') ? hash : `#${hash}`;
        if (!win) {
            lastWrittenHash = normalized;
            return;
        }
        if (normalized === lastWrittenHash || normalized === win.location.hash) {
            lastWrittenHash = normalized;
            return;
        }
        try {
            win.history.replaceState(win.history.state, '', normalized);
            lastWrittenHash = normalized;
        } catch {
            // A sandboxed page may refuse; keep playback unaffected.
        }
    };

    const subscribeStageHashChange = (listener: (hash: string) => void): (() => void) => {
        if (destroyed) return () => {};
        hashListeners.add(listener);
        ensureHashListener();
        return () => {
            hashListeners.delete(listener);
            dropHashListenerIfUnused();
        };
    };

    const destroy = (): void => {
        destroyed = true;
        hashListeners.clear();
        if (win && listening) {
            win.removeEventListener('hashchange', onHashChange);
            listening = false;
        }
        lastWrittenHash = null;
    };

    return {
        isResetRequested,
        consumeResetParam,
        isSaverRequested,
        setSaverParam,
        getStageHash,
        setStageHash,
        onStageHashChange: setStageHash,
        subscribeStageHashChange,
        destroy,
    };
}
