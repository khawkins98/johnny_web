import { describe, expect, it, vi } from 'vitest';
import { createUrlSyncService, type UrlSyncWindowLike } from '../url-sync.ts';

function createMockWindow(initialHref = 'https://example.org/johnny_web/', state: unknown = { keep: true }) {
    let url = new URL(initialHref);
    const listeners = new Set<() => void>();
    const replaceCalls: Array<{ data: unknown; url: string }> = [];

    const win: UrlSyncWindowLike = {
        location: {
            get href() {
                return url.href;
            },
            get pathname() {
                return url.pathname;
            },
            get search() {
                return url.search;
            },
            get hash() {
                return url.hash;
            },
            get origin() {
                return url.origin;
            },
        },
        history: {
            get state() {
                return state;
            },
            replaceState(data, _unused, nextUrl) {
                replaceCalls.push({ data, url: String(nextUrl ?? '') });
                url = new URL(String(nextUrl ?? ''), url.href);
            },
        },
        addEventListener(_type, listener) {
            listeners.add(listener);
        },
        removeEventListener(_type, listener) {
            listeners.delete(listener);
        },
    };

    return {
        win,
        replaceCalls,
        listenerCount: () => listeners.size,
        setHash: (hash: string) => {
            url.hash = hash;
        },
        emitHashChange: () => {
            for (const listener of [...listeners]) listener();
        },
    };
}

