// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../scene-flow-preview.ts', () => ({
    mountSceneFlowPreview: vi.fn(() => ({ destroy: vi.fn() })),
}));

import { browserPlayback } from '../../../../dgds/hosts/browser-playback.ts';
import { createMemoryStorage, createPreferencesStore } from '../../state/preferences-store.ts';
import { createJohnnyUIState } from '../../state/ui-events.ts';
import { setupCrtControls } from '../crt/controls.ts';
import { presets } from '../crt/presets.ts';
import { setupCrtSettings } from '../crt/settings.ts';
import { setupLottesControls, setupVgaControls } from '../crt/vga-controls.ts';
import { isolateDialog } from '../dialog-background.ts';
import { createOption, isElementIn, isHtmlElementIn, isNodeIn, ownerDoc, ownerWin } from '../dom-context.ts';
import { setupEnhancedUI } from '../enhanced.ts';
import { createFloatingCog } from '../floating-cog.ts';
import { renderIslandMap } from '../island-map.ts';
import { runLoadingScreen } from '../loading-screen.ts';
import { setupSettingsUI } from '../settings.ts';
import { createSettingsDialog } from '../settings/settings-dialog.ts';
import { applyScaling, createViewportScaler, restingTop } from '../settings/viewport-scaler.ts';
import { playStepEntrance } from '../story-step-motion.ts';
import { renderStoryStepper } from '../story-stepper.ts';
import { createClockNotice } from '../timeline/clock-notice.ts';
import { appendNames, renderSourceLinks } from '../timeline/scene-outline.ts';
import { createTimelineDialog } from '../timeline/timeline-dialog.ts';

const OPCODES: Record<string, number> = {
    IF_NOT_PLAYED: 0x1330,
    END_SCENE_BRANCH: 0x1510,
    ADD_SCENE: 0x2005,
    END_IF: 0xfff0,
    END: 0xffff,
};

const op = (line: string, params: number[], indent = 0) => ({
    line,
    params,
    indent,
    opcode: OPCODES[line.trim().split(/\s+/)[0] ?? ''] ?? 0,
});

const SAMPLE_ADS = {
    resources: [{ id: 2, name: 'FISHY.TTM' }],
    scenes: [
        {
            tagId: { id: 5, description: 'Johnny fishes' },
            script: [
                op('IF_NOT_PLAYED 2 1', [2, 1]),
                op('ADD_SCENE 2 1 0 1', [2, 1, 0, 1], 1),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('END', []),
            ],
        },
    ],
};

const SAMPLE_TTM = {
    tags: [{ id: 1, description: 'CASTS LINE' }],
};

const assertAllOwnedBy = (root: Node, doc: Document): void => {
    for (const node of root.childNodes) {
        expect(node.ownerDocument).toBe(doc);
        if (node.hasChildNodes()) assertAllOwnedBy(node, doc);
    }
};

