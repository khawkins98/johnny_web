import {
    islandLayout,
    shelfTopFor,
    titleScale,
    halfStepScale,
    deviceStepScale,
    isDeviceSharp,
    deviceSnapOffset,
    prefersDeviceStep,
    RESAMPLE_MIN_DEVICE_PIXELS,
} from '../island-layout.ts';
import type { ScaleMode } from '../../state/preferences-store.ts';
import type { JohnnyUIState } from '../../state/ui-events.ts';
import { ownerDoc, ownerWin } from '../dom-context.ts';

interface ViewportScalingOptions {
    crtActive?: boolean;
    requestResample?: (wanted: boolean) => void;
    doc?: Document;
    win?: Window;
}

interface ViewportScalerOptions {
    getScaleMode: () => ScaleMode;
    uiState: JohnnyUIState;
    doc?: Document;
    win?: Window;
}

interface ViewportScalerHandle {
    applyLayout: (mode?: ScaleMode) => void;
    setCrtActive: (active: boolean) => void;
    setResampleHandler: (handler: (wanted: boolean) => void) => void;
    syncOverlayState: () => void;
    refreshLayout: () => void;
    destroy: () => void;
}

/** Top of an element where it rests, ignoring any vertical slide still in progress. */
export function restingTop(element: Element): number {
    const top = element.getBoundingClientRect().top;
    const shift = /^matrix\((?:[^,]+,){5}\s*([^)]+)\)$/.exec(
        ownerWin(element).getComputedStyle(element).transform || '',
    )?.[1];
    return top - (Number(shift) || 0);
}

