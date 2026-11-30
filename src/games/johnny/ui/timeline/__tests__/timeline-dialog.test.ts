// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage, createPreferencesStore } from '../../../state/preferences-store.ts';
import { createJohnnyUIState } from '../../../state/ui-events.ts';
import { createSettingsDialog } from '../../settings/settings-dialog.ts';
import { createTimelineDialog } from '../timeline-dialog.ts';

describe('timeline-dialog', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="root"><button id="bg-btn">Play</button></div>';
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    const createDialog = (overrides: Partial<Parameters<typeof createTimelineDialog>[0]> = {}) => {
        const uiState = overrides.uiState ?? createJohnnyUIState();
        const preferences = overrides.preferences ?? createPreferencesStore({ storage: createMemoryStorage() });
        const dialog = createTimelineDialog({
            resolveEntry: () => null,
            sequenceTools: null,
            preferences,
            uiState,
            ...overrides,
        });
        return { dialog, uiState, preferences };
    };

    it('manages open/close lifecycle, uiState.activeDialog, inert isolation, Tab trap, and focus restoration', () => {
        const { dialog, uiState } = createDialog();
        const overlay = document.getElementById('scene-flow-overlay')!;
        const modal = document.getElementById('scene-flow-modal')!;
        const closeBtn = modal.querySelector('.scene-flow-close') as HTMLButtonElement;
        const bgBtn = document.getElementById('bg-btn') as HTMLButtonElement;
        bgBtn.focus();

        expect(overlay.style.display).toBe('none');
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
        expect(uiState.getState().activeDialog).toBe('none');

        dialog.open();
        expect(overlay.style.display).toBe('flex');
        expect(overlay.getAttribute('aria-hidden')).toBe('false');
        expect(uiState.getState().activeDialog).toBe('timeline');
        expect(document.getElementById('root')!.inert).toBe(true);
        expect(document.activeElement).toBe(closeBtn);

        // Calling open() twice is a no-op
        dialog.open();
        expect(uiState.getState().activeDialog).toBe('timeline');

        // Tab wraps inside modal when controls have client rects
        const extraBtn = document.createElement('button');
        extraBtn.textContent = 'Extra';
        modal.appendChild(extraBtn);
        for (const el of [closeBtn, extraBtn]) {
            vi.spyOn(el, 'getClientRects').mockReturnValue([{ width: 10, height: 10 }] as unknown as DOMRectList);
        }
        extraBtn.focus();
        overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        expect(document.activeElement).toBe(closeBtn);
        overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
        expect(document.activeElement).toBe(extraBtn);

        dialog.close();
        expect(overlay.style.display).toBe('none');
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
        expect(uiState.getState().activeDialog).toBe('none');
        expect(document.getElementById('root')!.inert).toBe(false);
        expect(document.activeElement).toBe(bgBtn);

        dialog.destroy();
    });

    it('does not restore focus back to #scene-flow-cog when opened from the cog', () => {
        const { dialog } = createDialog();
        const cog = document.getElementById('scene-flow-cog') as HTMLButtonElement;
        cog.focus();
        cog.click();
        expect(document.getElementById('scene-flow-overlay')!.style.display).toBe('flex');
        dialog.close();
        expect(document.activeElement).not.toBe(cog);
        dialog.destroy();
    });

    it('closes on backdrop click and close button click, and dismisses About box on modal click', () => {
        const { dialog } = createDialog();
        const overlay = document.getElementById('scene-flow-overlay')!;
        const modal = document.getElementById('scene-flow-modal')!;
        const about = document.getElementById('scene-flow-about') as HTMLDetailsElement;

        dialog.open();
        about.open = true;
        modal.click();
        expect(overlay.style.display).toBe('flex');
        expect(about.open).toBe(false);

        overlay.click();
        expect(overlay.style.display).toBe('none');

        dialog.open();
        (modal.querySelector('.scene-flow-close') as HTMLButtonElement).click();
        expect(overlay.style.display).toBe('none');

        dialog.destroy();
    });

    it('reveals and auto-hides #scene-flow-cog on mousemove/focus and hides immediately on open', () => {
        vi.useFakeTimers();
        const { dialog } = createDialog();
        const cog = document.getElementById('scene-flow-cog') as HTMLButtonElement;

        expect(cog.dataset.tooltip).toBe('Story Timeline');
        expect(cog.dataset.shortcut).toBe('T');
        expect(cog.getAttribute('aria-keyshortcuts')).toBe('T');

        window.dispatchEvent(new MouseEvent('mousemove'));
        expect(cog.classList.contains('is-visible')).toBe(true);
        expect(cog.tabIndex).toBe(0);
        expect(cog.getAttribute('aria-hidden')).toBe('false');

        // Stays visible while focused, hides 2400ms after blur
        cog.focus();
        vi.advanceTimersByTime(2400);
        expect(cog.classList.contains('is-visible')).toBe(true);
        cog.blur();
        vi.advanceTimersByTime(2400);
        expect(cog.classList.contains('is-visible')).toBe(false);
        expect(cog.tabIndex).toBe(-1);
        expect(cog.getAttribute('aria-hidden')).toBe('true');

        // Opening hides cog immediately; mousemove while open keeps cog hidden
        window.dispatchEvent(new MouseEvent('mousemove'));
        expect(cog.classList.contains('is-visible')).toBe(true);
        dialog.open();
        expect(cog.classList.contains('is-visible')).toBe(false);
        window.dispatchEvent(new MouseEvent('mousemove'));
        expect(cog.classList.contains('is-visible')).toBe(false);

        dialog.destroy();
    });

    it('handles T and Escape shortcuts with isTextInput, modifier, About-first, and activeDialog guards', () => {
        const { dialog, uiState } = createDialog();
        const overlay = document.getElementById('scene-flow-overlay')!;
        const modal = document.getElementById('scene-flow-modal')!;
        const about = document.getElementById('scene-flow-about') as HTMLDetailsElement;
        const aboutSummary = about.querySelector('summary') as HTMLElement;

        const input = document.createElement('input');
        const textarea = document.createElement('textarea');
        const select = document.createElement('select');
        const editable = document.createElement('div');
        editable.setAttribute('contenteditable', 'true');
        const button = document.createElement('button');
        const anchor = document.createElement('a');
        anchor.href = '#test';
        modal.append(input, textarea, select, editable, button, anchor);

        // 'T' / 't' toggles open/close
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(overlay.style.display).toBe('flex');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'T' }));
        expect(overlay.style.display).toBe('none');

        // Modifiers and repeat ignored
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', ctrlKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', metaKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', altKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', repeat: true }));
        expect(overlay.style.display).toBe('none');

        // isTextInput blocks text targets, but allows button & anchor
        for (const textTarget of [input, textarea, select, editable]) {
            textTarget.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
            expect(overlay.style.display).toBe('none');
        }
        button.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
        expect(overlay.style.display).toBe('flex');
        anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'T', bubbles: true }));
        expect(overlay.style.display).toBe('none');

        // Escape closes About box first and focuses summary, then closes modal on second Escape
        dialog.open();
        about.open = true;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(about.open).toBe(false);
        expect(overlay.style.display).toBe('flex');
        expect(document.activeElement).toBe(aboutSummary);

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(overlay.style.display).toBe('none');

        // Blocked when settings holds activeDialog
        uiState.setActiveDialog('settings');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(overlay.style.display).toBe('none');

        dialog.destroy();
    });

    it('enforces mutual exclusion via uiState without DOM scraping and preserves focus on external takeover', () => {
        const { dialog, uiState } = createDialog();
        const overlay = document.getElementById('scene-flow-overlay')!;

        // Uncoordinated DOM #settings-overlay[aria-hidden="false"] must NOT block when activeDialog === 'none'
        const rogueSettings = document.createElement('div');
        rogueSettings.id = 'settings-overlay';
        rogueSettings.setAttribute('aria-hidden', 'false');
        document.body.appendChild(rogueSettings);

        dialog.open();
        expect(overlay.style.display).toBe('flex');
        expect(uiState.getState().activeDialog).toBe('timeline');
        dialog.close();
        rogueSettings.remove();

        // uiState.activeDialog === 'settings' blocks open() and close() does not clobber it
        uiState.setActiveDialog('settings');
        dialog.open();
        expect(overlay.style.display).toBe('none');
        expect(uiState.getState().activeDialog).toBe('settings');
        dialog.close();
        expect(uiState.getState().activeDialog).toBe('settings');

        // External takeover auto-closes timeline without stealing focus or clobbering 'settings'
        uiState.setActiveDialog('none');
        const bgBtn = document.getElementById('bg-btn') as HTMLButtonElement;
        bgBtn.focus();
        dialog.open();
        expect(overlay.style.display).toBe('flex');

        const externalTarget = document.createElement('button');
        document.body.appendChild(externalTarget);
        externalTarget.focus();
        uiState.setActiveDialog('settings');
        expect(overlay.style.display).toBe('none');
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
        expect(document.getElementById('root')!.inert).toBe(false);
        expect(uiState.getState().activeDialog).toBe('settings');
        expect(document.activeElement).toBe(externalTarget);

        dialog.destroy();
    });

    it('coordinates cleanly with createSettingsDialog over shared uiState', () => {
        const uiState = createJohnnyUIState();
        const settings = createSettingsDialog({ uiState, onRestart: vi.fn() });
        const { dialog: timeline } = createDialog({ uiState });

        settings.open();
        expect(uiState.getState().activeDialog).toBe('settings');
        timeline.open();
        expect(document.getElementById('scene-flow-overlay')!.style.display).toBe('none');
        expect(uiState.getState().activeDialog).toBe('settings');

        settings.close();
        expect(uiState.getState().activeDialog).toBe('none');
        timeline.open();
        expect(document.getElementById('scene-flow-overlay')!.style.display).toBe('flex');
        expect(document.activeElement).toBe(document.querySelector('#scene-flow-modal .scene-flow-close'));

        settings.open();
        expect(document.getElementById('settings-overlay')!.style.display).toBe('none');
        expect(uiState.getState().activeDialog).toBe('timeline');

        timeline.close();
        expect(uiState.getState().activeDialog).toBe('none');
        settings.open();
        expect(document.getElementById('settings-overlay')!.style.display).toBe('flex');
        expect(document.activeElement).toBe(document.querySelector('#settings-modal .close-btn'));

        timeline.destroy();
        settings.destroy();
    });

    it('cleans up DOM, timers, subscriptions, activeDialog, and window listeners on destroy', () => {
        vi.useFakeTimers();
        const unsubscribeSpy = vi.fn();
        const { dialog, uiState } = createDialog({
            sequenceTools: {
                subscribeStatus: () => unsubscribeSpy,
            },
        });

        window.dispatchEvent(new MouseEvent('mousemove'));
        dialog.open();
        expect(uiState.getState().activeDialog).toBe('timeline');
        expect(document.getElementById('root')!.inert).toBe(true);

        dialog.destroy();
        expect(document.getElementById('scene-flow-overlay')).toBeNull();
        expect(document.getElementById('scene-flow-cog')).toBeNull();
        expect(document.getElementById('timeline-clock-notice')).toBeNull();
        expect(uiState.getState().activeDialog).toBe('none');
        expect(document.getElementById('root')!.inert).toBe(false);
        expect(unsubscribeSpy).toHaveBeenCalledOnce();

        // Subsequent window events or timer ticks do nothing
        vi.advanceTimersByTime(3000);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(uiState.getState().activeDialog).toBe('none');
    });

    it('does not steal focus on destroy() while open', () => {
        const { dialog } = createDialog();
        const bgBtn = document.getElementById('bg-btn') as HTMLButtonElement;
        const otherTarget = document.createElement('button');
        document.body.appendChild(otherTarget);

        bgBtn.focus();
        dialog.open();
        otherTarget.focus();

        dialog.destroy();
        expect(document.activeElement).toBe(otherTarget);
    });

    it('preserves focus on outline and play buttons across live redraws and disconnects observers on redraw/destroy', () => {
        const resizeDisconnects: Array<ReturnType<typeof vi.fn>> = [];
        const intersectionDisconnects: Array<ReturnType<typeof vi.fn>> = [];
        class MockResizeObserver {
            observe = vi.fn();
            unobserve = vi.fn();
            disconnect = vi.fn();
            constructor() {
                resizeDisconnects.push(this.disconnect);
            }
        }
        class MockIntersectionObserver {
            observe = vi.fn();
            unobserve = vi.fn();
            disconnect = vi.fn();
            constructor() {
                intersectionDisconnects.push(this.disconnect);
            }
        }
        vi.stubGlobal('ResizeObserver', MockResizeObserver);
        vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

        let notify!: (status: Record<string, unknown> | null) => void;
        const statusValue = {
            storyDay: 1,
            band: null,
            lowTide: false,
            tidePhase: 2,
            active: { script: 'ACTIVITY.ADS', tagId: 1 },
            current: 1,
            total: 4,
        };
        const maryAds = {
            resources: [{ id: 2, name: 'MARY.TTM' }],
            scenes: [
                {
                    tagId: { id: 1, description: 'Mary arrives' },
                    script: [
                        { line: 'IF_NOT_PLAYED 2 1', params: [2, 1], indent: 0, opcode: 0x1330 },
                        { line: 'ADD_SCENE 2 1 0 1', params: [2, 1, 0, 1], indent: 1, opcode: 0x2005 },
                        { line: 'ADD_SCENE 2 2 0 1', params: [2, 2, 0, 1], indent: 1, opcode: 0x2005 },
                        { line: 'END_IF', params: [], indent: 0, opcode: 0xfff0 },
                        { line: 'END_SCENE_BRANCH', params: [], indent: 0, opcode: 0x1510 },
                        { line: 'END', params: [], indent: 0, opcode: 0xffff },
                    ],
                },
            ],
        };
        const maryTtm = {
            tags: [
                { id: 1, description: 'first beat' },
                { id: 2, description: 'second beat' },
            ],
        };

        try {
            const { dialog } = createDialog({
                resolveEntry: (name) => (name === 'MARY.ADS' ? maryAds : name === 'MARY.TTM' ? maryTtm : null),
                sequenceTools: {
                    status: () => statusValue,
                    startRun: vi.fn(),
                    subscribeStatus: (fn) => {
                        notify = fn as (status: Record<string, unknown> | null) => void;
                        fn(statusValue);
                        return vi.fn();
                    },
                },
            });

            dialog.open();
            const initialResizeCount = resizeDisconnects.length;
            const initialIntersectionCount = intersectionDisconnects.length;
            expect(initialResizeCount).toBeGreaterThan(0);

            (document.querySelector('button.island-map-day[data-focus="day:5"]') as HTMLButtonElement).click();
            // Redraw disconnected prior map observers
            expect(resizeDisconnects.slice(0, initialResizeCount).every((fn) => fn.mock.calls.length > 0)).toBe(true);
            if (initialIntersectionCount > 0) {
                expect(
                    intersectionDisconnects.slice(0, initialIntersectionCount).every((fn) => fn.mock.calls.length > 0),
                ).toBe(true);
            }

            (document.querySelector('button[data-focus="day-detail"]') as HTMLButtonElement).click();
            const outlineBtn = document.querySelector<HTMLButtonElement>(
                '.scene-flow-targets button[data-focus="outline:2:2"]',
            )!;
            expect(outlineBtn).not.toBeNull();
            outlineBtn.focus();
            expect(document.activeElement).toBe(outlineBtn);

            // Live status update triggers redraw -> focus stays on the recreated outline:2:2 button
            notify({ ...statusValue, current: 2 });
            const rebuiltOutlineBtn = document.querySelector<HTMLButtonElement>(
                '.scene-flow-targets button[data-focus="outline:2:2"]',
            )!;
            expect(rebuiltOutlineBtn).not.toBe(outlineBtn);
            expect(document.activeElement).toBe(rebuiltOutlineBtn);

            // Focus outline-play button -> live redraw preserves focus on outline-play
            const playBtn = document.querySelector<HTMLButtonElement>('.scene-flow-play-button')!;
            expect(playBtn.dataset.focus).toBe('outline-play');
            playBtn.focus();
            notify({ ...statusValue, current: 3 });
            const rebuiltPlayBtn = document.querySelector<HTMLButtonElement>('.scene-flow-play-button')!;
            expect(rebuiltPlayBtn).not.toBe(playBtn);
            expect(document.activeElement).toBe(rebuiltPlayBtn);

            // Returning to map and destroying disconnects all remaining observers
            (document.querySelector('button[data-focus="back"]') as HTMLButtonElement).click();
            const beforeDestroyResizeCount = resizeDisconnects.length;
            dialog.destroy();
            expect(resizeDisconnects.slice(0, beforeDestroyResizeCount).every((fn) => fn.mock.calls.length > 0)).toBe(
                true,
            );
            expect(intersectionDisconnects.every((fn) => fn.mock.calls.length > 0)).toBe(true);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('allows T on the title overlay and ignores T while data-error overlay is displayed', () => {
        const uiState = createJohnnyUIState({ overlay: 'data-error' });
        const { dialog } = createDialog({ uiState });
        const overlay = document.getElementById('scene-flow-overlay')!;

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'T' }));
        expect(overlay.style.display).toBe('none');
        expect(uiState.getState().activeDialog).toBe('none');

        uiState.setOverlay('title');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(overlay.style.display).toBe('flex');
        expect(uiState.getState().activeDialog).toBe('timeline');

        dialog.destroy();
    });
});