describe('dom-context helpers and owning-document isolation', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        document.body.className = '';
        document.body.removeAttribute('style');
    });

    afterEach(() => {
        browserPlayback.reset();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
        document.body.className = '';
        document.body.removeAttribute('style');
    });

    it('resolves ownerDoc, ownerWin, createOption, and cross-realm type guards cleanly', () => {
        const childDoc = document.implementation.createHTMLDocument('child');
        const childEl = childDoc.createElement('div');
        childDoc.body.appendChild(childEl);

        expect(ownerDoc()).toBe(document);
        expect(ownerDoc(null)).toBe(document);
        expect(ownerDoc(document)).toBe(document);
        expect(ownerDoc(childDoc)).toBe(childDoc);
        expect(ownerDoc(childEl)).toBe(childDoc);

        // createHTMLDocument has defaultView === null, so ownerWin falls back to global window.
        expect(ownerWin()).toBe(window);
        expect(ownerWin(null)).toBe(window);
        expect(ownerWin(childDoc)).toBe(window);
        expect(ownerWin(childEl)).toBe(window);

        const opt = createOption(childDoc, 'Label', 'value');
        expect(opt.ownerDocument).toBe(childDoc);
        expect(opt.textContent).toBe('Label');
        expect(opt.value).toBe('value');

        const iframe = document.createElement('iframe');
        document.body.appendChild(iframe);
        try {
            const frameDoc = iframe.contentDocument!;
            const frameWin = iframe.contentWindow!;
            const frameDiv = frameDoc.createElement('div');
            const frameSvg = frameDoc.createElementNS('http://www.w3.org/2000/svg', 'svg');
            frameDoc.body.append(frameDiv, frameSvg);

            expect(frameWin).not.toBe(window);
            expect(ownerDoc(frameDiv)).toBe(frameDoc);
            expect(ownerWin(frameDiv)).toBe(frameWin);
            expect(ownerWin(frameDoc)).toBe(frameWin);

            expect(isNodeIn(frameWin, frameDiv)).toBe(true);
            expect(isElementIn(frameWin, frameDiv)).toBe(true);
            expect(isHtmlElementIn(frameWin, frameDiv)).toBe(true);
            expect(isElementIn(frameWin, frameSvg)).toBe(true);
            expect(isHtmlElementIn(frameWin, frameSvg)).toBe(false);
            expect(isNodeIn(frameWin, {})).toBe(false);
        } finally {
            iframe.remove();
        }
    });

    it('mounts CRT controls and settings in a secondary document including all created <option> nodes', () => {
        const childDoc = document.implementation.createHTMLDocument('child');
        childDoc.body.innerHTML = '<div id="root"></div><div id="crt-host"></div>';
        const globalRoot = document.createElement('div');
        globalRoot.id = 'root';
        document.body.appendChild(globalRoot);

        const storage = createMemoryStorage();
        const preferences = createPreferencesStore({ storage });

        const crtHost = childDoc.getElementById('crt-host')!;
        const controls = setupCrtControls(crtHost, vi.fn(), { initial: presets.balanced, preferences });
        const presetInput = crtHost.querySelector<HTMLInputElement>('input[type="text"]')!;
        presetInput.value = 'Beach';
        const saveBtn = [...crtHost.querySelectorAll('button')].find((b) => b.textContent === 'Save preset')!;
        saveBtn.click();
        expect(crtHost.querySelectorAll('select option').length).toBeGreaterThan(1);
        assertAllOwnedBy(crtHost, childDoc);

        const vgaHost = childDoc.createElement('div');
        childDoc.body.appendChild(vgaHost);
        setupVgaControls(vgaHost, vi.fn(), { preferences });
        assertAllOwnedBy(vgaHost, childDoc);

        const lottesHost = childDoc.createElement('div');
        childDoc.body.appendChild(lottesHost);
        setupLottesControls(lottesHost, vi.fn());
        assertAllOwnedBy(lottesHost, childDoc);

        const settingsHost = childDoc.createElement('section');
        childDoc.body.appendChild(settingsHost);
        const presentation = setupCrtSettings(settingsHost, { preferences });
        try {
            assertAllOwnedBy(settingsHost, childDoc);
        } finally {
            presentation.dispose();
        }

        expect(document.body.children).toHaveLength(1);
        expect(controls.getSettings().bypass).toBe(false);
    });

    it('mounts settings UI and viewport scaler into a secondary document without touching global document', () => {
        const childDoc = document.implementation.createHTMLDocument('child');
        childDoc.body.innerHTML =
            '<div id="root"><canvas></canvas></div><section id="enhanced-hud"></section><div id="sibling"></div>';

        const globalSibling = document.createElement('div');
        globalSibling.id = 'global-sibling';
        document.body.innerHTML = '<div id="root"><canvas></canvas></div>';
        document.body.appendChild(globalSibling);

        vi.stubGlobal('innerWidth', 1200);
        vi.stubGlobal('innerHeight', 900);

        const uiState = createJohnnyUIState();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const settings = setupSettingsUI({
            preferences,
            uiState,
            doc: childDoc,
            storyController: { getStoryDay: () => 3, resetStory: () => 1 },
        });
        try {
            const overlay = childDoc.getElementById('settings-overlay')!;
            const cog = childDoc.getElementById('settings-cog')!;
            expect(overlay.ownerDocument).toBe(childDoc);
            expect(cog.ownerDocument).toBe(childDoc);
            assertAllOwnedBy(overlay, childDoc);

            // Full view button detects #enhanced-hud in childDoc (not global document).
            const fullBtn = overlay.querySelector<HTMLButtonElement>('[data-setting="fullscreen"]')!;
            expect(fullBtn.disabled).toBe(false);

            // Opening isolates siblings in childDoc without touching global document siblings.
            settings.open();
            expect(childDoc.getElementById('root')!.inert).toBe(true);
            expect(childDoc.getElementById('sibling')!.inert).toBe(true);
            expect(document.getElementById('root')!.inert).toBeUndefined();
            expect(globalSibling.inert).toBeUndefined();

            // Viewport scaler updates childDoc #root without mutating global #root.
            applyScaling('stretch', false, { doc: childDoc });
            expect(childDoc.getElementById('root')!.style.width).toBe('100vw');
            expect(document.getElementById('root')!.style.width).toBe('');
        } finally {
            settings.destroy();
        }
        expect(childDoc.getElementById('settings-overlay')).toBeNull();
        expect(childDoc.getElementById('settings-cog')).toBeNull();
    });

    it('mounts enhanced HUD, tv cabinet, playback shelf, and log drawer into a secondary document', () => {
        vi.stubGlobal(
            'requestAnimationFrame',
            vi.fn(() => 1),
        );
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const childDoc = document.implementation.createHTMLDocument('child');
        childDoc.body.innerHTML = '<div id="root"></div>';

        const uiState = createJohnnyUIState();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const enhanced = setupEnhancedUI({
            preferences,
            uiState,
            doc: childDoc,
            resolveEntry: (name) => (name === 'FISHY.ADS' ? SAMPLE_ADS : name === 'FISHY.TTM' ? SAMPLE_TTM : null),
            sequenceTools: {
                status: () => ({ storyDay: 2, band: 'early', active: { script: 'FISHY.ADS', tagId: 5 } }),
                getStoryDay: () => 2,
                setStoryDay: vi.fn(() => 2),
                startRun: vi.fn(),
            },
        });
        try {
            expect(enhanced.hud.ownerDocument).toBe(childDoc);
            expect(childDoc.getElementById('jc-cabinet')).not.toBeNull();
            expect(childDoc.getElementById('jc-pause-overlay')!.ownerDocument).toBe(childDoc);
            expect(childDoc.getElementById('jc-tv-osd')!.ownerDocument).toBe(childDoc);
            expect(childDoc.getElementById('jc-deck-restore-bar')!.ownerDocument).toBe(childDoc);
            expect(childDoc.getElementById('jc-log')).not.toBeNull();
            expect(childDoc.querySelectorAll('#jc-jump-gag option').length).toBeGreaterThan(0);

            assertAllOwnedBy(childDoc.body, childDoc);
            expect(document.body.childElementCount).toBe(0);
        } finally {
            enhanced.destroy();
        }
        expect(childDoc.getElementById('enhanced-hud')).toBeNull();
        expect(childDoc.getElementById('jc-pause-overlay')).toBeNull();
        expect(childDoc.getElementById('jc-tv-osd')).toBeNull();
        expect(childDoc.getElementById('jc-deck-restore-bar')).toBeNull();
    });

    it('mounts timeline dialog, clock notice, story stepper, island map, and scene outline in a secondary document', () => {
        const childDoc = document.implementation.createHTMLDocument('child');
        childDoc.body.innerHTML = '<div id="root"></div>';

        const uiState = createJohnnyUIState();
        const preferences = createPreferencesStore({ storage: createMemoryStorage() });
        const status = {
            storyDay: 2,
            band: 'early',
            night: false,
            current: 1,
            total: 1,
            active: { script: 'FISHY.ADS', tagId: 5 },
        };
        let statusListener: ((next: typeof status | null) => void) | null = null;

        const dialog = createTimelineDialog({
            doc: childDoc,
            preferences,
            uiState,
            resolveEntry: (name) => (name === 'FISHY.ADS' ? SAMPLE_ADS : name === 'FISHY.TTM' ? SAMPLE_TTM : null),
            sequenceTools: {
                status: () => status,
                subscribeStatus: (listener) => {
                    statusListener = listener;
                    return () => {};
                },
                getStoryDay: () => 2,
                startRun: vi.fn(),
                snapshot: () => [{ script: 'FISHY.ADS', tagId: 5 }],
            },
        });
        try {
            statusListener!(status);
            dialog.open();

            const overlay = childDoc.getElementById('scene-flow-overlay')!;
            const notice = childDoc.getElementById('timeline-clock-notice')!;
            expect(overlay.ownerDocument).toBe(childDoc);
            expect(notice.ownerDocument).toBe(childDoc);
            assertAllOwnedBy(overlay, childDoc);
            assertAllOwnedBy(notice, childDoc);

            // Switch to detail view via diary entry Shift-click so scene-outline and appendNames run in childDoc.
            const diaryEntry = overlay.querySelector<HTMLButtonElement>('.island-diary-entry')!;
            diaryEntry.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
            expect(overlay.querySelector('.scene-flow-outline')).not.toBeNull();
            assertAllOwnedBy(overlay, childDoc);

            // Verify direct helpers isolate to childDoc as well.
            const directContainer = childDoc.createElement('div');
            childDoc.body.appendChild(directContainer);
            const directNotice = createClockNotice({ container: directContainer, preferences });
            try {
                directNotice.update({ storyDay: 3, band: 'night', preview: true });
                assertAllOwnedBy(directContainer, childDoc);
            } finally {
                directNotice.destroy();
            }

            const mapHost = childDoc.createElement('div');
            childDoc.body.appendChild(mapHost);
            renderIslandMap(mapHost, {
                live: { day: 1, band: 'early', gag: { script: 'FISHY.ADS', tagId: 5 } },
                today: 1,
                gagName: () => 'Johnny fishes',
                makeCard: ({ name }) => {
                    const card = childDoc.createElement('div');
                    card.textContent = name;
                    return card;
                },
                onStep: vi.fn(),
            });
            assertAllOwnedBy(mapHost, childDoc);

            const stepperHost = childDoc.createElement('div');
            childDoc.body.appendChild(stepperHost);
            renderStoryStepper(stepperHost, {
                step: { level: 'home', day: 1, band: 'early', gag: null },
                live: { day: 1, band: 'early', gag: null },
                gagName: () => 'Johnny fishes',
                onStep: vi.fn(),
                onLive: vi.fn(),
            });
            assertAllOwnedBy(stepperHost, childDoc);

            const textHost = childDoc.createElement('p');
            appendNames(textHost, 'After "CASTS LINE" finishes');
            assertAllOwnedBy(textHost, childDoc);

            for (const link of renderSourceLinks('FISHY.ADS', childDoc)) {
                expect(link.ownerDocument).toBe(childDoc);
            }

            expect(document.body.childElementCount).toBe(0);
        } finally {
            dialog.destroy();
        }
        expect(childDoc.getElementById('scene-flow-overlay')).toBeNull();
        expect(childDoc.getElementById('timeline-clock-notice')).toBeNull();
    });

    it('runs loading screen in a secondary document without removing global cover', async () => {
        vi.useFakeTimers();
        document.body.innerHTML = '<div id="jc-loading"></div>';
        const childDoc = document.implementation.createHTMLDocument('child');
        childDoc.body.innerHTML =
            '<div id="jc-loading"><div class="jc-loading-bar" aria-valuenow="0"></div></div><div id="start-overlay"></div>';

        const uiState = createJohnnyUIState();
        const done = runLoadingScreen({ doc: childDoc, art: [], uiState });
        uiState.setOverlay('title');
        await vi.advanceTimersByTimeAsync(400);
        await done;

        expect(childDoc.getElementById('jc-loading')).toBeNull();
        expect(document.getElementById('jc-loading')).not.toBeNull();
    });

    it('isolates event listeners, media queries, computed styles, and cross-realm guards to the owning window', () => {
        const iframe = document.createElement('iframe');
        document.body.appendChild(iframe);
        try {
            const frameDoc = iframe.contentDocument!;
            const frameWin = iframe.contentWindow! as Window & typeof globalThis;
            frameDoc.body.innerHTML = '<div id="root"><canvas></canvas></div><div id="sibling"></div>';

            // 1. Settings dialog listens to frameWin keydown and isolates frameDoc HTMLElement siblings.
            const settingsState = createJohnnyUIState();
            const settingsDialog = createSettingsDialog({
                uiState: settingsState,
                onRestart: vi.fn(),
                doc: frameDoc,
            });
            try {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
                expect(settingsState.getState().activeDialog).toBe('none');

                frameWin.dispatchEvent(new frameWin.KeyboardEvent('keydown', { key: 's', bubbles: true }));
                expect(settingsState.getState().activeDialog).toBe('settings');
                expect(frameDoc.getElementById('sibling')!.inert).toBe(true);
            } finally {
                settingsDialog.destroy();
            }

            // 2. Floating cog listens to frameWin mousemove, ignoring global window mousemove.
            const cog = createFloatingCog({
                id: 'frame-cog',
                icon: '⚙',
                label: 'Options',
                shortcut: 'S',
                isOpen: () => false,
                onOpen: vi.fn(),
                doc: frameDoc,
            });
            try {
                window.dispatchEvent(new MouseEvent('mousemove'));
                expect(cog.element.classList.contains('is-visible')).toBe(false);
                frameWin.dispatchEvent(new frameWin.MouseEvent('mousemove'));
                expect(cog.element.classList.contains('is-visible')).toBe(true);
            } finally {
                cog.destroy();
            }

            // 3. Timeline dialog listens to frameWin keydown and handles cross-realm Node checks in About box.
            const timelineState = createJohnnyUIState();
            const preferences = createPreferencesStore({ storage: createMemoryStorage() });
            const timeline = createTimelineDialog({
                uiState: timelineState,
                preferences,
                doc: frameDoc,
            });
            try {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
                expect(timelineState.getState().activeDialog).toBe('none');
                frameWin.dispatchEvent(new frameWin.KeyboardEvent('keydown', { key: 't', bubbles: true }));
                expect(timelineState.getState().activeDialog).toBe('timeline');

                const about = frameDoc.getElementById('scene-flow-about') as HTMLDetailsElement;
                about.open = true;
                frameDoc.getElementById('scene-flow-modal')!.click();
                expect(about.open).toBe(false);
            } finally {
                timeline.destroy();
            }

            // 4. isolateDialog skips cross-realm SVGElement and isolates cross-realm HTMLElement.
            const svg = frameDoc.createElementNS('http://www.w3.org/2000/svg', 'svg');
            const overlay = frameDoc.createElement('div');
            frameDoc.body.append(svg, overlay);
            const release = isolateDialog(overlay);
            try {
                expect((svg as unknown as { inert?: boolean }).inert).toBeUndefined();
                expect(frameDoc.getElementById('sibling')!.inert).toBe(true);
            } finally {
                release();
                svg.remove();
                overlay.remove();
            }

            // 5. playStepEntrance respects frameWin.matchMedia('(prefers-reduced-motion: reduce)').
            vi.stubGlobal('matchMedia', () => ({ matches: false }));
            Object.defineProperty(frameWin, 'matchMedia', {
                configurable: true,
                value: vi.fn(() => ({ matches: true })),
            });
            const stepRoot = frameDoc.createElement('section');
            stepRoot.innerHTML = '<div class="story-steps-grid"><button></button></div>';
            stepRoot.animate = vi.fn();
            const btn = stepRoot.querySelector('button')!;
            btn.animate = vi.fn();
            frameDoc.body.appendChild(stepRoot);
            playStepEntrance(stepRoot, { direction: 'forward' });
            expect(btn.animate).not.toHaveBeenCalled();

            // 6. Viewport scaler and restingTop use frameWin metrics, computed styles, and resize events.
            Object.defineProperty(frameWin, 'innerWidth', { configurable: true, value: 1600 });
            Object.defineProperty(frameWin, 'innerHeight', { configurable: true, value: 1200 });
            const frameComputedSpy = vi.spyOn(frameWin, 'getComputedStyle');
            const deck = frameDoc.createElement('div');
            deck.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
            frameDoc.body.appendChild(deck);
            restingTop(deck);
            expect(frameComputedSpy).toHaveBeenCalledWith(deck);

            const scaler = createViewportScaler({
                getScaleMode: () => 'freeform',
                uiState: createJohnnyUIState(),
                doc: frameDoc,
            });
            try {
                const frameRoot = frameDoc.getElementById('root')!;
                scaler.applyLayout();
                expect(frameRoot.style.transform).toBe('scale(2.5)');

                Object.defineProperty(frameWin, 'innerWidth', { configurable: true, value: 640 });
                Object.defineProperty(frameWin, 'innerHeight', { configurable: true, value: 480 });
                window.dispatchEvent(new Event('resize'));
                expect(frameRoot.style.transform).toBe('scale(2.5)');

                frameWin.dispatchEvent(new frameWin.Event('resize'));
                expect(frameRoot.style.transform).toBe('scale(1)');
            } finally {
                scaler.destroy();
            }
        } finally {
            iframe.remove();
        }
    });
});
