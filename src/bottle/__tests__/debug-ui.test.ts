// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const processMocks = vi.hoisted(() => ({
    stopProcess: vi.fn(),
    debug: {
        getState: vi.fn(),
        jumpToScene: vi.fn(),
        setNightMode: vi.fn(),
        refreshBackground: vi.fn(),
        saveTrace: vi.fn(),
    },
}));

vi.mock('../../dgds/hosts/browser-process.ts', () => ({
    __DEBUG__: processMocks.debug,
    stopProcess: processMocks.stopProcess,
}));

import { setupDebugUI, type DebugUIHandle, type SetupDebugUIOptions } from '../debug-ui.ts';
import { createBottleSessionController, type BottleStorageAdapter } from '../game-package.ts';
import { diagnostics } from '../../dgds/hosts/browser-diagnostics.ts';
import { browserLogger, createBrowserLogger } from '../../dgds/hosts/browser-logger.ts';
import { createMemoryStorage } from '../../dgds/utils/memory-storage.ts';
import type { ResourceProvider } from '../../dgds/resource-provider.ts';

const makeResourceProvider = (
    scriptNames = ['ACTIVITY.ADS', 'FISHING.ADS', 'JOHNNY.ADS', 'MARY.ADS', 'STAND.ADS', 'VISITOR.ADS'],
): ResourceProvider => ({
    names: () => scriptNames,
    resolve: () => ({ scenes: [{ tagId: { id: 1, description: 'Test scene' } }] }) as never,
});

