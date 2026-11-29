// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isolateDialog } from '../dialog-background.ts';

function makeVisible(...elements: HTMLElement[]): void {
    for (const element of elements) {
        vi.spyOn(element, 'getClientRects').mockReturnValue([{ width: 10, height: 10 }] as unknown as DOMRectList);
    }
}

describe('isolateDialog', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
    });

    afterEach(() => {
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it('marks HTMLElement siblings inert while skipping overlay, script, style, link, and svg', () => {
        const script = document.createElement('script');
        const style = document.createElement('style');
        const link = document.createElement('link');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const app = document.createElement('div');
        const hud = document.createElement('aside');
        const overlay = document.createElement('div');
        document.body.append(script, style, link, svg, app, hud, overlay);

        const release = isolateDialog(overlay);

        expect(app.inert).toBe(true);
        expect(hud.inert).toBe(true);
        expect(overlay.inert).toBeUndefined();
        expect((script as unknown as { inert?: boolean }).inert).toBeUndefined();
        expect((style as unknown as { inert?: boolean }).inert).toBeUndefined();
        expect((link as unknown as { inert?: boolean }).inert).toBeUndefined();
        expect((svg as unknown as { inert?: boolean }).inert).toBeUndefined();

        release();
    });

    it('preserves pre-existing inert=true state and restores false on previously active siblings', () => {
        const app = document.createElement('div');
        const hud = document.createElement('aside');
        hud.inert = true;
        const overlay = document.createElement('div');
        document.body.append(app, hud, overlay);

        const release = isolateDialog(overlay);
        expect(app.inert).toBe(true);
        expect(hud.inert).toBe(true);

        release();
        expect(app.inert).toBe(false);
        expect(hud.inert).toBe(true);
    });

    it('skips disconnected siblings when releasing isolation', () => {
        const app = document.createElement('div');
        const hud = document.createElement('aside');
        const overlay = document.createElement('div');
        document.body.append(app, hud, overlay);

        const release = isolateDialog(overlay);
        app.remove();
        release();

        expect(app.inert).toBe(true);
        expect(hud.inert).toBe(false);
    });

    it('wraps Tab forward and Shift+Tab backward across visible focusable controls', () => {
        const overlay = document.createElement('div');
        const first = document.createElement('button');
        const middle = document.createElement('input');
        const last = document.createElement('button');
        overlay.append(first, middle, last);
        document.body.append(overlay);
        makeVisible(first, middle, last);

        const release = isolateDialog(overlay);

        last.focus();
        expect(document.activeElement).toBe(last);
        const forwardWrap = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        overlay.dispatchEvent(forwardWrap);
        expect(forwardWrap.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(first);

        const backwardWrap = new KeyboardEvent('keydown', {
            key: 'Tab',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        });
        overlay.dispatchEvent(backwardWrap);
        expect(backwardWrap.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(last);

        middle.focus();
        const middleTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        const middleShiftTab = new KeyboardEvent('keydown', {
            key: 'Tab',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        });
        overlay.dispatchEvent(middleTab);
        overlay.dispatchEvent(middleShiftTab);
        expect(middleTab.defaultPrevented).toBe(false);
        expect(middleShiftTab.defaultPrevented).toBe(false);

        release();
    });

    it('filters disabled, hidden, tabindex=-1, and href-less anchors while supporting other controls', () => {
        const overlay = document.createElement('div');
        const disabledBtn = document.createElement('button');
        disabledBtn.disabled = true;
        const hiddenBtn = document.createElement('button');
        const negativeTab = document.createElement('div');
        negativeTab.tabIndex = -1;
        const plainAnchor = document.createElement('a');
        const firstValid = document.createElement('select');
        const middleTextarea = document.createElement('textarea');
        const lastValid = document.createElement('a');
        lastValid.href = '#close';
        const customTab = document.createElement('div');
        customTab.tabIndex = 0;

        overlay.append(
            disabledBtn,
            hiddenBtn,
            negativeTab,
            plainAnchor,
            firstValid,
            middleTextarea,
            customTab,
            lastValid,
        );
        document.body.append(overlay);
        makeVisible(disabledBtn, negativeTab, plainAnchor, firstValid, middleTextarea, customTab, lastValid);
        // hiddenBtn intentionally keeps empty getClientRects()

        const release = isolateDialog(overlay);

        lastValid.focus();
        const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        overlay.dispatchEvent(tabEvent);
        expect(tabEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(firstValid);

        const shiftTabEvent = new KeyboardEvent('keydown', {
            key: 'Tab',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        });
        overlay.dispatchEvent(shiftTabEvent);
        expect(shiftTabEvent.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(lastValid);

        release();
    });

    it('handles single-control overlays, empty overlays, non-Tab keys, and detaches on release', () => {
        const singleOverlay = document.createElement('div');
        const onlyBtn = document.createElement('button');
        singleOverlay.append(onlyBtn);
        document.body.append(singleOverlay);
        makeVisible(onlyBtn);

        const releaseSingle = isolateDialog(singleOverlay);
        onlyBtn.focus();

        const tabSingle = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        singleOverlay.dispatchEvent(tabSingle);
        expect(tabSingle.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(onlyBtn);

        const shiftTabSingle = new KeyboardEvent('keydown', {
            key: 'Tab',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        });
        singleOverlay.dispatchEvent(shiftTabSingle);
        expect(shiftTabSingle.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(onlyBtn);

        const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        singleOverlay.dispatchEvent(escapeEvent);
        expect(escapeEvent.defaultPrevented).toBe(false);

        releaseSingle();

        const afterRelease = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        singleOverlay.dispatchEvent(afterRelease);
        expect(afterRelease.defaultPrevented).toBe(false);

        const emptyOverlay = document.createElement('div');
        document.body.append(emptyOverlay);
        const releaseEmpty = isolateDialog(emptyOverlay);
        const emptyTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        emptyOverlay.dispatchEvent(emptyTab);
        expect(emptyTab.defaultPrevented).toBe(false);
        releaseEmpty();
    });
});
