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

import { setupDebugUI } from '../debug-ui.ts';
import { createBottleSessionController, type BottleStorageAdapter } from '../game-package.ts';
import { diagnostics } from '../../dgds/hosts/browser-diagnostics.ts';
import type { ResourceProvider } from '../../dgds/resource-provider.ts';

const makeMemoryStorage = (): BottleStorageAdapter => {
    const map = new Map<string, string>();
    return {
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => {
            map.set(key, value);
        },
        removeItem: (key) => {
            map.delete(key);
        },
    };
};

const makeResourceProvider = (
    scriptNames = ['ACTIVITY.ADS', 'FISHING.ADS', 'JOHNNY.ADS', 'MARY.ADS', 'STAND.ADS', 'VISITOR.ADS'],
): ResourceProvider => ({
    names: () => scriptNames,
    resolve: () => ({ scenes: [{ tagId: { id: 1, description: 'Test scene' } }] }) as never,
});

describe('developer sequence controls', () => {
    let originalConsole: { log: typeof console.log; warn: typeof console.warn; error: typeof console.error };
    let storage: BottleStorageAdapter;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        document.body.innerHTML = '';
        storage = makeMemoryStorage();
        diagnostics.setMode('off');
        originalConsole = { log: console.log, warn: console.warn, error: console.error };
        processMocks.debug.getState.mockReturnValue({
            data: { name: 'ACTIVITY.ADS' },
            resourceProvider: makeResourceProvider(),
        });
    });

    afterEach(() => {
        console.log = originalConsole.log;
        console.warn = originalConsole.warn;
        console.error = originalConsole.error;
        vi.clearAllTimers();
        vi.useRealTimers();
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
        setupDebugUI({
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
        const start = buttons.find((button) => button.innerText === 'Start Debug Run')!;
        start.click();

        expect(sequenceTools.preview).toHaveBeenCalledWith('ACTIVITY.ADS', 1, { storyDay: 4 });
        expect(session.takeNextSelectionOverride()).toBe(preview);
        expect(onStageHashChange).toHaveBeenCalledWith('#stage=ACTIVITY.ADS:1&day=4&mode=preview');
        expect(processMocks.stopProcess).toHaveBeenCalledWith('script_override');
        expect((document.querySelector('[data-debug-status="scene-context"]') as HTMLElement).innerText).toContain(
            'Play Test scene once, then resume the current chapter',
        );

        mode.value = 'sequence';
        mode.dispatchEvent(new Event('change'));
        start.click();
        expect(sequenceTools.planFrom).toHaveBeenCalledWith('ACTIVITY.ADS', 1, { storyDay: 4 });
        expect(session.takeNextSelectionOverride()).toBeNull();
        expect(onStageHashChange).toHaveBeenLastCalledWith('#stage=ACTIVITY.ADS:1&day=4&mode=sequence');
        expect((document.querySelector('[data-debug-status="action-feedback"]') as HTMLElement).innerText).toContain(
            'Complete-chapter run started',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).innerText).toContain(
            'Chapter 4 · 7 events queued',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).innerText).toContain(
            'First: ACTIVITY.ADS #1',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).style.fontVariantNumeric).toBe(
            'tabular-nums',
        );
        expect(day.parentElement!.querySelector('span')!.innerText).toBe('Simulated day for this run');
    });

    it('separates debug-run context from saved normal-playback progress', () => {
        const sequenceTools = {
            describe: vi.fn(() => ({ fixedDay: null, action: 'starting-event' })),
            status: vi.fn(() => null),
            getStoryDay: vi.fn(() => 6),
            setStoryDay: vi.fn((day: number) => day),
        };
        setupDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            debugStoryDayKey: 'jc-debug-story-day',
            dayCount: 11,
        });

        expect((document.querySelector('[data-debug-section="debug-run"]') as HTMLElement).innerText).toBe('Debug Run');
        expect(
            (document.querySelector('[data-debug-section="saved-story-progress"] div') as HTMLElement).innerText,
        ).toBe('Saved Story Progress');
        expect((document.querySelector('[data-debug-row="story-day"] span') as HTMLElement).innerText).toBe(
            'Simulated day for this run',
        );
        expect((document.querySelector('[data-debug-row="story-day-control"] span') as HTMLElement).innerText).toBe(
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
        setupDebugUI({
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
        setupDebugUI({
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
                (button) => (button as HTMLButtonElement).innerText === 'Set',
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
        setupDebugUI();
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
        expect(build.innerText).toMatch(/^Build (?!undefined$).+/);
        expect(build.title).toContain(build.innerText.replace('Build ', ''));
        expect(panel.style.left).toBe('900px');
        expect(panel.style.right).toBe('auto');
        expect(panel.style.resize).toBe('both');
        expect(panel.style.minWidth).toBe('320px');
        expect(panel.style.overflow).toBe('auto');
        expect(panel.style.scrollbarGutter).toBe('stable');
        expect(panel.style.overscrollBehavior).toBe('contain');
    });

    it('restores standard and verbose console controls in the panel', () => {
        setupDebugUI();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
        const mode = document.querySelector('[data-debug-control="diagnostics-mode"]') as HTMLSelectElement;

        expect([...mode.options].map((option) => [option.value, option.innerText])).toEqual([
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
        setupDebugUI();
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
        setupDebugUI({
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
            (button) => (button as HTMLButtonElement).innerText === 'Start Debug Run',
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
        setupDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            dayCount: 11,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        const day = document.querySelector('[data-debug-control="story-day"]') as HTMLSelectElement;
        expect(day.value).toBe('11');
        expect(day.disabled).toBe(true);
        expect((document.querySelector('[data-debug-row="story-day"]') as HTMLElement).style.display).toBe('none');
        expect((document.querySelector('[data-debug-status="scene-context"]') as HTMLElement).innerText).toContain(
            'Run plan: Chapter 11 — Test scene only',
        );
        expect((document.querySelector('[data-debug-status="fixed-chapter"]') as HTMLElement).innerText).toBe(
            'Fixed by this scene.',
        );
        expect(
            [...document.querySelectorAll('#debug-menu button')].map(
                (button) => (button as HTMLButtonElement).innerText,
            ),
        ).toContain('Start Debug Run');
    });

    it('labels selected controls separately from live playback', () => {
        let publishStatus!: () => void;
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
                publishStatus = listener;
                listener();
                return vi.fn();
            }),
        };
        setupDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider,
            storage,
            dayCount: 11,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        expect((document.querySelector('[data-debug-section="debug-run"]') as HTMLElement).innerText).toBe('Debug Run');
        expect((document.querySelector('[data-debug-section="playback"]') as HTMLElement).innerText).toBe(
            'Now playing — host event',
        );
        expect((document.querySelector('[data-debug-status="scene-context"]') as HTMLElement).innerText).toContain(
            'compatible island events → Test scene finale',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).innerText).toContain(
            'Chapter 2 · Event 3 of 8',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).innerText).toContain(
            'Host event: FISHING.ADS #2',
        );
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).innerText).toContain(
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
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).innerText).toContain(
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
        vi.advanceTimersByTime(250);
        expect((document.querySelectorAll('select')[0] as HTMLSelectElement).value).toBe('STAND.ADS');
        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).innerText).toContain(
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

        setupDebugUI({
            sequenceTools: sequenceTools as never,
            resourceProvider: makeResourceProvider(),
            storage,
            dayCount: 11,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));

        expect((document.querySelector('[data-debug-status="sequence"]') as HTMLElement).innerText).toBe(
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
        setupDebugUI({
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
        let publishStatus!: () => void;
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
                publishStatus = listener;
                return vi.fn();
            }),
        };

        setupDebugUI({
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
        setupDebugUI({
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

        document.body.innerHTML = '';
        storage.setItem('jc-debug-story-day', '9');
        setupDebugUI({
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
});
