/**
 * loading-screen.ts — keeps the page covered until the title screen can appear whole.
 *
 * index.html draws the cover (#jc-loading) with inline styles, so it is on screen before
 * any stylesheet or script arrives. Without it the first paint shows the title screen's
 * markup unstyled (in development, where styles arrive with the scripts) and then the
 * painted cabinet, shelf and controls popping in one by one as the painted artwork
 * downloads.
 *
 * The cover lifts when all of these are done, or after MAX_WAIT_MS whatever happens, so a
 * stalled download can never leave the page blank:
 *   - the title-screen artwork has downloaded and decoded
 *   - the bundled fonts are ready
 *   - the app has shown the title screen or the "add the game files" card, or has gone
 *     straight to playing (a screensaver link has no title screen)
 */
import cabinet from './island-art/cabinet.webp';
import shelf from './island-art/shelf.webp';
import objects from './island-art/objects.webp';
import labels from './island-art/labels.webp';
import title from './island-art/title.webp';
import type { JohnnyUIState } from '../state/ui-events.ts';
import { ownerDoc, ownerWin } from './dom-context.ts';

const LOADING_ART: readonly string[] = Object.freeze([cabinet, shelf, objects, labels, title]);
const MAX_WAIT_MS = 10000;
const FADE_MS = 260;

const decode = (url: string, win: Window): Promise<void> =>
    new Promise((resolve) => {
        const ImageCtor =
            typeof (win as Window & typeof globalThis).Image === 'function'
                ? (win as Window & typeof globalThis).Image
                : typeof Image === 'function'
                  ? Image
                  : null;
        if (!ImageCtor) {
            resolve();
            return;
        }
        const image = new ImageCtor();
        image.onload = () =>
            image.decode
                ? image.decode().then(
                      () => resolve(),
                      () => resolve(),
                  )
                : resolve();
        image.onerror = () => resolve();
        image.src = url;
    });

/** Resolves once the title screen or the missing-data card is showing, or playback has begun. */
const screenShown = (
    doc: Document,
    win: Window,
    uiState?: JohnnyUIState,
): { promise: Promise<void>; cancel: () => void } => {
    let cleanup = (): void => {};
    const promise = new Promise<void>((resolve) => {
        const targets = [doc.getElementById('start-overlay'), doc.getElementById('data-error')].filter(
            (node): node is HTMLElement => Boolean(node),
        );
        const domShown = (): boolean => targets.some((node) => node.classList.contains('visible'));
        const stateShown = (): boolean => {
            const state = uiState?.getState();
            return Boolean(state && (state.playing || state.overlay !== 'none'));
        };
        if (!targets.length || domShown() || stateShown()) {
            resolve();
            return;
        }
        let unsubscribe: (() => void) | null = null;
        let observer: MutationObserver | null = null;
        cleanup = (): void => {
            unsubscribe?.();
            unsubscribe = null;
            observer?.disconnect();
            observer = null;
        };
        const done = (): void => {
            cleanup();
            resolve();
        };
        const MutationObserverCtor =
            typeof (win as Window & typeof globalThis).MutationObserver === 'function'
                ? (win as Window & typeof globalThis).MutationObserver
                : typeof MutationObserver === 'function'
                  ? MutationObserver
                  : null;
        if (uiState) {
            unsubscribe = uiState.subscribe((state) => {
                if (state.playing || state.overlay !== 'none') done();
            });
        } else if (MutationObserverCtor) {
            observer = new MutationObserverCtor(() => {
                if (domShown()) done();
            });
            for (const target of targets) {
                observer.observe(target, { attributes: true, attributeFilter: ['class'] });
            }
        }
    });
    return { promise, cancel: cleanup };
};

/** Start watching. Returns a promise that resolves when the cover has gone. */
export function runLoadingScreen({
    doc = document,
    art = LOADING_ART,
    maxWait = MAX_WAIT_MS,
    uiState,
}: {
    doc?: Document;
    art?: readonly string[];
    maxWait?: number;
    uiState?: JohnnyUIState;
} = {}): Promise<void> {
    const resolvedDoc = ownerDoc(doc);
    const win = ownerWin(resolvedDoc);
    const cover = resolvedDoc.getElementById('jc-loading');
    if (!cover) return Promise.resolve();
    const bar = cover.querySelector<HTMLElement>('.jc-loading-bar');
    const screen = screenShown(resolvedDoc, win, uiState);
    const steps: Promise<unknown>[] = [
        ...art.map((url) => decode(url, win)),
        resolvedDoc.fonts?.ready ? Promise.resolve(resolvedDoc.fonts.ready).catch(() => {}) : Promise.resolve(),
        screen.promise,
    ];
    let done = 0;
    const report = (): void => {
        done++;
        const percent = Math.round((done / steps.length) * 100);
        bar?.style.setProperty('--jc-loading-progress', `${percent}%`);
        bar?.setAttribute('aria-valuenow', String(percent));
    };
    for (const step of steps) step.then(report);

    return new Promise((resolve) => {
        let lifted = false;
        let cap = 0;
        const lift = (): void => {
            if (lifted) return;
            lifted = true;
            win.clearTimeout(cap);
            screen.cancel();
            cover.classList.add('is-done');
            win.setTimeout(() => {
                cover.remove();
                resolve();
            }, FADE_MS);
        };
        cap = win.setTimeout(lift, maxWait);
        // One more frame after the last step, so the title screen has been laid out and painted.
        Promise.all(steps).then(() =>
            typeof win.requestAnimationFrame === 'function'
                ? win.requestAnimationFrame(() => win.requestAnimationFrame(lift))
                : lift(),
        );
    });
}