describe('UrlSyncService', () => {
    it('consumes ?reset while preserving remaining query params, hash, and history.state', () => {
        const mock = createMockWindow('https://example.org/app/?faithfulRng=on&reset=1&saver#stage=FISHING.ADS:3');
        const service = createUrlSyncService({ win: mock.win });

        expect(service.isResetRequested()).toBe(true);
        expect(mock.replaceCalls).toHaveLength(0);
        expect(service.consumeResetParam()).toBe(true);
        expect(service.isResetRequested()).toBe(false);
        expect(mock.replaceCalls).toEqual([
            {
                data: { keep: true },
                url: '/app/?faithfulRng=on&saver=#stage=FISHING.ADS:3',
            },
        ]);
        // Second call is a no-op.
        expect(service.consumeResetParam()).toBe(false);
        expect(mock.replaceCalls).toHaveLength(1);

        // Partial parameter names like ?preset=1 are ignored.
        const presetMock = createMockWindow('https://example.org/app/?preset=1');
        expect(createUrlSyncService({ win: presetMock.win }).consumeResetParam()).toBe(false);
        expect(presetMock.replaceCalls).toHaveLength(0);
    });

    it('detects and updates ?saver without clobbering other params or hash', () => {
        expect(
            createUrlSyncService({ win: createMockWindow('https://example.org/?saver').win }).isSaverRequested(),
        ).toBe(true);
        expect(
            createUrlSyncService({ win: createMockWindow('https://example.org/?saver=1').win }).isSaverRequested(),
        ).toBe(true);
        expect(
            createUrlSyncService({ win: createMockWindow('https://example.org/?saver=off').win }).isSaverRequested(),
        ).toBe(false);
        expect(
            createUrlSyncService({ win: createMockWindow('https://example.org/?saver=0').win }).isSaverRequested(),
        ).toBe(false);
        expect(
            createUrlSyncService({ win: createMockWindow('https://example.org/?saver=false').win }).isSaverRequested(),
        ).toBe(false);

        const mock = createMockWindow('https://example.org/app/?faithfulRng=on&saver#stage=FISHING.ADS:3');
        const service = createUrlSyncService({ win: mock.win });
        service.setSaverParam(true); // Already active -> no-op.
        expect(mock.replaceCalls).toHaveLength(0);

        service.setSaverParam(false);
        expect(mock.win.location.search).toBe('?faithfulRng=on');
        expect(mock.win.location.hash).toBe('#stage=FISHING.ADS:3');
        expect(mock.replaceCalls).toHaveLength(1);

        service.setSaverParam(false); // Already absent -> no-op.
        expect(mock.replaceCalls).toHaveLength(1);

        service.setSaverParam(true);
        expect(mock.win.location.search).toBe('?faithfulRng=on&saver=1');
        expect(mock.win.location.hash).toBe('#stage=FISHING.ADS:3');
    });

    it('normalizes and deduplicates #stage= hash writes via setStageHash and onStageHashChange', () => {
        const mock = createMockWindow('https://example.org/app/');
        const service = createUrlSyncService({ win: mock.win });

        service.setStageHash('stage=FISHING.ADS:3');
        expect(service.getStageHash()).toBe('#stage=FISHING.ADS:3');
        expect(mock.replaceCalls).toEqual([{ data: { keep: true }, url: '#stage=FISHING.ADS:3' }]);

        // Identical hash (with or without #) is deduplicated.
        service.onStageHashChange('#stage=FISHING.ADS:3');
        expect(mock.replaceCalls).toHaveLength(1);

        service.onStageHashChange('#stage=BUILDING.ADS:1');
        expect(service.getStageHash()).toBe('#stage=BUILDING.ADS:1');
        expect(mock.replaceCalls).toHaveLength(2);
    });

    it('subscribes to hashchange, suppresses own write echoes, resets suppression on external navigation, and cleans up', () => {
        const mock = createMockWindow('https://example.org/app/');
        const service = createUrlSyncService({ win: mock.win });
        const heard: string[] = [];

        const unsubscribe = service.subscribeStageHashChange((hash) => heard.push(hash));
        expect(mock.listenerCount()).toBe(1);

        // Echo matching lastWrittenHash is suppressed.
        service.setStageHash('#stage=FISHING.ADS:3');
        mock.emitHashChange();
        expect(heard).toEqual([]);

        // User edits hash to something else -> fires and resets lastWrittenHash.
        mock.setHash('#stage=VISITOR.ADS:4');
        mock.emitHashChange();
        expect(heard).toEqual(['#stage=VISITOR.ADS:4']);

        // Navigating back to the earlier hash fires now because user left it.
        mock.setHash('#stage=FISHING.ADS:3');
        mock.emitHashChange();
        expect(heard).toEqual(['#stage=VISITOR.ADS:4', '#stage=FISHING.ADS:3']);

        unsubscribe();
        expect(mock.listenerCount()).toBe(0);

        const second = vi.fn();
        service.subscribeStageHashChange(second);
        expect(mock.listenerCount()).toBe(1);
        service.destroy();
        expect(mock.listenerCount()).toBe(0);
        mock.setHash('#stage=MARY.ADS:1');
        mock.emitHashChange();
        expect(second).not.toHaveBeenCalled();
    });

    it('degrades gracefully when win is null or history.replaceState throws', () => {
        const ssr = createUrlSyncService({ win: null });
        expect(ssr.consumeResetParam()).toBe(false);
        expect(ssr.isSaverRequested()).toBe(false);
        expect(ssr.getStageHash()).toBe('');
        expect(() => ssr.setSaverParam(true)).not.toThrow();
        expect(() => ssr.setStageHash('#stage=FISHING.ADS:3')).not.toThrow();
        const unsub = ssr.subscribeStageHashChange(() => {});
        unsub();
        ssr.destroy();

        const sandboxed: UrlSyncWindowLike = {
            location: {
                href: 'https://example.org/?reset&saver',
                pathname: '/',
                search: '?reset&saver',
                hash: '',
            },
            history: {
                state: null,
                replaceState() {
                    throw new Error('SecurityError');
                },
            },
            addEventListener: () => {},
            removeEventListener: () => {},
        };
        const sandboxService = createUrlSyncService({ win: sandboxed });
        expect(() => sandboxService.consumeResetParam()).not.toThrow();
        expect(() => sandboxService.setSaverParam(false)).not.toThrow();
        expect(() => sandboxService.setStageHash('#stage=FISHING.ADS:3')).not.toThrow();
    });

    it('does not poison lastWrittenHash when replaceState throws transiently, allowing retry and external hashchange', () => {
        const mock = createMockWindow('https://example.org/app/#stage=ACTIVITY.ADS:5');
        let throwReplace = true;
        const originalReplaceState = mock.win.history.replaceState;
        const flakyWin: UrlSyncWindowLike = {
            location: mock.win.location,
            history: {
                get state() {
                    return mock.win.history.state;
                },
                replaceState(data, unused, nextUrl) {
                    if (throwReplace) throw new Error('SecurityError: replaceState blocked');
                    originalReplaceState.call(mock.win.history, data, unused, nextUrl);
                },
            },
            addEventListener: mock.win.addEventListener,
            removeEventListener: mock.win.removeEventListener,
        };

        const service = createUrlSyncService({ win: flakyWin });
        const heard: string[] = [];
        service.subscribeStageHashChange((hash) => heard.push(hash));

        // Transient failure leaves location.hash unchanged and does not poison lastWrittenHash.
        expect(() => service.setStageHash('#stage=NEW.ADS:1')).not.toThrow();
        expect(flakyWin.location.hash).toBe('#stage=ACTIVITY.ADS:5');

        // External hashchange to the target hash is NOT suppressed after the failed replaceState.
        mock.setHash('#stage=NEW.ADS:1');
        mock.emitHashChange();
        expect(heard).toEqual(['#stage=NEW.ADS:1']);

        // Reset location back to prior hash, restore replaceState, and retry the same target hash.
        mock.setHash('#stage=ACTIVITY.ADS:5');
        throwReplace = false;
        service.setStageHash('#stage=NEW.ADS:1');
        expect(flakyWin.location.hash).toBe('#stage=NEW.ADS:1');
        expect(mock.replaceCalls).toEqual([{ data: { keep: true }, url: '#stage=NEW.ADS:1' }]);

        // Subsequent echo for the now-persisted hash IS suppressed.
        mock.emitHashChange();
        expect(heard).toEqual(['#stage=NEW.ADS:1']);
    });

    it('treats isResetRequested, consumeResetParam, setSaverParam, and setStageHash as no-ops after destroy()', () => {
        const mock = createMockWindow('https://example.org/app/?reset=1&saver=1#stage=ACTIVITY.ADS:1');
        const service = createUrlSyncService({ win: mock.win });
        service.destroy();

        expect(service.isResetRequested()).toBe(false);
        expect(service.consumeResetParam()).toBe(false);
        service.setSaverParam(false);
        service.setStageHash('#stage=FISHING.ADS:2');
        expect(mock.replaceCalls).toEqual([]);
        expect(mock.win.location.hash).toBe('#stage=ACTIVITY.ADS:1');
        expect(mock.win.location.search).toBe('?reset=1&saver=1');
    });
});
