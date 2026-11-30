// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJohnnyUIState } from '../../state/ui-events.ts';
import { runLoadingScreen } from '../loading-screen.ts';

const page = () => {
    document.body.innerHTML = `
        <div id="jc-loading"><div class="jc-loading-bar" role="progressbar" aria-valuenow="0"></div></div>
        <div id="start-overlay"></div><div id="data-error"></div>`;
    return document.getElementById('jc-loading')!;
};

describe('loading screen', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('stays up until the title screen is shown, then fades and removes itself', async () => {
        const cover = page();
        const uiState = createJohnnyUIState();
        const gone = runLoadingScreen({ art: [], uiState });
        await vi.advanceTimersByTimeAsync(500);
        expect(cover.isConnected).toBe(true);
        expect(cover.classList.contains('is-done')).toBe(false);

        uiState.setOverlay('title');
        await vi.advanceTimersByTimeAsync(100);
        expect(cover.classList.contains('is-done')).toBe(true);
        expect(cover.querySelector('.jc-loading-bar')!.getAttribute('aria-valuenow')).toBe('100');
        await vi.advanceTimersByTimeAsync(400);
        await gone;
        expect(document.getElementById('jc-loading')).toBeNull();
    });

    it('lifts for the missing-data card too', async () => {
        const cover = page();
        const uiState = createJohnnyUIState();
        runLoadingScreen({ art: [], uiState });
        uiState.setOverlay('data-error');
        await vi.advanceTimersByTimeAsync(100);
        expect(cover.classList.contains('is-done')).toBe(true);
    });

    it('lifts immediately when an overlay is already visible in the DOM at init', async () => {
        const cover = page();
        document.getElementById('start-overlay')!.classList.add('visible');
        runLoadingScreen({ art: [] });
        await vi.advanceTimersByTimeAsync(100);
        expect(cover.classList.contains('is-done')).toBe(true);
    });

    it('lifts when playback begins with no title screen, as a screensaver link does', async () => {
        const cover = page();
        const uiState = createJohnnyUIState();
        runLoadingScreen({ art: [], uiState });
        await vi.advanceTimersByTimeAsync(500);
        expect(cover.classList.contains('is-done')).toBe(false);
        uiState.setPlaying(true);
        await vi.advanceTimersByTimeAsync(100);
        expect(cover.classList.contains('is-done')).toBe(true);
    });

    it('never waits past its limit, whatever is still loading', async () => {
        const cover = page();
        // A picture that never arrives, and no screen shown.
        runLoadingScreen({ art: ['never.png'], maxWait: 3000 });
        await vi.advanceTimersByTimeAsync(2900);
        expect(cover.classList.contains('is-done')).toBe(false);
        await vi.advanceTimersByTimeAsync(600);
        expect(document.getElementById('jc-loading')).toBeNull();
    });

    it('does nothing on a page without the cover', async () => {
        document.body.innerHTML = '';
        await expect(runLoadingScreen({ art: [] })).resolves.toBeUndefined();
    });

    it('lifts promptly via MutationObserver when uiState is omitted and unsubscribes uiState if maxWait expires', async () => {
        const cover = page();
        runLoadingScreen({ art: [], maxWait: 5000 });
        await vi.advanceTimersByTimeAsync(100);
        expect(cover.classList.contains('is-done')).toBe(false);
        document.getElementById('start-overlay')!.classList.add('visible');
        await vi.advanceTimersByTimeAsync(100);
        expect(cover.classList.contains('is-done')).toBe(true);
        await vi.advanceTimersByTimeAsync(400);
        expect(document.getElementById('jc-loading')).toBeNull();

        const cover2 = page();
        const uiState = createJohnnyUIState();
        const unsubscribe = vi.fn();
        const subscribe = vi.spyOn(uiState, 'subscribe').mockImplementation(() => unsubscribe);
        const timeoutRun = runLoadingScreen({ art: [], maxWait: 100, uiState });
        await vi.advanceTimersByTimeAsync(500);
        await expect(timeoutRun).resolves.toBeUndefined();
        expect(cover2.isConnected).toBe(false);
        expect(subscribe).toHaveBeenCalledOnce();
        expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it('preloads only the 5 WebP UI art assets by default and no secondary map art', async () => {
        page();
        const uiState = createJohnnyUIState();
        const requestedUrls: string[] = [];
        class FakeImage {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            decode(): Promise<void> {
                return Promise.resolve();
            }
            set src(value: string) {
                requestedUrls.push(value);
                queueMicrotask(() => this.onload?.());
            }
        }
        vi.stubGlobal('Image', FakeImage);
        try {
            const gone = runLoadingScreen({ uiState });
            uiState.setOverlay('title');
            await vi.advanceTimersByTimeAsync(400);
            await gone;
        } finally {
            vi.unstubAllGlobals();
        }
        expect(requestedUrls).toHaveLength(5);
        expect(requestedUrls.every((url) => url.endsWith('.webp'))).toBe(true);
        expect(requestedUrls.some((url) => url.endsWith('.png') || url.includes('island-map-art'))).toBe(false);
        for (const name of ['cabinet', 'shelf', 'objects', 'labels', 'title']) {
            expect(requestedUrls.some((url) => url.includes(name))).toBe(true);
        }
        expect(document.getElementById('jc-loading')).toBeNull();
    });
});