describe('developer sequence controls', () => {
    let storage: BottleStorageAdapter;
    const handles: DebugUIHandle[] = [];

    const mountDebugUI = (options: SetupDebugUIOptions = {}): DebugUIHandle => {
        const handle = setupDebugUI(options);
        handles.push(handle);
        return handle;
    };

    beforeEach(() => {
        vi.clearAllMocks();
        document.body.innerHTML = '';
        storage = createMemoryStorage();
        diagnostics.setMode('off');
        browserLogger.clear();
        processMocks.debug.getState.mockReturnValue({
            data: { name: 'ACTIVITY.ADS' },
            resourceProvider: makeResourceProvider(),
        });
    });

    afterEach(() => {
        while (handles.length > 0) {
            handles.pop()?.destroy();
        }
        browserLogger.clear();
        vi.restoreAllMocks();
    });

    it('separates one-scene preview from an anchored faithful sequence', () => {
        const preview = { script: 'ACTIVITY.ADS', tagId: 1, preview: true };
        const session = createBottleSessionController({ stopRuntime: processMocks.stopProcess });
        const onStageHashChange = vi.fn();
        const sequenceTools = {
            preview: vi.fn(() => preview),
            planFrom: vi.fn(),
            describe: vi.fn(() => ({ fixedDay: null, final: false, first: false, action: 'starting-event' })),
            status: vi.fn(() => ({
                storyDay: 4,
                current: 0,
                total: 7,
                remaining: 7,
                next: { script: 'ACTIVITY.ADS', tagId: 1 },
                final: { script: 'MARY.ADS', tagId: 3 },
                lowTide: false,
            })),
        };
        mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            debugStoryDayKey: 'jc-debug-story-day',
            dayCount: 11,
            session,
            onStageHashChange,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        const day = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        day.value = '4';
        day.dispatchEvent(new Event('change'));
        const mode = document.querySelector('[data-debug-control="playback-mode"]') as HTMLSelectElement;
        mode.value = 'preview';
        mode.dispatchEvent(new Event('change'));
        const buttons = [...document.querySelectorAll('#debug-menu button')] as HTMLButtonElement[];
        const start = buttons.find((button) => button.textContent === 'Start Debug Run')!;
        start.click();

        expect(sequenceTools.preview).toHaveBeenCalledWith('ACTIVITY.ADS', 1, { storyDay: 4 });
        expect(session.takeNextSelectionOverride()).toBe(preview);
        expect(onStageHashChange).toHaveBeenCalledWith('#stage=ACTIVITY.ADS:1&day=4&mode=preview');
        expect(processMocks.stopProcess).toHaveBeenCalledWith('script_override');
        expect((document.querySelector('[data-debug-status="scene-context"]') as HTMLElement).textContent).toContain(
            'Play Test scene once, then resume the current chapter',
        );

        mode.value = 'sequence';
        mode.dispatchEvent(new Event('change'));
        start.click();
        expect(sequenceTools.planFrom).toHaveBeenCalledWith('ACTIVITY.ADS', 1, { storyDay: 4 });
        expect(session.takeNextSelectionOverride()).toBeNull();
        expect(onStageHashChange).toHaveBeenLastCalledWith('#stage=ACTIVITY.ADS:1&day=4&mode=sequence');
        expect((document.querySelector('[data-debug-status="action-feedback"]') as HTMLElement).textContent).toContain(
            'Complete-chapter run started',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).textContent).toContain(
            'Chapter 4 · 7 events queued',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).textContent).toContain(
            'First: ACTIVITY.ADS #1',
        );
        expect(
            (document.querySelector('[data-debug-status="sequence"]') as HTMLElement).classList.contains(
                'debug-status-box',
            ),
        ).toBe(true);
        expect(day.parentElement!.querySelector('span')!.textContent).toBe('Simulated day for this run');
    });

    it('separates debug-run context from saved normal-playback progress', () => {
        const sequenceTools = {
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn(() => null),
            getStoryDay: vi.fn(() => 6),
            setStoryDay: vi.fn((day: number) => day),
        };
        mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            debugStoryDayKey: 'jc-debug-story-day',
            dayCount: 11,
        });

        expect((document.querySelector('[data-debug-section="debug-run"]') as HTMLElement).textContent).toBe(
            'Debug Run',
        );
        expect(
            (document.querySelector('[data-debug-section="saved-story-progress"] div') as HTMLElement).textContent,
        ).toBe('Saved Story Progress');
        expect((document.querySelector('[data-debug-row="story-day"] span') as HTMLElement).textContent).toBe(
            'Simulated day for this run',
        );
        expect((document.querySelector('[data-debug-row="story-day-control"] span') as HTMLElement).textContent).toBe(
            'Saved day for normal playback',
        );
        expect((document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement).value).toBe('6');
        expect((document.querySelector('[data-debug-control="story-day-value"]') as HTMLInputElement).value).toBe('6');
        expect(
            (document.querySelector('[data-debug-control="use-saved-story-day"]') as HTMLButtonElement).disabled,
        ).toBe(true);
    });

    it('preserves a debug override and can explicitly resync it to saved progress', () => {
        storage.setItem('jc-debug-story-day', '3');
        const sequenceTools = {
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn(() => null),
            getStoryDay: vi.fn(() => 6),
            setStoryDay: vi.fn(),
        };
        mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            debugStoryDayKey: 'jc-debug-story-day',
            dayCount: 11,
        });

        const simulated = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        const useSaved = document.querySelector('[data-debug-control="use-saved-story-day"]') as HTMLButtonElement;
        expect(simulated.value).toBe('3');
        expect(useSaved.disabled).toBe(false);

        useSaved.click();
        expect(simulated.value).toBe('6');
        expect(useSaved.disabled).toBe(true);
        expect(storage.getItem('jc-debug-story-day')).toBeNull();
        expect(sequenceTools.setStoryDay).not.toHaveBeenCalled();
    });

    it('saved-day controls change future playback without changing the simulated run', () => {
        const sequenceTools = {
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn(() => null),
            getStoryDay: vi.fn(() => 4),
            setStoryDay: vi.fn(() => 7),
        };
        mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            debugStoryDayKey: 'jc-debug-story-day',
            dayCount: 11,
        });
        const simulated = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        const saved = document.querySelector('[data-debug-control="story-day-value"]') as HTMLInputElement;
        saved.value = '7';
        (
            [...document.querySelectorAll('#debug-menu button')].find(
                (button) => (button as HTMLButtonElement).textContent === 'Set',
            ) as HTMLButtonElement
        ).click();

        expect(sequenceTools.setStoryDay).toHaveBeenCalledWith(7);
        expect(saved.value).toBe('7');
        expect(simulated.value).toBe('4');
        expect(
            (document.querySelector('[data-debug-control="use-saved-story-day"]') as HTMLButtonElement).disabled,
        ).toBe(false);
    });

    it('shows the trace build identity and left-anchors native resizing', () => {
        mountDebugUI();
        const panel = document.querySelector('#debug-menu') as HTMLElement;
        vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({
            left: 900,
            top: 10,
            right: 1338,
            bottom: 700,
            width: 438,
            height: 690,
            x: 900,
            y: 10,
            toJSON: () => ({}),
        });

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        const build = document.querySelector('[data-debug-status="build"]') as HTMLElement;
        expect(build.textContent).toMatch(/^Build (?!undefined$).+/);
        expect(build.title).toContain(build.textContent.replace('Build ', ''));
        expect(panel.classList.contains('is-open')).toBe(true);
        expect(panel.getAttribute('aria-hidden')).toBe('false');
        expect(panel.style.left).toBe('900px');
        expect(panel.style.right).toBe('auto');
    });

    it('restores standard and verbose console controls in the panel', () => {
        mountDebugUI();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        const mode = document.querySelector('[data-debug-control="diagnostics-mode"]') as HTMLSelectElement;

        expect([...mode.options].map((option) => [option.value, option.textContent])).toEqual([
            ['on', 'Standard logs'],
            ['verbose', 'Verbose logs'],
        ]);
        expect(mode.value).toBe('on');

        mode.value = 'verbose';
        mode.dispatchEvent(new Event('change'));
        expect(diagnostics.mode).toBe('verbose');

        diagnostics.setMode('on');
        expect(mode.value).toBe('on');
    });

    it('reflects and changes the active host-owned night state', () => {
        processMocks.debug.getState.mockReturnValue({
            titleState: { night: true },
            data: { name: 'ACTIVITY.ADS' },
            resourceProvider: {
                resolve: () => ({ scenes: [{ tagId: { id: 1, description: 'Test scene' } }] }),
            },
        });
        mountDebugUI();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        const checkbox = document.querySelector('[data-debug-control="night-mode"]') as HTMLInputElement;
        expect(checkbox.checked).toBe(true);
        checkbox.checked = false;
        checkbox.dispatchEvent(new Event('change'));
        expect(processMocks.debug.setNightMode).toHaveBeenCalledWith(false);
    });

    it('delegates sequence interruption atomically when the browser host provides it', () => {
        const startRun = vi.fn();
        const session = createBottleSessionController({ stopRuntime: processMocks.stopProcess });
        const sequenceTools = {
            startRun,
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn(() => null),
        };
        mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            dayCount: 11,
            session,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        const day = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        day.value = '3';
        const start = [...document.querySelectorAll('#debug-menu button')].find(
            (button) => (button as HTMLButtonElement).textContent === 'Start Debug Run',
        ) as HTMLButtonElement;
        start.click();

        expect(startRun).toHaveBeenCalledWith({
            mode: 'sequence',
            script: 'ACTIVITY.ADS',
            tagId: 1,
            storyDay: 3,
        });
        expect(processMocks.stopProcess).not.toHaveBeenCalled();
        expect(session.takeNextSelectionOverride()).toBeNull();
    });

    it('locks story-gated solo finales to their recovered day and explains the one-event plan', () => {
        const sequenceTools = {
            preview: vi.fn(),
            planFrom: vi.fn(),
            status: vi.fn(() => null),
            describe: vi.fn(() => ({ fixedDay: 11, final: true, first: true, action: 'solo-finale' })),
        };
        mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            dayCount: 11,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        const day = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        expect(day.value).toBe('11');
        expect(day.disabled).toBe(true);
        expect(
            (document.querySelector('[data-debug-row="story-day"]') as HTMLElement).classList.contains('is-hidden'),
        ).toBe(true);
        expect((document.querySelector('[data-debug-status="scene-context"]') as HTMLElement).textContent).toContain(
            'Run plan: Chapter 11 — Test scene only',
        );
        expect((document.querySelector('[data-debug-status="fixed-chapter"]') as HTMLElement).textContent).toBe(
            'Fixed by this scene.',
        );
        expect(
            [...document.querySelectorAll('#debug-menu button')].map(
                (button) => (button as HTMLButtonElement).textContent,
            ),
        ).toContain('Start Debug Run');
    });

    it('labels selected controls separately from live playback', () => {
        const statusListeners = new Set<() => void>();
        const publishStatus = () => {
            for (const listener of statusListeners) listener();
        };
        const resourceProvider = {
            names: () => ['ACTIVITY.ADS', 'FISHING.ADS', 'JOHNNY.ADS', 'MARY.ADS', 'STAND.ADS', 'VISITOR.ADS'],
            resolve: (name: string) =>
                ({
                    scenes: [
                        {
                            tagId: {
                                id: name === 'FISHING.ADS' ? 2 : 1,
                                description: 'Test scene',
                            },
                        },
                    ],
                }) as never,
        };
        processMocks.debug.getState.mockReturnValue({
            data: { name: 'ACTIVITY.ADS' },
            resourceProvider,
        });
        const sequenceTools = {
            preview: vi.fn(),
            planFrom: vi.fn(),
            describe: vi.fn(() => ({ fixedDay: null, action: 'ending-finale' })),
            status: vi.fn((): Record<string, unknown> => ({
                storyDay: 2,
                current: 3,
                total: 8,
                remaining: 5,
                active: { script: 'FISHING.ADS', tagId: 2 },
                next: { script: 'MARY.ADS', tagId: 1 },
                final: { script: 'JOHNNY.ADS', tagId: 4 },
                lowTide: true,
            })),
            subscribeStatus: vi.fn((listener: () => void) => {
                statusListeners.add(listener);
                listener();
                return () => statusListeners.delete(listener);
            }),
        };
        mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider,
            storage,
            dayCount: 11,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        expect((document.querySelector('[data-debug-section="debug-run"]') as HTMLElement).textContent).toBe(
            'Debug Run',
        );
        expect((document.querySelector('[data-debug-section="playback"]') as HTMLElement).textContent).toBe(
            'Now playing — host event',
        );
        expect((document.querySelector('[data-debug-status="scene-context"]') as HTMLElement).textContent).toContain(
            'compatible events → Test scene finale',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).textContent).toContain(
            'Chapter 2 · Event 3 of 8',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).textContent).toContain(
            'Host event: FISHING.ADS #2',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).textContent).toContain(
            'Next: MARY.ADS #1 · 5 remaining',
        );
        expect((document.querySelector('[data-debug-control="follow-playback"]') as HTMLInputElement).checked).toBe(
            true,
        );
        expect((document.querySelectorAll('select')[0] as HTMLSelectElement).value).toBe('FISHING.ADS');
        expect((document.querySelectorAll('select')[1] as HTMLSelectElement).value).toBe('2');
        expect((document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement).value).toBe('2');

        sequenceTools.status.mockReturnValue({
            storyDay: 2,
            current: 4,
            total: 8,
            remaining: 4,
            active: { script: 'MARY.ADS', tagId: 1 },
            next: { script: 'VISITOR.ADS', tagId: 3 },
            final: { script: 'JOHNNY.ADS', tagId: 4 },
            lowTide: true,
        });
        publishStatus();
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).textContent).toContain(
            'Host event: MARY.ADS #1',
        );
        expect((document.querySelectorAll('select')[0] as HTMLSelectElement).value).toBe('MARY.ADS');
        expect((document.querySelectorAll('select')[1] as HTMLSelectElement).value).toBe('1');

        document.querySelectorAll('select')[0]!.dispatchEvent(new Event('pointerdown'));
        expect((document.querySelector('[data-debug-control="follow-playback"]') as HTMLInputElement).checked).toBe(
            false,
        );
        sequenceTools.status.mockReturnValue({
            storyDay: 2,
            current: 5,
            total: 8,
            remaining: 3,
            active: { script: 'VISITOR.ADS', tagId: 1 },
            next: { script: 'JOHNNY.ADS', tagId: 4 },
            final: { script: 'JOHNNY.ADS', tagId: 4 },
            lowTide: true,
        });
        publishStatus();
        expect((document.querySelectorAll('select')[0] as HTMLSelectElement).value).toBe('MARY.ADS');

        const follow = document.querySelector('[data-debug-control="follow-playback"]') as HTMLInputElement;
        follow.checked = true;
        follow.dispatchEvent(new Event('change'));
        expect((document.querySelectorAll('select')[0] as HTMLSelectElement).value).toBe('VISITOR.ADS');

        sequenceTools.status.mockReturnValue({
            storyDay: 3,
            current: 6,
            total: 8,
            remaining: 2,
            active: { script: 'STAND.ADS', tagId: 1 },
            next: { script: 'JOHNNY.ADS', tagId: 4 },
            final: { script: 'JOHNNY.ADS', tagId: 4 },
            lowTide: false,
        });
        publishStatus();
        expect((document.querySelectorAll('select')[0] as HTMLSelectElement).value).toBe('STAND.ADS');
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).textContent).toContain(
            'Host event: STAND.ADS #1',
        );
    });

    it('identifies a selected-scene preview separately from the sequence it will resume', () => {
        const sequenceTools = {
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn(() => ({
                storyDay: 4,
                current: 1,
                total: 1,
                remaining: 0,
                active: { script: 'VISITOR.ADS', tagId: 1 },
                next: null,
                final: { script: 'VISITOR.ADS', tagId: 1 },
                lowTide: false,
                preview: true,
                resume: {
                    storyDay: 4,
                    next: { script: 'COCONUT.ADS', tagId: 6 },
                },
            })),
        };

        mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            dayCount: 11,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).textContent).toBe(
            'Selected-scene preview\nHost event: VISITOR.ADS #1\nResume: Chapter 4 · Next COCONUT.ADS #6',
        );
    });

    it('discovers custom-extension scripts dynamically, does not mutate globals, and supports opt-in debug adapter', () => {
        const onDebugAdapterReady = vi.fn();
        const onStageHashChange = vi.fn();
        const resourceProvider = makeResourceProvider(['INTRO.SCR', 'BETA.SCN', 'ALPHA.SCN', 'MUSIC.SND']);
        processMocks.debug.getState.mockReturnValue({
            data: { name: 'ALPHA.SCN' },
            resourceProvider,
        });
        mountDebugUI({
            resourceProvider,
            scriptExtensions: ['.SCN'],
            dayCount: 5,
            storage,
            onStageHashChange,
            initialStageHash: '#stage=BETA.SCN:1&day=4&mode=preview',
            sequenceTools: {
                preview: vi.fn(() => ({ script: 'BETA.SCN', tagId: 1, preview: true })),
                planFrom: vi.fn(),
                startRun: vi.fn(),
                describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
                status: vi.fn(() => null),
            } as never,
            onDebugAdapterReady,
        });

        const scriptSelect = document.querySelectorAll('#debug-menu select')[0] as HTMLSelectElement;
        expect([...scriptSelect.options].map((option) => option.value)).toEqual(['ALPHA.SCN', 'BETA.SCN']);
        expect(scriptSelect.value).toBe('BETA.SCN');

        const daySelect = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        expect([...daySelect.options].map((option) => option.value)).toEqual(['1', '2', '3', '4', '5']);
        expect(daySelect.value).toBe('4');

        expect((window as unknown as Record<string, unknown>).__DGDS__).toBeUndefined();
        expect((window as unknown as Record<string, unknown>).__NEXT_SCRIPT_OVERRIDE__).toBeUndefined();
        expect(onDebugAdapterReady).toHaveBeenCalledWith(processMocks.debug);
    });

    it('matches initialStageHash and active playback scripts case-insensitively when lowercase names arrive late', () => {
        const statusListeners = new Set<() => void>();
        const publishStatus = () => {
            for (const listener of statusListeners) listener();
        };
        const lateProvider: ResourceProvider = {
            names: () => ['alpha.scn', 'zeta.cmd', 'ignore.ads'],
            resolve: (name: string) =>
                ({
                    scenes: [
                        { tagId: { id: 1, description: `${name} intro` } },
                        ...(name === 'zeta.cmd' ? [{ tagId: { id: 5, description: 'Zeta target' } }] : []),
                    ],
                }) as never,
        };
        processMocks.debug.getState.mockReturnValue({
            data: { name: 'alpha.scn' },
            resourceProvider: lateProvider,
        });
        const sequenceTools = {
            preview: vi.fn(),
            planFrom: vi.fn(),
            startRun: vi.fn(),
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn<() => Record<string, unknown> | null>(() => null),
            subscribeStatus: vi.fn((listener: () => void) => {
                statusListeners.add(listener);
                return () => statusListeners.delete(listener);
            }),
        };

        mountDebugUI({
            resourceProvider: null,
            scriptExtensions: ['.SCN', '.CMD'],
            dayCount: 4,
            storage,
            initialStageHash: '#stage=zeta.cmd:5&day=2&mode=preview',
            sequenceTools: sequenceTools as never,
        });

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        const scriptSelect = document.querySelectorAll('#debug-menu select')[0] as HTMLSelectElement;
        const sceneSelect = document.querySelectorAll('#debug-menu select')[1] as HTMLSelectElement;
        const daySelect = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;

        expect([...scriptSelect.options].map((option) => option.value)).toEqual(['alpha.scn', 'zeta.cmd']);
        expect(scriptSelect.value).toBe('zeta.cmd');
        expect(sceneSelect.value).toBe('5');
        expect(daySelect.value).toBe('2');

        const follow = document.querySelector('[data-debug-control="follow-playback"]') as HTMLInputElement;
        follow.checked = true;
        sequenceTools.status.mockReturnValue({
            storyDay: 3,
            current: 1,
            total: 2,
            remaining: 1,
            active: { script: 'ALPHA.SCN', tagId: 1 },
            next: null,
            final: { script: 'ALPHA.SCN', tagId: 1 },
        });
        publishStatus();

        expect(scriptSelect.value).toBe('alpha.scn');
        expect(sceneSelect.value).toBe('1');
        expect(daySelect.value).toBe('3');
    });

    it('falls back to getStoryDay() for empty or out-of-range stored debug day without adding out-of-range options', () => {
        storage.setItem('jc-debug-story-day', '');
        mountDebugUI({
            resourceProvider: makeResourceProvider(),
            storage,
            debugStoryDayKey: 'jc-debug-story-day',
            dayCount: 4,
            sequenceTools: {
                describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
                status: vi.fn(() => null),
                getStoryDay: vi.fn(() => 3),
            } as never,
        });

        const emptyFallbackDay = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        expect(emptyFallbackDay.value).toBe('3');

        handles.pop()?.destroy();
        storage.setItem('jc-debug-story-day', '9');
        mountDebugUI({
            resourceProvider: makeResourceProvider(),
            storage,
            debugStoryDayKey: 'jc-debug-story-day',
            dayCount: 4,
            sequenceTools: {
                describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
                status: vi.fn(() => null),
                getStoryDay: vi.fn(() => 3),
            } as never,
        });

        const outOfRangeDay = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        expect([...outOfRangeDay.options].map((option) => option.value)).toEqual(['1', '2', '3', '4']);
        expect(outOfRangeDay.value).toBe('3');
    });

    it('pushes sequence status updates via subscribeStatus without polling setInterval', () => {
        const setIntervalSpy = vi.spyOn(window, 'setInterval');
        const statusListeners = new Set<(status: Record<string, unknown> | null) => void>();
        const publishStatus = (status: Record<string, unknown> | null) => {
            for (const listener of statusListeners) listener(status);
        };
        const sequenceTools = {
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn(() => null),
            subscribeStatus: vi.fn((listener: (status: Record<string, unknown> | null) => void) => {
                statusListeners.add(listener);
                return () => statusListeners.delete(listener);
            }),
        };

        mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            dayCount: 11,
        });

        expect(setIntervalSpy).not.toHaveBeenCalled();

        publishStatus({
            storyDay: 5,
            current: 2,
            total: 4,
            remaining: 2,
            active: { script: 'FISHING.ADS', tagId: 1 },
            next: { script: 'MARY.ADS', tagId: 1 },
            final: { script: 'JOHNNY.ADS', tagId: 1 },
            lowTide: false,
        });

        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).textContent).toContain(
            'Chapter 5 · Event 2 of 4',
        );
    });

    it('renders buffered and live browserLogger entries without monkey-patching global console', () => {
        const origLog = console.log;
        const origWarn = console.warn;
        const origError = console.error;
        const logSource = createBrowserLogger({ forwardToConsole: false });
        logSource.log('buffered before open');

        const handle = mountDebugUI({ logSource });

        expect(console.log).toBe(origLog);
        expect(console.warn).toBe(origWarn);
        expect(console.error).toBe(origError);

        // Diagnostics off -> console log area stays empty
        logSource.warn('ignored while off');
        const consoleArea = document.querySelector('#debug-menu .debug-console') as HTMLElement;
        expect(consoleArea.children).toHaveLength(0);

        handle.open();
        // Buffered entries emitted prior to open() appear once diagnostics enables
        expect(consoleArea.children).toHaveLength(2);
        expect(consoleArea.children[0]!.classList.contains('debug-log-line--log')).toBe(true);
        expect((consoleArea.children[0] as HTMLElement).textContent).toBe('buffered before open');
        expect(consoleArea.children[1]!.classList.contains('debug-log-line--warn')).toBe(true);
        expect((consoleArea.children[1] as HTMLElement).textContent).toBe('ignored while off');

        logSource.error('live failure');
        expect(consoleArea.children).toHaveLength(3);
        expect(consoleArea.children[2]!.classList.contains('debug-log-line--error')).toBe(true);
        expect((consoleArea.children[2] as HTMLElement).textContent).toBe('live failure');

        logSource.clear();
        expect(consoleArea.children).toHaveLength(0);
    });

    it('does not evict or re-append existing DOM nodes on repeat open() when custom logSource holds > 500 entries', () => {
        const logSource = createBrowserLogger({ maxEntries: 505, forwardToConsole: false });
        for (let i = 1; i <= 505; i += 1) {
            logSource.log(`entry-${i}`);
        }

        const handle = mountDebugUI({ logSource });
        const consoleArea = document.querySelector('#debug-menu .debug-console') as HTMLElement;

        handle.open();
        expect(consoleArea.children).toHaveLength(500);
        expect((consoleArea.firstElementChild as HTMLElement).textContent).toBe('entry-6');
        expect((consoleArea.lastElementChild as HTMLElement).textContent).toBe('entry-505');

        const firstNode = consoleArea.firstElementChild;
        const lastNode = consoleArea.lastElementChild;
        const appendChildSpy = vi.spyOn(consoleArea, 'appendChild');

        handle.open();
        diagnostics.setMode('verbose');
        diagnostics.setMode('on');

        expect(appendChildSpy).not.toHaveBeenCalled();
        expect(consoleArea.children).toHaveLength(500);
        expect(consoleArea.firstElementChild).toBe(firstNode);
        expect(consoleArea.lastElementChild).toBe(lastNode);
    });

    it('guards D shortcut against modifier keys and text inputs while allowing buttons and links', () => {
        mountDebugUI();
        const panel = document.querySelector('#debug-menu') as HTMLElement;

        const input = document.createElement('input');
        const select = document.createElement('select');
        const textarea = document.createElement('textarea');
        const editable = document.createElement('div');
        editable.setAttribute('contenteditable', 'true');
        const button = document.createElement('button');
        const anchor = document.createElement('a');
        document.body.append(input, select, textarea, editable, button, anchor);

        for (const target of [input, select, textarea, editable]) {
            target.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
            expect(panel.classList.contains('is-open')).toBe(false);
        }

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', metaKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', altKey: true }));
        expect(panel.classList.contains('is-open')).toBe(false);

        button.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
        expect(panel.classList.contains('is-open')).toBe(true);

        anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'D', bubbles: true }));
        expect(panel.classList.contains('is-open')).toBe(false);

        // Ignored while a modal dialog is open or panel is inert, but allowed when modal wrapper is aria-hidden
        const closedOverlay = document.createElement('div');
        closedOverlay.setAttribute('aria-hidden', 'true');
        const hiddenDialog = document.createElement('div');
        hiddenDialog.setAttribute('role', 'dialog');
        hiddenDialog.setAttribute('aria-modal', 'true');
        closedOverlay.appendChild(hiddenDialog);
        document.body.appendChild(closedOverlay);

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        expect(panel.classList.contains('is-open')).toBe(true);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        expect(panel.classList.contains('is-open')).toBe(false);

        closedOverlay.setAttribute('aria-hidden', 'false');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        expect(panel.classList.contains('is-open')).toBe(false);
        closedOverlay.remove();

        panel.inert = true;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        expect(panel.classList.contains('is-open')).toBe(false);
    });

    it('supports DebugUIHandle open/close/toggle and cleans up DOM, listeners, and subscriptions on destroy', () => {
        const unsubStatus = vi.fn();
        const unsubLogs = vi.fn();
        const unsubClear = vi.fn();
        const logSource = {
            getEntries: () => [],
            subscribe: vi.fn(() => unsubLogs),
            subscribeClear: vi.fn(() => unsubClear),
        };
        const sequenceTools = {
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn(() => null),
            subscribeStatus: vi.fn(() => unsubStatus),
        };

        const handle = mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            logSource,
        });
        const panel = document.querySelector('#debug-menu') as HTMLElement;
        expect(panel.classList.contains('is-open')).toBe(false);

        handle.open();
        expect(panel.classList.contains('is-open')).toBe(true);
        expect(panel.getAttribute('aria-hidden')).toBe('false');

        handle.close();
        expect(panel.classList.contains('is-open')).toBe(false);
        expect(panel.getAttribute('aria-hidden')).toBe('true');

        handle.toggle();
        expect(panel.classList.contains('is-open')).toBe(true);

        const removeListenerSpy = vi.spyOn(window, 'removeEventListener');
        handle.destroy();
        expect(document.querySelector('#debug-menu')).toBeNull();
        expect(sequenceTools.subscribeStatus).toHaveBeenCalledTimes(2);
        expect(unsubStatus).toHaveBeenCalledTimes(2);
        expect(unsubLogs).toHaveBeenCalledOnce();
        expect(unsubClear).toHaveBeenCalledOnce();
        expect(removeListenerSpy).toHaveBeenCalledWith('mousemove', expect.any(Function));
        expect(removeListenerSpy).toHaveBeenCalledWith('mouseup', expect.any(Function));
        expect(removeListenerSpy).toHaveBeenCalledWith('keydown', expect.any(Function));

        // Post-destroy calls are safe no-ops
        handle.open();
        handle.close();
        handle.toggle();
        handle.destroy();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        expect(document.querySelector('#debug-menu')).toBeNull();
    });

    it('updates panel position while dragging the title bar and stops on mouseup', () => {
        mountDebugUI();
        const panel = document.querySelector('#debug-menu') as HTMLElement;
        const title = panel.querySelector('.debug-menu-title') as HTMLElement;
        vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({
            left: 120,
            top: 40,
            right: 520,
            bottom: 340,
            width: 400,
            height: 300,
            x: 120,
            y: 40,
            toJSON: () => ({}),
        });

        title.dispatchEvent(new MouseEvent('mousedown', { clientX: 200, clientY: 50, bubbles: true }));
        expect(panel.style.transition).toBe('none');
        expect(panel.style.right).toBe('auto');
        expect(panel.style.left).toBe('120px');
        expect(panel.style.top).toBe('40px');

        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 250, clientY: 90 }));
        expect(panel.style.left).toBe('170px');
        expect(panel.style.top).toBe('80px');

        window.dispatchEvent(new MouseEvent('mouseup'));
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 350, clientY: 190 }));
        expect(panel.style.left).toBe('170px');
        expect(panel.style.top).toBe('80px');
    });

    it('handles empty or invalid scene selection on Start Debug Run without throwing', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const startRun = vi.fn(() => {
            throw new RangeError('Unknown scene');
        });
        mountDebugUI({
            sequenceTools: {
                preview: vi.fn(),
                planFrom: vi.fn(),
                describe: vi.fn(() => null),
                status: vi.fn(() => null),
                startRun,
            } as never,
            resourceProvider: {
                names: () => ['ACTIVITY.ADS'],
                resolve: () => ({ scenes: [{ tagId: { id: 1, description: 'Scene 1' } }] }) as never,
            },
            storage,
        });

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        const startBtn = [...document.querySelectorAll('#debug-menu button')].find(
            (btn) => (btn as HTMLButtonElement).textContent === 'Start Debug Run',
        ) as HTMLButtonElement;
        const sceneSelect = document.querySelectorAll('#debug-menu select')[1] as HTMLSelectElement;

        // 1. Empty scene selection
        sceneSelect.replaceChildren();
        expect(() => startBtn.click()).not.toThrow();
        expect(startRun).not.toHaveBeenCalled();
        expect((document.querySelector('[data-debug-status="action-feedback"]') as HTMLElement).textContent).toContain(
            'valid script and scene',
        );

        // 2. Unknown scene throws inside startRun -> caught cleanly
        sceneSelect.replaceChildren(new Option('Bad', '999'));
        sceneSelect.value = '999';
        expect(() => startBtn.click()).not.toThrow();
        expect(startRun).toHaveBeenCalledOnce();
        expect((document.querySelector('[data-debug-status="action-feedback"]') as HTMLElement).textContent).toContain(
            'Unknown scene',
        );
        warnSpy.mockRestore();
    });

    it('guards invalid tagId and catches clipboard rejection on Copy Stage Link', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        const writeText = vi.fn(async () => {
            throw new DOMException('Clipboard denied', 'NotAllowedError');
        });
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });
        const onStageHashChange = vi.fn();

        try {
            mountDebugUI({
                sequenceTools: {
                    preview: vi.fn(),
                    planFrom: vi.fn(),
                    describe: vi.fn(() => null),
                    status: vi.fn(() => null),
                } as never,
                resourceProvider: {
                    names: () => ['ACTIVITY.ADS'],
                    resolve: () => ({ scenes: [{ tagId: { id: 4, description: 'Scene 4' } }] }) as never,
                },
                storage,
                onStageHashChange,
            });

            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
            const copyBtn = [...document.querySelectorAll('#debug-menu button')].find(
                (btn) => (btn as HTMLButtonElement).textContent === 'Copy Stage Link',
            ) as HTMLButtonElement;
            const sceneSelect = document.querySelectorAll('#debug-menu select')[1] as HTMLSelectElement;
            const feedback = document.querySelector('[data-debug-status="action-feedback"]') as HTMLElement;

            // 1. Empty / tagId < 1 does not emit #stage=... or touch clipboard
            sceneSelect.replaceChildren();
            copyBtn.click();
            await Promise.resolve();
            expect(onStageHashChange).not.toHaveBeenCalled();
            expect(writeText).not.toHaveBeenCalled();
            expect(feedback.textContent).toContain('valid script and scene');

            // 2. Valid scene updates hash and catches rejected clipboard write cleanly
            sceneSelect.replaceChildren(new Option('Scene 4', '4'));
            sceneSelect.value = '4';
            copyBtn.click();
            await vi.waitFor(() => {
                expect(feedback.textContent).toBe('Could not copy stage link to clipboard.');
            });
            expect(onStageHashChange).toHaveBeenCalledWith('#stage=ACTIVITY.ADS:4&day=1&mode=sequence');
            expect(writeText).toHaveBeenCalledOnce();
        } finally {
            if (origClipboard) Object.defineProperty(navigator, 'clipboard', origClipboard);
            else Reflect.deleteProperty(navigator, 'clipboard');
            warnSpy.mockRestore();
        }
    });

    it('ignores repeated D keydown events and syncs night-mode checkbox across sequence transitions', () => {
        const statusListeners = new Set<(status: Record<string, unknown> | null) => void>();
        const publishStatus = (status: Record<string, unknown> | null) => {
            for (const listener of statusListeners) listener(status);
        };
        processMocks.debug.getState.mockReturnValue({
            titleState: { night: false },
            data: { name: 'ACTIVITY.ADS' },
            resourceProvider: makeResourceProvider(),
        });
        const sequenceTools = {
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn(() => ({
                storyDay: 1,
                current: 1,
                total: 3,
                remaining: 2,
                night: false,
                active: { script: 'ACTIVITY.ADS', tagId: 1 },
            })),
            subscribeStatus: vi.fn((listener: (status: Record<string, unknown> | null) => void) => {
                statusListeners.add(listener);
                return () => {
                    statusListeners.delete(listener);
                };
            }),
        };
        const handle = mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
        });
        const panel = document.querySelector('#debug-menu') as HTMLElement;
        const nightCheckbox = document.querySelector('[data-debug-control="night-mode"]') as HTMLInputElement;

        // Repeat D keydown must not toggle panel open or closed
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', repeat: true }));
        expect(panel.classList.contains('is-open')).toBe(false);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', repeat: false }));
        expect(panel.classList.contains('is-open')).toBe(true);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', repeat: true }));
        expect(panel.classList.contains('is-open')).toBe(true);
        expect(nightCheckbox.checked).toBe(false);

        // Day -> Night -> Day sequence transitions update open panel's Night Mode checkbox
        publishStatus({
            storyDay: 2,
            current: 1,
            total: 3,
            remaining: 2,
            night: true,
            active: { script: 'MARY.ADS', tagId: 1 },
        });
        expect(nightCheckbox.checked).toBe(true);

        publishStatus({
            storyDay: 3,
            current: 1,
            total: 3,
            remaining: 2,
            night: false,
            active: { script: 'FISHING.ADS', tagId: 1 },
        });
        expect(nightCheckbox.checked).toBe(false);

        // Explicit Night Mode status subscription unsubscribes on destroy()
        handle.destroy();
        expect(statusListeners.size).toBe(0);
        publishStatus({
            storyDay: 4,
            current: 1,
            total: 3,
            remaining: 2,
            night: true,
            active: { script: 'MARY.ADS', tagId: 1 },
        });
        expect(nightCheckbox.checked).toBe(false);
    });

    it('syncs linkedStage help copy, external storyDay changes, late resourceProvider scenes, and optional lowTide labels', () => {
        let savedDay = 4;
        const currentStatus: Record<string, unknown> = {
            storyDay: 4,
            current: 1,
            total: 2,
            remaining: 1,
            active: { script: 'BRIDGE.ADS', tagId: 1 },
            next: { script: 'BRIDGE.ADS', tagId: 2 },
            final: { script: 'BRIDGE.ADS', tagId: 2 },
        };
        const resourceProvider: ResourceProvider = {
            names: () => ['BRIDGE.ADS'],
            resolve: () =>
                ({
                    scenes: [
                        { tagId: { id: 1, description: 'Bridge scene' }, script: [] },
                        { tagId: { id: 2, description: 'Bridge finale' }, script: [] },
                    ],
                }) as never,
        };
        processMocks.debug.getState.mockReturnValue({
            resourceProvider,
            data: { name: 'BRIDGE.ADS', scenes: [{ tagId: { id: 1, description: 'Bridge' } }] },
            currentScene: 0,
        });
        const sequenceTools = {
            status: vi.fn(() => currentStatus),
            getStoryDay: vi.fn(() => savedDay),
            startRun: vi.fn(),
            subscribeStatus: vi.fn(() => () => {}),
        };

        const firstHandle = mountDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider([]),
            storage,
            initialStageHash: '#stage=BRIDGE.ADS:1&day=2&mode=preview',
            dayCount: 11,
        });
        const followHelp = document.querySelector('#debug-menu .debug-help') as HTMLElement;
        expect(followHelp.textContent).toContain('Debug target paused');
        firstHandle.destroy();

        const handle = mountDebugUI({
            sequenceTools: sequenceTools as never,
            storage,
            dayCount: 11,
        });
        savedDay = 9;
        handle.open();

        const storyDayInput = document.querySelector('[data-debug-control="story-day-value"]') as HTMLInputElement;
        expect(storyDayInput.value).toBe('9');
        const seqStatus = document.querySelector('[data-debug-status="sequence"]') as HTMLElement;
        expect(seqStatus.textContent).not.toContain('Low tide');
        expect(seqStatus.textContent).not.toContain('High tide');
        const sceneSelect = document.querySelectorAll('#debug-menu select')[1] as HTMLSelectElement;
        expect([...sceneSelect.options].length).toBeGreaterThan(0);
    });
});