export function applyScaling(mode: string, fullView: boolean, options: ViewportScalingOptions = {}): void {
    const { crtActive = false, requestResample = () => {}, doc, win } = options;
    const resolvedDoc = ownerDoc(doc);
    const resolvedWin = win ?? ownerWin(resolvedDoc);
    const root = resolvedDoc.getElementById('root');
    if (!root) return;

    const width = 640;
    const height = 480;
    const dpr = resolvedWin.devicePixelRatio || 1;
    let automatic = mode === 'auto';
    let smoothScale = 0; // Uniform scale of a picture the browser would otherwise filter smoothly.
    // TV-off and Full view choose the size themselves, whatever size is saved for the cabinet,
    // so they are as free as Automatic to resample evenly.
    if (resolvedDoc.getElementById('enhanced-hud')?.classList.contains('is-hidden')) {
        mode = 'half-step';
        automatic = true;
    }
    if (fullView) {
        mode = 'freeform';
        automatic = true;
    }
    const splash = Boolean(resolvedDoc.getElementById('start-overlay')?.classList.contains('visible'));
    const deck = splash
        ? resolvedDoc.getElementById('start-actions')
        : resolvedDoc.body?.classList.contains('jc-deck-visible')
          ? resolvedDoc.getElementById('jc-deck')
          : null;
    const cabinet = splash
        ? resolvedDoc.getElementById('start-cabinet')
        : deck
          ? resolvedDoc.getElementById('jc-cabinet')
          : null;
    // A receded shelf slides and peeks with a transform; the cabinet follows the mode, not the motion.
    const receded = !splash && Boolean(resolvedDoc.body?.classList.contains('jc-shelf-receded'));
    const deckTop = deck ? shelfTopFor(resolvedWin.innerHeight, restingTop(deck), receded) : 0;
    if (deck) resolvedDoc.body?.style.setProperty('--jc-deck-top', `${deckTop}px`);
    const bottom = deck ? resolvedWin.innerHeight - deckTop + 12 : 0;
    const titleCanvas = splash ? (resolvedDoc.getElementById('start-title-picture') as HTMLCanvasElement | null) : null;
    const minimumPicture = titleCanvas ? { width: titleCanvas.width * 0.5, height: titleCanvas.height * 0.5 } : null;
    const layout = cabinet
        ? islandLayout(resolvedWin.innerWidth, resolvedWin.innerHeight, deckTop + (splash ? 12 : 0), minimumPicture)
        : null;
    if (layout) {
        const hud = splash ? resolvedDoc.body : resolvedDoc.getElementById('enhanced-hud');
        for (const key of ['left', 'top', 'width', 'height'] as const) {
            hud?.style.setProperty(`--cabinet-${key}`, `${layout[key]}px`);
        }
    }
    const vw = Math.max(1, layout?.picture.width ?? resolvedWin.innerWidth);
    const vh = Math.max(1, layout?.picture.height ?? resolvedWin.innerHeight - bottom);
    // Automatic: a CRT look reconstructs the picture at any size, so fill the opening. Without one,
    // take the whole-device-pixel step when it is nearly as large; otherwise fit smoothly at 4:3.
    if (mode === 'auto') {
        mode = crtActive ? 'stretch' : prefersDeviceStep(vw, vh, dpr, width, height) ? 'integer' : 'freeform';
    }
    const centerX = layout ? layout.picture.left + vw / 2 : vw / 2;
    const centerY = layout ? layout.picture.top + vh / 2 : vh / 2;

    // A source-pixel title canvas avoids baking one fractional scale into another.
    if (splash && layout) {
        const title = resolvedDoc.getElementById('start-title-picture') as HTMLCanvasElement | null;
        if (title?.width && title?.height) {
            const chosen = titleScale(vw, vh, title.width, title.height);
            title.style.width = `${title.width * chosen}px`;
            title.style.height = `${title.height * chosen}px`;
            const titleTarget = title.closest('button') || title;
            titleTarget.style.left = `${centerX - (title.width * chosen) / 2}px`;
            titleTarget.style.top = `${centerY - (title.height * chosen) / 2}px`;
            title.dataset.scale = String(chosen);
        }
        mode = 'freeform';
    }

    // Reset basics
    root.style.transform = 'none';
    root.style.width = '640px';
    root.style.height = '480px';
    root.style.top = deck ? `${centerY}px` : '50%';
    root.style.left = deck ? `${centerX}px` : '50%';
    root.style.marginTop = '-240px';
    root.style.marginLeft = '-320px';
    root.style.imageRendering = 'auto';

    Array.from(root.getElementsByTagName('canvas')).forEach((c) => {
        c.style.imageRendering = 'auto';
        c.style.width = '640px';
        c.style.height = '480px';
    });

    if (mode === 'native' || mode === 'integer' || mode === 'half-step') {
        const fit = Math.min(vw / width, vh / height);
        let scale: number;
        if (mode === 'native') {
            // Keep the native picture within the physical cabinet on small windows.
            scale = layout ? Math.min(1, fit) : 1;
            if (layout) root.style.transform = `scale(${scale})`;
        } else {
            // Integer counts device pixels, so DPR 2 gains a clean 1.5× stop and DPR 1.25 avoids uneven blocks.
            scale =
                mode === 'half-step'
                    ? fit < 0.5
                        ? fit
                        : halfStepScale(vw, vh, width, height)
                    : deviceStepScale(vw, vh, dpr, width, height);
            root.style.transform = `scale(${scale})`;
        }
        // Nearest-neighbour is only even at whole device multiples; other sizes stay smooth.
        if (isDeviceSharp(scale, dpr)) {
            // Native at one device pixel per source pixel needs no filter, only whole-pixel placement.
            if (mode !== 'native' || dpr > 1) {
                root.style.imageRendering = 'pixelated';
                Array.from(root.getElementsByTagName('canvas')).forEach((c) => {
                    c.style.imageRendering = 'pixelated';
                });
            }
            root.style.marginLeft = `${-320 + deviceSnapOffset(centerX - 320 * scale, dpr)}px`;
            root.style.marginTop = `${-240 + deviceSnapOffset(centerY - 240 * scale, dpr)}px`;
        } else smoothScale = scale;
    } else if (mode === 'freeform') {
        const scale = Math.min(vw / width, vh / height);
        root.style.transform = `scale(${scale})`;
        smoothScale = scale;
    } else if (mode === 'stretch') {
        root.style.width = deck ? `${vw}px` : '100vw';
        root.style.height = deck ? `${vh}px` : '100vh';
        root.style.top = layout ? `${layout.picture.top}px` : '0';
        root.style.left = layout ? `${layout.picture.left}px` : '0';
        root.style.marginTop = '0';
        root.style.marginLeft = '0';
        Array.from(root.getElementsByTagName('canvas')).forEach((c) => {
            c.style.width = '100%';
            c.style.height = '100%';
        });
    }
    // With enough device pixels per source pixel, even GPU resampling beats the browser's blur.
    // Smaller pictures gain nothing from it, so they keep the browser's fit and no GPU canvas.
    // An explicitly chosen cabinet size is left exactly as the browser draws it.
    requestResample(automatic && !crtActive && !splash && smoothScale * dpr >= RESAMPLE_MIN_DEVICE_PIXELS);
}

