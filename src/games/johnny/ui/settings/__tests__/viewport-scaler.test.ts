// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJohnnyUIState } from '../../../state/ui-events.ts';
import type { ScaleMode } from '../../../state/preferences-store.ts';
import { applyScaling, createViewportScaler, restingTop } from '../viewport-scaler.ts';

describe('viewport-scaler', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        document.body.className = '';
        document.body.removeAttribute('style');
        vi.stubGlobal('innerWidth', 1000);
        vi.stubGlobal('innerHeight', 750);
        vi.stubGlobal('devicePixelRatio', 1);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
        document.body.className = '';
        document.body.removeAttribute('style');
    });

    it('returns safely without throwing when #root is absent', () => {
        const uiState = createJohnnyUIState();
        const scaler = createViewportScaler({ getScaleMode: () => 'auto', uiState });
        expect(() => applyScaling('auto', false)).not.toThrow();
        expect(() => scaler.applyLayout()).not.toThrow();
        expect(() => scaler.refreshLayout()).not.toThrow();
        scaler.destroy();
    });

    it('isolates crtActive and requestResample state across scaler instances', () => {
        document.body.innerHTML = '<div id="root"><canvas width="640" height="480"></canvas></div>';
        vi.stubGlobal('innerWidth', 1900);
        vi.stubGlobal('innerHeight', 1300);

        const uiStateA = createJohnnyUIState();
        const uiStateB = createJohnnyUIState();
        const resampleA = vi.fn();
        const resampleB = vi.fn();

        const scalerA = createViewportScaler({ getScaleMode: () => 'auto', uiState: uiStateA });
        const scalerB = createViewportScaler({ getScaleMode: () => 'auto', uiState: uiStateB });
        scalerA.setResampleHandler(resampleA);
        scalerB.setResampleHandler(resampleB);

        scalerA.setCrtActive(true);
        scalerB.setCrtActive(false);

        scalerA.applyLayout();
        expect(document.getElementById('root')!.style.width).toBe('100vw');
        expect(resampleA).toHaveBeenLastCalledWith(false);
        expect(resampleB).not.toHaveBeenCalled();

        scalerB.applyLayout();
        expect(document.getElementById('root')!.style.width).toBe('640px');
        expect(resampleB).toHaveBeenLastCalledWith(true);

        scalerA.destroy();
        scalerB.destroy();
    });

    it('handles all five scaling modes and resets canvas imageRendering on non-sharp modes', () => {
        document.body.innerHTML =
            '<div id="root"><canvas id="c1"></canvas><canvas id="c2"></canvas></div><section id="enhanced-hud"></section>';
        const root = document.getElementById('root')!;
        const canvases = Array.from(root.getElementsByTagName('canvas'));

        applyScaling('integer', false);
        expect(root.style.transform).toBe('scale(1)');
        expect(root.style.imageRendering).toBe('pixelated');
        for (const c of canvases) expect(c.style.imageRendering).toBe('pixelated');

        for (const mode of ['native', 'freeform', 'stretch'] as const) {
            applyScaling('integer', false);
            applyScaling(mode, false);
            expect(root.style.imageRendering).toBe('auto');
            for (const c of canvases) expect(c.style.imageRendering).toBe('auto');
        }

        expect(root.style.width).toBe('100vw');
        expect(root.style.height).toBe('100vh');
        expect(root.style.marginTop).toBe('0px');
        expect(root.style.marginLeft).toBe('0px');
        for (const c of canvases) {
            expect(c.style.width).toBe('100%');
            expect(c.style.height).toBe('100%');
        }
    });

    it('switches auto mode between stretch (CRT active), integer, and freeform with resample threshold', () => {
        document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
        const root = document.getElementById('root')!;
        const requestResample = vi.fn();

        // CRT active -> stretch, no resampling
        applyScaling('auto', false, { crtActive: true, requestResample });
        expect(root.style.width).toBe('100vw');
        expect(requestResample).toHaveBeenLastCalledWith(false);

        // DPR 2 at 1000x750 -> prefersDeviceStep chooses integer 1.5x, sharp, no resampling
        vi.stubGlobal('devicePixelRatio', 2);
        applyScaling('auto', false, { crtActive: false, requestResample });
        expect(root.style.transform).toBe('scale(1.5)');
        expect(root.style.imageRendering).toBe('pixelated');
        expect(requestResample).toHaveBeenLastCalledWith(false);

        // DPR 1 at 1900x1300 -> freeform fit >= 2.0 device px/source px -> resample true
        vi.stubGlobal('devicePixelRatio', 1);
        vi.stubGlobal('innerWidth', 1900);
        vi.stubGlobal('innerHeight', 1300);
        applyScaling('auto', false, { crtActive: false, requestResample });
        expect(root.style.width).toBe('640px');
        expect(requestResample).toHaveBeenLastCalledWith(true);
    });

    it('overrides saved mode in TV-off and fullView without mutating preference state', () => {
        document.body.innerHTML =
            '<div id="root"><canvas></canvas></div><section id="enhanced-hud" class="is-hidden"></section>';
        const root = document.getElementById('root')!;
        const requestResample = vi.fn();

        vi.stubGlobal('innerWidth', 1940);
        vi.stubGlobal('innerHeight', 1200);
        applyScaling('native', false, { requestResample });
        expect(root.style.transform).toBe('scale(2.5)');
        expect(root.style.left).toBe('50%');
        expect(root.style.top).toBe('50%');
        expect(requestResample).toHaveBeenLastCalledWith(true);

        applyScaling('native', true, { requestResample });
        expect(root.style.transform).toBe(`scale(${1200 / 480})`);
        expect(requestResample).toHaveBeenLastCalledWith(true);
    });

    it('lays out splash title canvas at half-step scale and forces freeform root', () => {
        document.body.innerHTML = [
            '<div id="root"><canvas></canvas></div>',
            '<div id="start-overlay" class="visible">',
            '  <div id="start-cabinet"></div>',
            '  <div id="start-actions"></div>',
            '  <button id="start-picture-btn"><canvas id="start-title-picture" width="320" height="200"></canvas></button>',
            '</div>',
        ].join('');
        vi.stubGlobal('innerWidth', 1680);
        vi.stubGlobal('innerHeight', 1000);
        const actions = document.getElementById('start-actions')!;
        vi.spyOn(actions, 'getBoundingClientRect').mockReturnValue({ top: 820 } as DOMRect);

        const requestResample = vi.fn();
        applyScaling('integer', false, { requestResample });

        const title = document.getElementById('start-title-picture') as HTMLCanvasElement;
        expect(Number(title.dataset.scale)).toBeGreaterThan(0);
        expect(title.style.width).toBe(`${320 * Number(title.dataset.scale)}px`);
        expect(document.body.style.getPropertyValue('--cabinet-width')).not.toBe('');
        expect(requestResample).toHaveBeenLastCalledWith(false);
    });

    it('subtracts sliding transform in restingTop and ignores peeking transform when shelf is receded', () => {
        document.body.innerHTML =
            '<div id="root"><canvas></canvas></div><section id="enhanced-hud"><div id="jc-cabinet"></div><nav id="jc-deck"></nav></section>';
        document.body.classList.add('jc-deck-visible', 'jc-shelf-receded');
        vi.stubGlobal('innerWidth', 1440);
        vi.stubGlobal('innerHeight', 1000);
        const deck = document.getElementById('jc-deck')!;
        vi.spyOn(deck, 'getBoundingClientRect').mockReturnValue({ top: 807 } as DOMRect);
        const realComputedStyle = window.getComputedStyle.bind(window);
        vi.stubGlobal('getComputedStyle', (el: Element, pseudo?: string | null) =>
            el === deck
                ? ({ transform: 'matrix(1, 0, 0, 1, -696, -22)' } as CSSStyleDeclaration)
                : realComputedStyle(el, pseudo),
        );

        expect(restingTop(deck)).toBe(829);
        applyScaling('stretch', false);
        expect(document.body.style.getPropertyValue('--jc-deck-top')).toBe('952px');
        expect(document.getElementById('enhanced-hud')!.style.getPropertyValue('--cabinet-width')).not.toBe('');
    });

    it('syncs overlay state from #data-error and #start-overlay visibility classes', () => {
        document.body.innerHTML =
            '<div id="root"><canvas></canvas></div><div id="data-error"></div><div id="start-overlay"></div>';
        const uiState = createJohnnyUIState();
        const scaler = createViewportScaler({ getScaleMode: () => 'auto', uiState });

        scaler.syncOverlayState();
        expect(uiState.getState().overlay).toBe('none');

        document.getElementById('start-overlay')!.classList.add('visible');
        scaler.syncOverlayState();
        expect(uiState.getState().overlay).toBe('title');

        document.getElementById('data-error')!.classList.add('visible');
        scaler.syncOverlayState();
        expect(uiState.getState().overlay).toBe('data-error');

        scaler.destroy();
    });

    it('reacts to resize, fullView, and matchMedia DPR changes and cleans up on destroy', () => {
        document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
        const listeners = new Map<string, () => void>();
        const removeSpies = new Map<string, ReturnType<typeof vi.fn>>();
        vi.stubGlobal(
            'matchMedia',
            vi.fn((query: string) => {
                const removeSpy = vi.fn();
                removeSpies.set(query, removeSpy);
                return {
                    media: query,
                    addEventListener: vi.fn((_type: string, fn: () => void) => {
                        listeners.set(query, fn);
                    }),
                    removeEventListener: removeSpy,
                };
            }),
        );

        let mode: ScaleMode = 'integer';
        const uiState = createJohnnyUIState();
        const scaler = createViewportScaler({ getScaleMode: () => mode, uiState });
        scaler.applyLayout();
        const root = document.getElementById('root')!;
        expect(root.style.transform).toBe('scale(1)');

        vi.stubGlobal('devicePixelRatio', 2);
        listeners.get('(resolution: 1dppx)')!();
        expect(root.style.transform).toBe('scale(1.5)');
        expect(listeners.has('(resolution: 2dppx)')).toBe(true);

        mode = 'freeform';
        window.dispatchEvent(new Event('resize'));
        expect(root.style.transform).toBe(`scale(${1000 / 640})`);

        uiState.setFullView(true);
        expect(root.style.transform).toBe(`scale(${750 / 480})`);

        scaler.destroy();
        expect(removeSpies.get('(resolution: 2dppx)')).toHaveBeenCalledOnce();

        // Subsequent events after destroy are ignored.
        vi.stubGlobal('innerWidth', 640);
        vi.stubGlobal('innerHeight', 480);
        window.dispatchEvent(new Event('resize'));
        uiState.setFullView(false);
        listeners.get('(resolution: 2dppx)')?.();
        expect(root.style.transform).toBe(`scale(${750 / 480})`);
    });
});
