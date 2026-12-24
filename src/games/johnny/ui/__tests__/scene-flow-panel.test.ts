// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../styles/index.ts';
import { createTimelineDialog } from '../timeline/timeline-dialog.ts';
import { placeForGag } from '../../island-places.ts';
import { createJohnnyUIState } from '../../state/ui-events.ts';
import { getSharedPreferencesStore, resetSharedPreferencesStore } from '../../state/preferences-store.ts';

// Synthetic ADS bytecode ops, matching the shape scene-flow.test.ts uses. Real
// ADS ops carry a numeric `opcode` (which the outline grouping in scene-flow.ts reads
// to tell entry branches from fall-through arms), so map the mnemonic to it.
const OPCODES: Record<string, number> = {
    IF_NOT_PLAYED: 0x1330,
    IF_PLAYED: 0x1350,
    IF_NOT_RUNNING: 0x1360,
    IF_RUNNING: 0x1370,
    END_SCENE_BRANCH: 0x1510,
    ADD_SCENE: 0x2005,
    STOP_SCENE: 0x2010,
    RANDOM_START: 0x3010,
    RANDOM_END: 0x30ff,
    END_IF: 0xfff0,
    END: 0xffff,
};
const op = (line: string, params: number[], indent = 0) => ({
    line,
    params,
    indent,
    opcode: OPCODES[line.trim().split(/\s+/)[0] ?? ''] ?? 0,
});

const FISHY_ADS = {
    resources: [{ id: 2, name: 'FISHY.TTM' }],
    scenes: [
        {
            tagId: { id: 5, description: 'Johnny fishes' },
            script: [
                op('IF_NOT_PLAYED 2 1', [2, 1]),
                op('ADD_SCENE 2 1 0 1', [2, 1, 0, 1], 1),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('IF_PLAYED 2 1', [2, 1]),
                op('RANDOM_START', []),
                op('ADD_SCENE 2 2 0 1', [2, 2, 0, 1], 1),
                op('ADD_SCENE 2 3 0 1', [2, 3, 0, 1], 1),
                op('RANDOM_END', []),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('END', []),
            ],
        },
        {
            tagId: { id: 7, description: 'Johnny writes' },
            script: [
                op('IF_NOT_PLAYED 2 1', [2, 1]),
                op('ADD_SCENE 2 5 0 1', [2, 5, 0, 1], 1),
                op('ADD_SCENE 2 1 0 1', [2, 1, 0, 1], 1),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('IF_PLAYED 2 1', [2, 1]),
                op('ADD_SCENE 2 2 0 1', [2, 2, 0, 1], 1),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('IF_PLAYED 2 1', [2, 1]),
                op('ADD_SCENE 2 3 0 1', [2, 3, 0, 1], 1),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('END', []),
            ],
        },
        {
            tagId: { id: 6, description: 'Johnny naps' },
            script: [
                op('IF_NOT_PLAYED 2 4', [2, 4]),
                op('ADD_SCENE 2 4 0 1', [2, 4, 0, 1], 1),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('END', []),
            ],
        },
    ],
};

const FISHY_TTM = {
    tags: [
        { id: 1, description: 'rod snaps' },
        { id: 2, description: 'reels in a boot' },
        { id: 3, description: 'reels in a fish' },
        { id: 4, description: 'yawns' },
        { id: 5, description: 'LOAD MESSAGE' },
    ],
};

const entries: Record<string, unknown> = { 'FISHY.ADS': FISHY_ADS, 'FISHY.TTM': FISHY_TTM };
const resolveEntry = (name: string) => entries[name] ?? null;

// A minimal fake story controller: status()/subscribeStatus() only, matching
// story-controller.ts's sequenceStatus.active = { script, tagId } shape.
const makeSequenceTools = (initialActive: { script: string; tagId: number } | null) => {
    let status: Record<string, unknown> | null = initialActive ? { active: initialActive } : null;
    const listeners = new Set<(s: Record<string, unknown> | null) => void>();
    return {
        status: () => status,
        subscribeStatus: (listener: (s: Record<string, unknown> | null) => void) => {
            listeners.add(listener);
            listener(status);
            return () => listeners.delete(listener);
        },
        listenerCount: () => listeners.size,
        setActive: (active: { script: string; tagId: number } | null) => {
            status = active ? { active } : null;
            for (const listener of listeners) listener(status);
        },
        publish: (next: Record<string, unknown> | null) => {
            for (const listener of listeners) listener(next);
        },
        snapshot: undefined as unknown,
        startRun: undefined as unknown,
        setStoryDay: undefined as unknown,
        getStoryDay: undefined as unknown,
        getStartTime: undefined as unknown,
    };
};

// The panel title is always "Story timeline"; the gag being inspected is named
// in the detail heading below the visit row (e.g. "Johnny fishes · LIVE GAG").
const detailName = () => document.querySelector('.scene-flow-matrix-detail-heading strong')?.textContent ?? '';
// The panel opens on the island map; Shift-click on the diary's current entry opens the gag Johnny is playing.

const placeButton = (id: string) =>
    document.querySelector(`.island-map-place[data-place="${id}"]`) as HTMLButtonElement;
const flag = (day: number) => document.querySelector(`.island-map-day[data-focus="day:${day}"]`) as HTMLButtonElement;
// Open an everyday gag's scene screen from the map: its place, then (where a place holds
// several) its card in the diary.
// A plain click plays a gag; Shift-click opens its outline instead.
const shiftClick = (node: Element) => node.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
const openOnLiveGag = (panel: ReturnType<typeof createTimelineDialog>) => {
    panel.open();
    shiftClick(document.querySelector('.island-diary-entry[data-role="live"]')!);
};
const pickGag = (script: string, tagId: number) => {
    const card = () => document.querySelector(`[data-focus="card:${script}:${tagId}"]`);
    const existing = card();
    if (existing) {
        shiftClick(existing);
        return;
    }
    const place = placeButton(placeForGag({ script, tagId })!.id);
    if (place.hasAttribute('aria-pressed')) {
        place.click();
        shiftClick(card()!);
    } else shiftClick(place);
};
// Open a story day's scene screen: its flag, then the link in the diary.
const pickDay = (day: number) => {
    if (flag(day).getAttribute('aria-pressed') !== 'true') flag(day).click();
    (document.querySelector('[data-focus="day-detail"]') as HTMLElement).click();
};
const timeChips = (scope: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>(`${scope} .story-steps-chip[data-band]`));

const createTestTimelineDialog = (options: Partial<Parameters<typeof createTimelineDialog>[0]> = {}) =>
    createTimelineDialog({
        preferences: getSharedPreferencesStore(),
        uiState: createJohnnyUIState(),
        ...options,
    });