export function createViewportScaler({ getScaleMode, uiState, doc, win }: ViewportScalerOptions): ViewportScalerHandle {
    const resolvedDoc = ownerDoc(doc);
    const resolvedWin = win ?? ownerWin(resolvedDoc);
    // Whether a CRT look is running; Automatic sizing depends on it (see applyScaling).
    let crtActive = false;
    // Asks the picture compositor for even GPU resampling when Automatic sizing has no clean step.
    let resampleHandler: (wanted: boolean) => void = () => {};
    let destroyed = false;
    let activeMediaQuery: MediaQueryList | null = null;
    let activeMediaListener: (() => void) | null = null;

    const syncOverlayState = (): void => {
        if (destroyed) return;
        if (resolvedDoc.getElementById('data-error')?.classList.contains('visible')) {
            uiState.setOverlay('data-error');
        } else if (resolvedDoc.getElementById('start-overlay')?.classList.contains('visible')) {
            uiState.setOverlay('title');
        } else {
            uiState.setOverlay('none');
        }
    };

    const applyLayout = (mode: ScaleMode = getScaleMode()): void => {
        if (destroyed) return;
        applyScaling(mode, uiState.getState().fullView, {
            crtActive,
            requestResample: (wanted) => resampleHandler(wanted),
            doc: resolvedDoc,
            win: resolvedWin,
        });
    };

    const onResize = (): void => {
        applyLayout();
    };
    resolvedWin.addEventListener('resize', onResize);

    // Moving to a display with another pixel ratio changes the clean steps without a resize.
    const watchPixelRatio = (): void => {
        if (destroyed) return;
        if (activeMediaQuery && activeMediaListener) {
            activeMediaQuery.removeEventListener?.('change', activeMediaListener);
        }
        const query = resolvedWin.matchMedia?.(`(resolution: ${resolvedWin.devicePixelRatio || 1}dppx)`) ?? null;
        if (!query?.addEventListener) {
            activeMediaQuery = null;
            activeMediaListener = null;
            return;
        }
        const onChange = (): void => {
            if (destroyed) return;
            applyLayout();
            watchPixelRatio();
        };
        activeMediaQuery = query;
        activeMediaListener = onChange;
        query.addEventListener('change', onChange, { once: true });
    };
    watchPixelRatio();

    const unsubscribeFullView = uiState.on('fullView', () => applyLayout());

    return {
        applyLayout,
        setCrtActive: (active) => {
            crtActive = active;
        },
        setResampleHandler: (handler) => {
            resampleHandler = handler;
        },
        syncOverlayState,
        refreshLayout: () => {
            syncOverlayState();
            applyLayout();
        },
        destroy: () => {
            if (destroyed) return;
            destroyed = true;
            resolvedWin.removeEventListener('resize', onResize);
            if (activeMediaQuery && activeMediaListener) {
                activeMediaQuery.removeEventListener?.('change', activeMediaListener);
            }
            activeMediaQuery = null;
            activeMediaListener = null;
            unsubscribeFullView();
            resampleHandler = () => {};
        },
    };
}