describe('scene-flow panel', () => {
    const activePanels: Array<ReturnType<typeof createTimelineDialog>> = [];
    const createPanel = (options: Partial<Parameters<typeof createTimelineDialog>[0]> = {}) => {
        const panel = createTestTimelineDialog(options);
        activePanels.push(panel);
        return panel;
    };

    beforeEach(() => {
        document.body.innerHTML = '';
    });

    afterEach(() => {
        while (activePanels.length) activePanels.pop()!.destroy();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it("renders the current gag's outline, guards, and RANDOM pick on open", () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        const panel = createPanel({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });

        openOnLiveGag(panel);

        const modal = document.getElementById('scene-flow-modal')!;
        expect(document.getElementById('scene-flow-title')!.textContent).toBe('Story timeline');
        expect(document.getElementById('scene-flow-subtitle')!.textContent).toMatch(/^Playing day \d+/);
        expect(detailName()).toContain('Johnny fishes');

        const guards = Array.from(modal.querySelectorAll('.scene-flow-guard')).map((el) => el.textContent);
        // Shown tidied: sentence case, scene names bold instead of quoted.
        expect(guards).toEqual(['At the start', 'After rod snaps']);
        expect(modal.querySelector('.scene-flow-guard strong')!.textContent).toBe('rod snaps');

        // jsdom has no real `innerText` (it doesn't compute layout), so it only
        // reflects text assigned directly to that node -- read `.textContent`
        // (real DOM aggregation) for containers built from child elements.
        const targets = Array.from(modal.querySelectorAll('.scene-flow-targets'));
        expect(targets[0]!.textContent).toContain('rod snaps');
        expect(targets[1]!.textContent).toContain('picks one at random:');
        expect(targets[1]!.textContent).toContain('reels in a boot');
        expect(targets[1]!.textContent).toContain('reels in a fish');
    });

    it('links to the committed diagram doc, the extractor source, and the methodology writeup', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        const panel = createPanel({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        openOnLiveGag(panel);

        const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('.scene-flow-link'));
        const hrefs = links.map((a) => a.href);
        expect(hrefs.some((h) => h.includes('docs/scene-flows/FISHY.ADS.md'))).toBe(true);
        expect(hrefs.some((h) => h.includes('src/dgds/scripting/scene-flow.ts'))).toBe(true);
        expect(hrefs.some((h) => h.includes('tools/faithfulness-oracle/METHODOLOGY.md'))).toBe(true);
    });

    it('opens and closes', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        const panel = createPanel({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        const overlay = document.getElementById('scene-flow-overlay')!;

        panel.open();
        expect(overlay.style.display).toBe('flex');
        expect(overlay.getAttribute('aria-hidden')).toBe('false');

        panel.close();
        expect(overlay.style.display).toBe('none');
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
    });

    it('shows a friendly empty state when no gag is active', () => {
        const sequenceTools = makeSequenceTools(null);
        const panel = createPanel({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });

        panel.open();

        expect(document.getElementById('scene-flow-title')!.textContent).toBe('How it works');
        expect(document.querySelector('.scene-flow-empty')!.textContent).toMatch(/hasn't started/i);
        expect(document.querySelectorAll('.scene-flow-link')).toHaveLength(0);
    });

    it('does not crash when resources are not loaded yet', () => {
        const sequenceTools = makeSequenceTools({ script: 'MISSING.ADS', tagId: 1 });
        const panel = createPanel({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });

        expect(() => openOnLiveGag(panel)).not.toThrow();
        const notes = Array.from(document.querySelectorAll('.scene-flow-possibility-note'), (el) => el.textContent);
        expect(notes.some((text) => /isn't loaded yet/.test(text ?? ''))).toBe(true);
    });

    it('updates live when the running gag changes while open', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        const panel = createPanel({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        openOnLiveGag(panel);
        expect(detailName()).toContain('Johnny fishes');

        sequenceTools.setActive({ script: 'FISHY.ADS', tagId: 6 });

        expect(detailName()).toContain('Johnny naps');
    });

    it('destroy() unsubscribes, removes window listeners, and tears down its DOM', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        const removeSpy: string[] = [];
        const origRemove = window.removeEventListener.bind(window);
        window.removeEventListener = ((
            type: string,
            fn: EventListenerOrEventListenerObject,
            opts?: boolean | EventListenerOptions,
        ) => {
            removeSpy.push(type);
            return origRemove(type, fn, opts);
        }) as typeof window.removeEventListener;
        try {
            const panel = createTestTimelineDialog({
                resolveEntry: resolveEntry as never,
                sequenceTools: sequenceTools as never,
            });
            expect(sequenceTools.listenerCount()).toBe(1);
            expect(document.getElementById('scene-flow-overlay')).not.toBeNull();

            panel.destroy();

            expect(sequenceTools.listenerCount()).toBe(0);
            expect(removeSpy).toContain('keydown');
            expect(removeSpy).toContain('mousemove');
            expect(document.getElementById('scene-flow-overlay')).toBeNull();
            expect(document.getElementById('scene-flow-cog')).toBeNull();
        } finally {
            window.removeEventListener = origRemove;
        }
    });

    it('does not re-render while closed, but reflects the latest gag on next open', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        const panel = createPanel({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        panel.open();
        panel.close();

        sequenceTools.setActive({ script: 'FISHY.ADS', tagId: 6 });
        openOnLiveGag(panel);

        expect(detailName()).toContain('Johnny naps');
    });

    it('opens on the island map, and plays a picked story scene at a chosen time of day', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        sequenceTools.status = () => ({
            active: { script: 'FISHY.ADS', tagId: 5 },
            current: 1,
            total: 2,
            storyDay: 2,
            tidePhase: 3,
        });
        sequenceTools.snapshot = () => [{ script: 'FISHY.ADS', tagId: 6, sequence: { index: 2 } }];
        const startRun = vi.fn();
        const setStoryDay = vi.fn();
        Object.assign(sequenceTools, { startRun, setStoryDay, getStoryDay: () => 2 });
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        panel.open();

        // Where Johnny is, without a ladder of steps to climb.
        expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 2 · Early day');
        expect(document.querySelector('.story-steps-crumbs')).toBeNull();
        expect(document.querySelector('.scene-flow-matrix-detail')).toBeNull();
        // No list to switch to: the map is the only way in.
        expect(document.querySelector('[data-view]')).toBeNull();
        expect(flag(2).getAttribute('aria-label')).toMatch(/^Day 2: .*\(today\)$/);

        // Day 7's scene: one question, what time of day, defaulting to the time now.
        pickDay(7);
        expect(document.querySelector('.story-steps-hero-name')!.textContent).toMatch(/^Day 7: /);
        const chips = () => timeChips('.story-steps-hero');
        expect(chips().map((chip) => [chip.dataset.band, chip.getAttribute('aria-pressed'), chip.disabled])).toEqual([
            ['early', 'true', false],
            ['late', 'false', false],
            ['night', 'false', false],
        ]);
        expect(chips()[0]!.textContent).toBe('Early day · now');
        chips()[2]!.click();
        expect(chips()[2]!.getAttribute('aria-pressed')).toBe('true');
        expect(startRun).not.toHaveBeenCalled(); // Browsing changes nothing.

        (document.querySelector('.story-steps .story-steps-play') as HTMLElement).click();
        expect(startRun).toHaveBeenCalledWith({
            mode: 'preview',
            script: 'MARY.ADS',
            tagId: 4,
            storyDay: 7,
            band: 'night',
        });
        expect(document.getElementById('scene-flow-overlay')!.getAttribute('aria-hidden')).toBe('true');

        // Reopening returns to the map.
        panel.open();
        expect(document.querySelector('.story-steps-hero')).toBeNull();
        expect(document.querySelector('.island-map')).not.toBeNull();
        panel.destroy();
    });

    it('offers only the times a gag can play, labelled with their local clock times', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        // Start Time 15:00, now phase 12: night is the time now.
        sequenceTools.status = () => ({
            active: { script: 'FISHY.ADS', tagId: 5 },
            current: 1,
            total: 2,
            storyDay: 2,
            tidePhase: 12,
            startTime: 1500,
        });
        Object.assign(sequenceTools, { getStoryDay: () => 2 });
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        panel.open();

        const home = timeChips('.story-steps-filter');
        expect(home.map((chip) => chip.getAttribute('aria-label'))).toEqual([
            'Early day, 07:00–11:00, 15:00–19:00, 23:00–03:00',
            'Late day, 03:00–05:00, 11:00–13:00, 19:00–21:00',
            'Night (the time now), 05:00–07:00, 13:00–15:00, 21:00–23:00',
        ]);
        // An early-day-only gag: the other times are crossed out, and night (now, and the filter) is not chosen for it.
        home[2]!.click();
        pickGag('ACTIVITY.ADS', 8);
        expect(
            timeChips('.story-steps-hero').map((chip) => [chip.getAttribute('aria-pressed'), chip.disabled]),
        ).toEqual([
            ['true', false],
            ['false', true],
            ['false', true],
        ]);
        expect(document.querySelector('.story-steps-hint')!.textContent).toBe('This one only plays in the early day.');
        panel.destroy();
    });

    it('falls back to the stored Start Time, then 09:00, before a batch reports one', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        sequenceTools.status = () => ({
            active: { script: 'FISHY.ADS', tagId: 5 },
            current: 1,
            total: 2,
            storyDay: 2,
            tidePhase: 3,
        });
        Object.assign(sequenceTools, { getStoryDay: () => 2, getStartTime: () => null });
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        panel.open();
        expect(timeChips('.story-steps-filter')[2]!.getAttribute('aria-label')).toBe(
            'Night, 07:00–09:00, 15:00–17:00, 23:00–01:00',
        );
        panel.destroy();
    });

    it('shows the live visit in the diary, with links between a planned gag, the running gag and the map', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        sequenceTools.status = () => ({
            active: { script: 'FISHY.ADS', tagId: 5 },
            current: 1,
            total: 2,
            storyDay: 2,
            tidePhase: 3,
        });
        sequenceTools.snapshot = () => [{ script: 'FISHY.ADS', tagId: 6, sequence: { index: 2 } }];
        const startRun = vi.fn();
        const setStoryDay = vi.fn();
        Object.assign(sequenceTools, { startRun, setStoryDay, getStoryDay: () => 2 });
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        panel.open();

        const chips = Array.from(document.querySelectorAll<HTMLElement>('.island-diary-entry'));
        expect(chips.map((chip) => chip.dataset.role)).toEqual(['live', 'planned']);
        shiftClick(chips[1]!);
        expect(detailName()).toContain('Johnny naps · GAG 2 OF 2');
        // From a planned gag, one link each back to the map and to the running gag.
        expect(Array.from(document.querySelectorAll('.story-steps-backrow button'), (b) => b.textContent)).toEqual([
            '‹ Back to the map',
            '↖ Johnny now',
        ]);
        (document.querySelector('.story-steps-backrow [data-focus="live"]') as HTMLElement).click();
        expect(detailName()).toContain('Johnny fishes · LIVE GAG');
        (document.querySelector('.story-steps-backrow button') as HTMLElement).click();
        expect(document.querySelector('.story-steps-hero')).toBeNull();
        expect(startRun).not.toHaveBeenCalled();
        expect(setStoryDay).not.toHaveBeenCalled();
        panel.destroy();
    });

    it('never passes a time of day the gag cannot play at, from either Play button', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        // Night is the time now; NATIVE 3 (ACTIVITY.ADS #9) only plays by day.
        sequenceTools.status = () => ({ active: { script: 'FISHY.ADS', tagId: 5 }, storyDay: 2, tidePhase: 13 });
        sequenceTools.startRun = vi.fn();
        const dayAds = {
            ...FISHY_ADS,
            scenes: [{ ...FISHY_ADS.scenes[0], tagId: { id: 9, description: 'Daytime example' } }],
        };
        const panel = createTestTimelineDialog({
            resolveEntry: ((name: string) => (name === 'ACTIVITY.ADS' ? dayAds : resolveEntry(name))) as never,
            sequenceTools: sequenceTools as never,
        });
        const pick = () => {
            panel.open();
            pickGag('ACTIVITY.ADS', 9);
        };
        pick();
        expect(
            timeChips('.story-steps-hero').map((chip) => [chip.getAttribute('aria-pressed'), chip.disabled]),
        ).toEqual([
            ['true', false],
            ['false', false],
            ['false', true],
        ]);
        (document.querySelector('.scene-flow-play-button') as HTMLElement).click();
        expect(sequenceTools.startRun).toHaveBeenLastCalledWith(
            expect.objectContaining({ mode: 'preview-child', band: 'early' }),
        );
        pick();
        (document.querySelector('.story-steps .story-steps-play') as HTMLElement).click();
        expect(sequenceTools.startRun).toHaveBeenLastCalledWith(
            expect.objectContaining({ mode: 'preview', band: 'early' }),
        );
        panel.destroy();
    });

    it('only asks about the time of day where the answer shows', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        sequenceTools.status = () => ({ active: { script: 'FISHY.ADS', tagId: 5 }, storyDay: 2, tidePhase: 3 });
        sequenceTools.startRun = vi.fn();
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        panel.open();
        // Day 5, the date, forces the night sky.
        pickDay(5);
        expect(
            timeChips('.story-steps-hero').map((chip) => [chip.getAttribute('aria-pressed'), chip.disabled]),
        ).toEqual([
            ['false', true],
            ['false', true],
            ['true', false],
        ]);
        expect(document.querySelector('.story-steps-hint')!.textContent).toBe('This scene always plays at night.');
        (document.querySelector('.story-steps .story-steps-play') as HTMLElement).click();
        expect(sequenceTools.startRun).toHaveBeenLastCalledWith(
            expect.objectContaining({ storyDay: 5, band: 'night' }),
        );
        // Day 3 is set away from the island: no question at all.
        panel.open();
        pickDay(3);
        expect(timeChips('.story-steps-hero')).toEqual([]);
        expect(document.querySelector('.story-steps-hint')!.textContent).toMatch(/away from the island/);
        // A story scene offers one action; a whole-day visit stays in the Log.
        expect(Array.from(document.querySelectorAll('.story-steps-actions button'), (b) => b.textContent)).toEqual([
            '▶ Play this scene',
        ]);
        panel.destroy();
    });

    it('keeps your place and focus on the map through live updates, filters and a trip into a scene', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        panel.open();
        const modal = document.getElementById('scene-flow-modal')!;
        const focused = () => (document.activeElement as HTMLElement | null)?.dataset?.focus;

        // A live update redraws the map and the open place.
        placeButton('campfire').click();
        const nightCard = () => document.querySelector('[data-focus="card:BUILDING.ADS:8"]') as HTMLElement;
        const card = nightCard();
        card.focus();
        modal.scrollTop = 900;
        sequenceTools.setActive({ script: 'FISHY.ADS', tagId: 6 });
        expect(card.isConnected).toBe(false); // It really was redrawn.
        expect(modal.scrollTop).toBe(900);
        expect(focused()).toBe(card.dataset.focus);

        // A filter chip keeps the scroll position, the focus and (through later updates) its setting.
        const night = timeChips('.story-steps-filter')[2]!;
        night.focus();
        night.click();
        expect(modal.scrollTop).toBe(900);
        expect(focused()).toBe('filter:night');
        sequenceTools.setActive({ script: 'FISHY.ADS', tagId: 5 });
        expect(timeChips('.story-steps-filter')[2]!.getAttribute('aria-pressed')).toBe('true');
        expect(modal.scrollTop).toBe(900);

        // Into a scene and back: the scene starts at its top with focus on the way back; the map
        // returns to where it was, with focus on the card that was open.
        nightCard().click();
        expect(modal.scrollTop).toBe(0);
        expect(focused()).toBe('back');
        // A picked scene stays put through live updates.
        const name = document.querySelector('.story-steps-hero-name')!.textContent;
        sequenceTools.setActive({ script: 'FISHY.ADS', tagId: 6 });
        expect(document.querySelector('.story-steps-hero-name')!.textContent).toBe(name);
        timeChips('.story-steps-hero')[2]!.focus();
        (document.querySelector('.story-steps-backrow button') as HTMLElement).click();
        expect(modal.scrollTop).toBe(900);
        expect(focused()).toBe(card.dataset.focus);
        panel.destroy();
    });

    it('marks today and the time now from the saved position while visiting, and keeps previews out of the diary', () => {
        let status: Record<string, unknown> = {
            active: { script: 'FISHY.ADS', tagId: 5 },
            current: 1,
            total: 3,
            storyDay: 1,
            tidePhase: 13,
        };
        const listeners = new Set<(s: Record<string, unknown>) => void>();
        const publish = (next: Record<string, unknown>) => {
            status = next;
            for (const listener of listeners) listener(status);
        };
        const sequenceTools = {
            status: () => status,
            getStoryDay: () => 1,
            startRun: vi.fn(),
            snapshot: () => [],
            subscribeStatus: (listener: (s: Record<string, unknown>) => void) => {
                listeners.add(listener);
                listener(status);
                return () => listeners.delete(listener);
            },
        };
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        const live = status;
        // A single-gag preview of day 5, then back to the visit; the same gag is reported twice.
        publish({
            active: { script: 'MARY.ADS', tagId: 1 },
            current: 1,
            total: 1,
            storyDay: 5,
            band: 'early',
            tidePhase: 0,
            preview: true,
        });
        panel.open();
        expect(document.querySelector('.island-diary-eyebrow')!.textContent).toBe('Visiting');
        expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 5 · Early day');
        expect(document.querySelector('.island-map-day.is-today')!.getAttribute('aria-label')).toMatch(/^Day 1: /);
        expect(timeChips('.story-steps-filter').map((chip) => chip.textContent)).toEqual([
            'Early day',
            'Late day',
            'Night',
        ]);
        publish(live);
        publish({ ...live });
        expect(timeChips('.story-steps-filter').map((chip) => chip.textContent)).toEqual([
            'Early day',
            'Late day',
            'Night · now',
        ]);
        expect(
            Array.from(document.querySelectorAll<HTMLElement>('.island-diary-entry'), (entry) => entry.dataset.role),
        ).toEqual(['live']);
        panel.destroy();
    });

    it('passes the chosen time of day to gag and scene actions, and offers Go back while visiting', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        let status: Record<string, unknown> = { active: { script: 'FISHY.ADS', tagId: 5 }, storyDay: 2, tidePhase: 3 };
        sequenceTools.status = () => status;
        sequenceTools.startRun = vi.fn();
        sequenceTools.setStoryDay = vi.fn();
        const nightAds = {
            ...FISHY_ADS,
            scenes: [{ ...FISHY_ADS.scenes[0], tagId: { id: 1, description: 'Night example' } }],
        };
        const panel = createTestTimelineDialog({
            resolveEntry: ((name: string) => (name === 'MISCGAG.ADS' ? nightAds : resolveEntry(name))) as never,
            sequenceTools: sequenceTools as never,
        });
        const pickAtNight = () => {
            panel.open();
            // A real ordinary gag that also has our synthetic outline.
            pickGag('MISCGAG.ADS', 1);
            timeChips('.story-steps-hero')[2]!.click();
        };
        pickAtNight();
        expect(sequenceTools.startRun).not.toHaveBeenCalled();
        expect(sequenceTools.setStoryDay).not.toHaveBeenCalled();
        (document.querySelector('.story-steps .story-steps-play') as HTMLElement).click();
        expect(sequenceTools.startRun).toHaveBeenLastCalledWith(
            expect.objectContaining({ mode: 'preview', storyDay: 2, band: 'night' }),
        );
        pickAtNight();
        (document.querySelector('.scene-flow-play-button') as HTMLElement).click();
        expect(sequenceTools.startRun).toHaveBeenLastCalledWith(
            expect.objectContaining({ mode: 'preview-child', storyDay: 2, band: 'night' }),
        );

        // While visiting, the diary says so and offers the way back.
        status = { ...status, storyDay: 6, band: 'night', preview: false };
        panel.open();
        expect(document.querySelector('.island-diary-eyebrow')!.textContent).toBe('Visiting');
        expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 6 · Night');
        (document.querySelector('.island-map-panel [data-focus="go-back"]') as HTMLElement).click();
        expect(sequenceTools.startRun).toHaveBeenLastCalledWith({ mode: 'live' });
        panel.destroy();
    });

    describe('island map view', () => {
        const start = (active = { script: 'FISHING.ADS', tagId: 3 }) => {
            localStorage.clear();
            resetSharedPreferencesStore();
            const sequenceTools = makeSequenceTools(active);
            sequenceTools.status = () => ({ active, current: 1, total: 2, storyDay: 2, tidePhase: 3 });
            Object.assign(sequenceTools, { startRun: vi.fn(), getStoryDay: () => 2 });
            const panel = createTestTimelineDialog({
                resolveEntry: resolveEntry as never,
                sequenceTools: sequenceTools as never,
            });
            panel.open();
            return { panel, sequenceTools };
        };
        afterEach(() => {
            vi.unstubAllGlobals();
            localStorage.clear();
            resetSharedPreferencesStore();
        });

        it("shows sixteen places and eleven days, with today's diary page beside them", () => {
            const { panel } = start();
            expect(document.querySelectorAll('.island-map-place')).toHaveLength(16);
            expect(
                Array.from(document.querySelectorAll('.island-map-day'), (day) =>
                    day.getAttribute('aria-label')!.slice(0, 6),
                ),
            ).toEqual([
                'Day 1:',
                'Day 2:',
                'Day 3:',
                'Day 4:',
                'Day 5:',
                'Day 6:',
                'Day 7:',
                'Day 8:',
                'Day 9:',
                'Day 10',
                'Day 11',
            ]);
            expect(document.querySelector('.island-map-day.is-today')!.getAttribute('aria-label')).toMatch(
                /^Day 2: .*\(today\)$/,
            );
            // Every place is a named button; the place Johnny is at is marked.
            expect(placeButton('fishing').getAttribute('aria-label')).toBe('The fishing spot, 8 gags (Johnny now)');
            expect(placeButton('fishing').classList.contains('is-live')).toBe(true);
            expect(placeButton('shark').querySelector('.island-map-name')!.textContent).toBe('Shark waters');
            // Where Johnny is and the visit are the diary.
            expect(document.querySelector('.island-map-panel')!.getAttribute('aria-label')).toBe(
                'Diary: today on the island',
            );
            expect(document.querySelector('.island-diary-eyebrow')!.textContent).toBe('Today on the island');
            // The map screen keeps the panel's furniture slim: the chips are on the beach, and the
            // sky and tide are written in the diary instead of under the title.
            expect(document.getElementById('scene-flow-modal')!.classList.contains('is-map-home')).toBe(true);
            expect(timeChips('.island-beach .island-top')).toHaveLength(3);
            expect(document.querySelector('.island-diary-conditions')!.textContent).toMatch(
                /^Day sky · Beach: (low|high) tide$/,
            );
            shiftClick(placeButton('sandcastle'));
            expect(document.getElementById('scene-flow-modal')!.classList.contains('is-map-home')).toBe(false);
            (document.querySelector('.story-steps-backrow button') as HTMLElement).click();
            // The explainer and the links into the reverse-engineering sit in a box beside the close button.
            const about = document.getElementById('scene-flow-about') as HTMLDetailsElement;
            expect(about.querySelector('summary')!.getAttribute('aria-label')).toBe('About this map');
            expect(Array.from(about.querySelectorAll('a'), (link) => link.textContent)).toEqual([
                "See every gag's full flow for FISHING.ADS (diagram)",
                'See the code that reads this straight from the original data',
                'How our reverse-engineering works',
            ]);
            expect(about.querySelectorAll('p').length).toBeGreaterThan(0);
            // A view saved by an earlier version, when there was a list too, changes nothing.
            panel.destroy();
            localStorage.setItem('jc-timeline-view', 'list');
            const again = createTestTimelineDialog({
                resolveEntry: resolveEntry as never,
                sequenceTools: makeSequenceTools({ script: 'FISHING.ADS', tagId: 3 }) as never,
            });
            again.open();
            expect(document.querySelector('.island-map')).not.toBeNull();
            again.destroy();
        });

        it("lists a place's gags beside the map, plays a pick straight away, and keeps the outline on Shift-click", () => {
            const { panel, sequenceTools } = start();
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 2 · Early day');

            placeButton('campfire').focus();
            placeButton('campfire').click();
            expect(placeButton('campfire').getAttribute('aria-pressed')).toBe('true');
            // Focus moves on to the place's list, which may sit below the map or far on in reading order.
            expect((document.activeElement as HTMLElement).dataset.focus).toBe('place-panel');
            expect(document.activeElement!.textContent).toBe('The campfire');
            expect(document.querySelector('.island-map-panel')!.getAttribute('aria-live')).toBe('polite');
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('The campfire');
            const cards = Array.from(document.querySelectorAll<HTMLElement>('.island-map-panel .island-diary-pick'));
            expect(cards.map((card) => card.dataset.focus)).toEqual([
                'card:BUILDING.ADS:5',
                'card:BUILDING.ADS:7',
                'card:BUILDING.ADS:8',
                'card:BUILDING.ADS:9',
            ]);
            expect(document.querySelector('.story-steps-hero')).toBeNull();
            expect(sequenceTools.startRun).not.toHaveBeenCalled(); // Opening a place plays nothing.

            // Shift-click opens the gag's outline instead of playing it; coming back returns to the
            // map, the same place still open and focus on that gag's entry.
            expect(cards[2]!.title).toBe('Play this now. Shift-click to see how it unfolds.');
            shiftClick(cards[2]!);
            expect(document.querySelector('.story-steps-hero')).not.toBeNull();
            expect(timeChips('.story-steps-hero').map((chip) => chip.disabled)).toEqual([true, true, false]); // A night gag.
            (document.querySelector('.story-steps-backrow button') as HTMLElement).click();
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('The campfire');
            expect((document.activeElement as HTMLElement).dataset.focus).toBe('card:BUILDING.ADS:8');

            // Pressing the open place again closes it and keeps focus there.
            placeButton('campfire').click();
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 2 · Early day');
            expect(placeButton('campfire').getAttribute('aria-pressed')).toBe('false');
            expect((document.activeElement as HTMLElement).dataset.focus).toBe('place:campfire');

            // A plain click on a gag plays it at once, at a time it can play at, and closes the panel.
            placeButton('campfire').click();
            (document.querySelector('[data-focus="card:BUILDING.ADS:8"]') as HTMLElement).click(); // A night gag, picked in the early day.
            expect(sequenceTools.startRun).toHaveBeenLastCalledWith({
                mode: 'preview',
                script: 'BUILDING.ADS',
                tagId: 8,
                storyDay: 2,
                band: 'night',
            });
            expect(document.getElementById('scene-flow-overlay')!.getAttribute('aria-hidden')).toBe('true');
            panel.open(); // Opened afresh: today's page, no place open.
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 2 · Early day');

            // One thing happens at the sandcastle: no list, it plays; Shift-click opens its outline,
            // and back lands on the place.
            placeButton('sandcastle').click();
            expect(document.querySelector('.story-steps-hero')).toBeNull();
            expect(sequenceTools.startRun).toHaveBeenLastCalledWith(
                expect.objectContaining({ mode: 'preview', script: 'BUILDING.ADS', tagId: 1, band: 'early' }),
            );
            // Go back on the visit notice returns to the gag that was interrupted and to the map.
            const hidden = () => document.getElementById('scene-flow-overlay')!.getAttribute('aria-hidden');
            const visit = { active: { script: 'BUILDING.ADS', tagId: 1 }, storyDay: 2, band: 'early', preview: true };
            expect(hidden()).toBe('true');
            sequenceTools.publish(visit);
            document.getElementById('timeline-go-back')!.click();
            expect(sequenceTools.startRun).toHaveBeenLastCalledWith({ mode: 'live' });
            expect(hidden()).toBe('false');
            expect(document.querySelector('.island-map')).not.toBeNull();

            // It comes back as it was left: the same place open, the same time of day chosen.
            timeChips('.story-steps-filter')[2]!.click();
            placeButton('campfire').click();
            (document.querySelector('[data-focus="card:BUILDING.ADS:8"]') as HTMLElement).click();
            sequenceTools.publish({ ...visit, active: { script: 'BUILDING.ADS', tagId: 8 }, band: 'night' });
            document.getElementById('timeline-go-back')!.click();
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('The campfire');
            expect(timeChips('.story-steps-filter')[2]!.getAttribute('aria-pressed')).toBe('true');
            expect((document.activeElement as HTMLElement).dataset.focus).toBe('place:campfire');
            placeButton('campfire').click();
            (document.querySelector('[data-focus="filter:any"]') as HTMLElement).click();

            // A whole visit started from the Log afterwards is not the Timeline's to reopen.
            placeButton('sandcastle').click();
            sequenceTools.publish(visit);
            sequenceTools.publish({ ...visit, preview: false }); // Visit this day, from the Log.
            document.getElementById('timeline-go-back')!.click();
            expect(hidden()).toBe('true');

            // Esc puts the About box away before it closes the Timeline.
            panel.open();
            const about = document.getElementById('scene-flow-about') as HTMLDetailsElement;
            about.open = true;
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            expect([about.open, hidden()]).toEqual([false, 'false']);
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            expect(hidden()).toBe('true');
            panel.open(); // A closed panel is not displayed, so it cannot take focus.
            shiftClick(document.querySelector('[data-place="sandcastle"]')!);
            (document.querySelector('.story-steps-backrow button') as HTMLElement).click();
            expect((document.activeElement as HTMLElement).dataset.focus).toBe('place:sandcastle');
            panel.destroy();
        });

        it("returns focus to the open place or day when going back to today's page", () => {
            const { panel } = start();
            const focusable = (key: string) => document.querySelector<HTMLElement>(`[data-focus="${key}"]`)!;
            // Pressable places hold several gags, so they open a list instead of playing one.
            const place = document.querySelector<HTMLElement>('[data-focus^="place:"][aria-pressed]')!.dataset.focus!;
            for (const key of [place, 'day:5']) {
                focusable(key).click();
                focusable('diary-today').click();
                expect((document.activeElement as HTMLElement).dataset.focus).toBe(key);
            }
            panel.destroy();
        });

        it('picks a day from its flag: the map shows that day, asks to start it, and plays picks as that day', () => {
            const { panel, sequenceTools } = start();
            expect(document.querySelector('.island-map-story')).toBeNull();

            flag(7).click();
            // No detour to the scene screen: the day is picked on the map.
            expect(document.querySelector('.story-steps-hero')).toBeNull();
            expect(flag(7).getAttribute('aria-pressed')).toBe('true');
            expect(flag(2).getAttribute('aria-pressed')).toBe('false');
            expect(flag(2).classList.contains('is-today')).toBe(true); // Today is still today.
            expect(document.querySelector('.island-map-story')!.getAttribute('aria-label')).toMatch(/^Day 7's story: /);
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 7');
            expect(document.querySelector('.island-map-question')!.textContent).toBe(
                'Start this day from its story scene?',
            );
            expect((document.activeElement as HTMLElement).dataset.focus).toBe('place-panel');
            expect(document.querySelectorAll('.island-map-place')).toHaveLength(16); // Every place is there on every day.
            expect(sequenceTools.startRun).not.toHaveBeenCalled();

            // A place picked now plays as day 7.
            placeButton('sandcastle').click();
            expect(sequenceTools.startRun).toHaveBeenLastCalledWith(
                expect.objectContaining({ script: 'BUILDING.ADS', tagId: 1, storyDay: 7 }),
            );

            // Start the day: its story scene, at the time now.
            panel.open();
            flag(7).click();
            (document.querySelector('.island-map-panel [data-focus="start-day"]') as HTMLElement).click();
            expect(sequenceTools.startRun).toHaveBeenLastCalledWith({
                mode: 'preview',
                script: 'MARY.ADS',
                tagId: 4,
                storyDay: 7,
                band: 'early',
            });
            expect(document.getElementById('scene-flow-overlay')!.getAttribute('aria-hidden')).toBe('true');

            // Day 5 always plays at night, whatever the time now; the outline is still one link away.
            panel.open();
            flag(5).click();
            (document.querySelector('.island-map-panel [data-focus="start-day"]') as HTMLElement).click();
            expect(sequenceTools.startRun).toHaveBeenLastCalledWith(
                expect.objectContaining({ storyDay: 5, band: 'night' }),
            );
            panel.open();
            flag(5).click();
            (document.querySelector('.island-map-panel [data-focus="day-detail"]') as HTMLElement).click();
            expect(document.querySelector('.story-steps-hero-name')!.textContent).toMatch(/^Day 5: /);
            (document.querySelector('.story-steps-backrow button') as HTMLElement).click();
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 5');

            // Opening a place keeps the day and says so; pressing the flag again lets go of it.
            placeButton('campfire').click();
            expect(document.querySelector('.island-map-panel p')!.textContent).toBe(
                '4 things happen here. Pick one. Playing as day 5.',
            );
            flag(5).click();
            expect(document.querySelector('.island-map-story')).toBeNull();
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 2 · Early day');
            expect((document.activeElement as HTMLElement).dataset.focus).toBe('day:5');
            panel.destroy();
        });

        it('writes the visit into the diary as a checklist: done, happening now, still to come', () => {
            localStorage.clear();
            resetSharedPreferencesStore();
            const active = { script: 'FISHING.ADS', tagId: 3 };
            let status: Record<string, unknown> = {
                active: { script: 'BUILDING.ADS', tagId: 1 },
                current: 1,
                total: 4,
                storyDay: 2,
                tidePhase: 9,
            };
            const listeners = new Set<(s: Record<string, unknown>) => void>();
            const publish = (next: Record<string, unknown>) => {
                status = next;
                for (const listener of listeners) listener(status);
            };
            const sequenceTools = {
                status: () => status,
                getStoryDay: () => 2,
                startRun: vi.fn(),
                snapshot: () => [
                    { script: 'POSE', tagId: 1, sequence: { index: 3 } },
                    { script: 'VISITOR.ADS', tagId: 4, sequence: { index: 4 } },
                ],
                subscribeStatus: (listener: (s: Record<string, unknown>) => void) => {
                    listeners.add(listener);
                    listener(status);
                    return () => listeners.delete(listener);
                },
            };
            const panel = createTestTimelineDialog({
                resolveEntry: resolveEntry as never,
                sequenceTools: sequenceTools as never,
            });
            publish({ ...status, active, current: 2 });
            panel.open();
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 2 · Late day');
            const entries = Array.from(document.querySelectorAll<HTMLElement>('.island-diary-entry'));
            expect(
                entries.map((entry) => [entry.dataset.role, entry.getAttribute('aria-label')!.split(': ')[1]]),
            ).toEqual([
                ['seen', 'done'],
                ['live', 'happening now'],
                ['planned', 'still to come'],
            ]);
            expect(entries[1]!.getAttribute('aria-current')).toBe('true');
            // Idle pauses are not diary entries.
            expect(document.querySelectorAll('.island-diary-list li')).toHaveLength(3);

            // Shift-click an entry for its outline; the one happening now opens the running gag and follows it.
            shiftClick(entries[2]!);
            expect(document.querySelector('.story-steps-hero')).not.toBeNull();
            (document.querySelector('.story-steps-backrow button') as HTMLElement).click();
            shiftClick(document.querySelector('.island-diary-entry[data-role="live"]')!);
            expect(detailName()).toContain('LIVE GAG');
            (document.querySelector('.story-steps-backrow button') as HTMLElement).click();

            // A plain click plays the entry now, as on the rest of the map.
            (document.querySelector('.island-diary-entry[data-role="planned"]') as HTMLElement).click();
            expect(sequenceTools.startRun).toHaveBeenLastCalledWith({
                mode: 'preview',
                script: 'VISITOR.ADS',
                tagId: 4,
                storyDay: 2,
                band: 'late',
            });
            panel.open();

            // A place or a day turns the page; one link turns back to today.
            placeButton('campfire').click();
            expect(document.querySelector('.island-diary-list[aria-label="This visit"]')).toBeNull();
            // The place's gags are written out, without pictures.
            expect(document.querySelectorAll('.island-diary-pick')).toHaveLength(4);
            expect(document.querySelectorAll('.island-map-panel canvas')).toHaveLength(0);
            (document.querySelector('[data-focus="diary-today"]') as HTMLElement).click();
            expect(document.querySelector('.island-diary-list[aria-label="This visit"]')).not.toBeNull();
            expect(placeButton('campfire').getAttribute('aria-pressed')).toBe('false');

            // While visiting, the page says so and offers the way back.
            publish({ ...status, storyDay: 6, band: 'night', preview: false });
            expect(document.querySelector('.island-diary-eyebrow')!.textContent).toBe('Visiting');
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('Day 6 · Night');
            (document.querySelector('.island-map-panel [data-focus="go-back"]') as HTMLElement).click();
            expect(sequenceTools.startRun).toHaveBeenLastCalledWith({ mode: 'live' });
            panel.destroy();
        });

        it('dims places with nothing on at the chosen time, without hiding them', () => {
            const { panel } = start();
            const away = () =>
                Array.from(
                    document.querySelectorAll<HTMLElement>('.island-map-place.is-away'),
                    (place) => place.dataset.place,
                ).sort();
            expect(away()).toEqual([]);
            timeChips('.story-steps-filter')[2]!.click(); // Night
            expect(away()).toEqual(['bottle', 'raft', 'shark']);
            expect(document.querySelector('.island-map')!.classList.contains('is-night')).toBe(true);
            expect(placeButton('shark').getAttribute('aria-label')).toBe(
                'Shark waters, SHARK1, nothing on at this time'.replace('SHARK1', 'MISCGAG.ADS #2'),
            );
            expect(document.querySelectorAll('.island-map-place')).toHaveLength(16);
            // Inside an open place, the gags that cannot play then are dimmed too.
            placeButton('campfire').click();
            expect(
                Array.from(document.querySelectorAll('.island-map-panel .island-diary-pick'), (card) =>
                    card.classList.contains('is-dim'),
                ),
            ).toEqual([true, true, false, false]);
            expect(document.querySelector('.island-map-panel p')!.textContent).toBe(
                '4 things happen here; 2 at this time of day.',
            );
            placeButton('bottle').click();
            expect(document.querySelector('.island-map-panel p')!.textContent).toBe(
                '2 things happen here, none at this time of day.',
            );
            panel.destroy();
        });

        it('keeps the open place and filter through live updates', () => {
            const { panel, sequenceTools } = start();
            timeChips('.story-steps-filter')[2]!.click();
            placeButton('fishing').click();
            const before = placeButton('fishing');
            sequenceTools.status = () => ({
                active: { script: 'BUILDING.ADS', tagId: 1 },
                current: 2,
                total: 2,
                storyDay: 2,
                tidePhase: 3,
            });
            sequenceTools.setActive({ script: 'BUILDING.ADS', tagId: 1 });
            expect(before.isConnected).toBe(false); // Redrawn by the update.
            expect(document.querySelector('.island-map-panel h3')!.textContent).toBe('The fishing spot');
            expect(placeButton('fishing').getAttribute('aria-pressed')).toBe('true');
            expect(document.querySelector('.island-map')!.classList.contains('is-night')).toBe(true);
            // The marker followed Johnny to the sandcastle.
            expect(
                Array.from(
                    document.querySelectorAll<HTMLElement>('.island-map-place.is-live'),
                    (place) => place.dataset.place,
                ),
            ).toEqual(['sandcastle']);
            panel.destroy();
        });

        it('marks no place while Johnny idles, and moves through places in reading order', () => {
            const { panel } = start({ script: 'POSE', tagId: 1 });
            expect(document.querySelectorAll('.island-map-place.is-live')).toHaveLength(0);
            const order = Array.from(
                document.querySelectorAll<HTMLElement>('.island-map-place'),
                (place) => [Math.round(parseFloat(place.style.top) / 14), parseFloat(place.style.left)] as const,
            );
            for (let i = 1; i < order.length; i++) {
                expect(
                    order[i]![0] > order[i - 1]![0] ||
                        (order[i]![0] === order[i - 1]![0] && order[i]![1] >= order[i - 1]![1]),
                ).toBe(true);
            }
            // Days come first, in order, and every picture reserves its space before it loads.
            // The days are planted outside the map, in order, before it.
            expect(document.querySelector('.island-map .island-map-day')).toBeNull();
            expect(
                Array.from(document.querySelectorAll<HTMLElement>('.island-days button'), (flag) => flag.dataset.focus),
            ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((day) => `day:${day}`));
            expect(
                document
                    .querySelector('.island-days')!
                    .compareDocumentPosition(document.querySelector('.island-map')!) & Node.DOCUMENT_POSITION_FOLLOWING,
            ).toBeTruthy();
            expect(
                Array.from(document.querySelectorAll<HTMLImageElement>('.island-map img')).every(
                    (img) => img.width > 0 && img.height > 0,
                ),
            ).toBe(true);
            panel.destroy();
        });
    });

    it('shows temporary clock lifetime and scene exceptions, then hides it on live status', () => {
        const startRun = vi.fn();
        let publish!: (status: Record<string, unknown> | null) => void;
        const sequenceTools = {
            startRun,
            subscribeStatus: (listener: (status: Record<string, unknown> | null) => void) => {
                publish = listener;
                return () => {};
            },
        };
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        publish({
            storyDay: 5,
            band: 'early',
            night: true,
            forceNight: true,
            forceHighTide: true,
            lowTide: false,
            preview: true,
        });
        const notice = document.getElementById('timeline-clock-notice')!;
        expect(notice.hidden).toBe(false);
        // Short, plain lines; the tide (which nobody picks) is not mentioned.
        expect([...notice.querySelector('[role="status"]')!.children].map((line) => line.textContent)).toEqual([
            'Visiting Day 5 · Early day',
            'Just this gag, then back to where you were.',
            'This scene always plays at night.',
        ]);
        expect([...notice.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
            'Go back',
            'Stay here',
        ]);
        notice.querySelector('button')!.click();
        expect(startRun).toHaveBeenCalledWith({ mode: 'live' });
        // This visit was not started from the Timeline, so going back leaves it closed.
        expect(document.getElementById('scene-flow-overlay')!.getAttribute('aria-hidden')).toBe('true');
        publish({ storyDay: 5, band: null });
        expect(notice.hidden).toBe(true);
        publish({ storyDay: 5, band: 'night', night: true });
        expect(notice.hidden).toBe(false);
        publish(null); // Return to title clears playback without starting a visit.
        expect(notice.hidden).toBe(true);
        panel.destroy();
        expect(document.getElementById('timeline-clock-notice')).toBeNull();
    });

    it('keeps the visit as the saved position without starting another run, and says where you came from', () => {
        let publish!: (status: Record<string, unknown> | null) => void;
        const startRun = vi.fn(),
            keepVisit = vi.fn();
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: {
                startRun,
                keepVisit,
                getStoryDay: () => 1,
                subscribeStatus: (listener: (status: Record<string, unknown> | null) => void) => {
                    publish = listener;
                    return () => {};
                },
            } as never,
        });
        localStorage.setItem('jc-time', 'local');
        publish({ storyDay: 3, band: 'night', night: true, forceHighTide: true, preview: true });
        expect(
            [...document.querySelector('#timeline-clock-notice [role="status"]')!.children].map(
                (line) => line.textContent,
            ),
        ).toEqual(['Visiting Day 3 · Night', 'Just this gag, then back to where you were.']);
        (document.querySelector('#timeline-save-clock') as HTMLElement).click();
        expect(localStorage.getItem('jc-time')).toBe('original');
        expect(keepVisit).toHaveBeenCalledOnce();
        // Staying must not cut to a different scene.
        expect(startRun).not.toHaveBeenCalled();
        publish({ band: null });
        expect((document.querySelector('#timeline-clock-notice') as HTMLElement).hidden).toBe(true);
        panel.destroy();
    });

    it('tidies the script outline: hides loaders and merges steps that wait on the same scene', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 7 });
        const panel = createPanel({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        openOnLiveGag(panel);

        const steps = Array.from(document.querySelectorAll('.scene-flow-step'));
        expect(steps.map((step) => step.querySelector('.scene-flow-guard')!.textContent)).toEqual([
            'At the start',
            'After rod snaps',
        ]);
        expect(steps[0]!.textContent).not.toMatch(/load message/i);
        expect(Array.from(steps[1]!.querySelectorAll('.scene-flow-target'), (el) => el.textContent)).toEqual([
            'reels in a boot',
            'reels in a fish',
        ]);
    });

    it('selects a scene from the step list and shows how to reach it', () => {
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        const startRun = vi.fn();
        sequenceTools.startRun = startRun;
        const panel = createTestTimelineDialog({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
        });
        openOnLiveGag(panel);

        // The first animated scene starts selected, with its preview panel.
        const pressed = () => document.querySelector('.scene-flow-targets button[aria-pressed="true"]')!;
        expect(pressed().textContent).toBe('rod snaps');
        expect(document.querySelector('.scene-flow-inspector h3')!.textContent).toBe('rod snaps');

        // A later random pick: its step is selected and the route to it is marked.
        const fish = Array.from(document.querySelectorAll<HTMLButtonElement>('.scene-flow-targets button')).find(
            (button) => button.textContent === 'reels in a fish',
        )!;
        fish.click();
        expect(pressed()).toBe(fish);
        expect(fish.closest('.scene-flow-step')!.classList.contains('is-selected')).toBe(true);
        const rodSnaps = Array.from(document.querySelectorAll<HTMLButtonElement>('.scene-flow-targets button')).find(
            (button) => button.textContent === 'rod snaps',
        )!;
        expect(rodSnaps.classList.contains('is-route')).toBe(true);
        expect(document.querySelector('.scene-flow-inspector p')!.textContent).toBe('After rod snaps');

        (document.querySelector('.scene-flow-play-button') as HTMLElement).click();
        expect(startRun).toHaveBeenCalledWith(
            expect.objectContaining({
                mode: 'preview-child',
                script: 'FISHY.ADS',
                tagId: 5,
                slot: 2,
                childTag: 3,
            }),
        );
        panel.destroy();
    });

    it('coordinates modal mutual exclusion via uiState without querying #settings-overlay', () => {
        const uiState = createJohnnyUIState();
        const sequenceTools = makeSequenceTools({ script: 'FISHY.ADS', tagId: 5 });
        const panel = createPanel({
            resolveEntry: resolveEntry as never,
            sequenceTools: sequenceTools as never,
            uiState,
        });
        const overlay = document.getElementById('scene-flow-overlay')!;

        // Uncoordinated DOM #settings-overlay does not block when uiState is 'none'.
        const fakeSettings = document.createElement('div');
        fakeSettings.id = 'settings-overlay';
        fakeSettings.setAttribute('aria-hidden', 'false');
        document.body.appendChild(fakeSettings);

        panel.open();
        expect(overlay.style.display).toBe('flex');
        expect(uiState.getState().activeDialog).toBe('timeline');
        panel.close();
        expect(uiState.getState().activeDialog).toBe('none');
        fakeSettings.remove();

        // uiState.activeDialog === 'settings' blocks open() and T shortcut.
        uiState.setActiveDialog('settings');
        panel.open();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
        expect(overlay.style.display).toBe('none');
        expect(uiState.getState().activeDialog).toBe('settings');

        uiState.setActiveDialog('none');
        panel.open();
        expect(overlay.style.display).toBe('flex');
        expect(uiState.getState().activeDialog).toBe('timeline');
    });
});
