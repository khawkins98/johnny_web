// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TIDE_BANDS } from '../../../story-steps.ts';
import { createIslandLogDrawer } from '../island-log-drawer.ts';
import type { DebugSequenceStatus, EnhancedSequenceTools } from '../island-log-drawer.ts';

describe('island-log-drawer', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
    });

    afterEach(() => {
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    const mountDrawer = (overrides: Partial<Parameters<typeof createIslandLogDrawer>[0]> = {}) => {
        const hud = document.createElement('section');
        hud.id = 'enhanced-hud';
        document.body.appendChild(hud);
        let notify!: (status: DebugSequenceStatus | null) => void;
        const unsubscribe = vi.fn();
        const sequenceTools: EnhancedSequenceTools = {
            getStoryDay: () => 1,
            setStoryDay: vi.fn((d) => d),
            startRun: vi.fn(),
            subscribeStatus: (fn) => {
                notify = fn;
                fn(null);
                return unsubscribe;
            },
        };
        const drawer = createIslandLogDrawer({
            hud,
            sequenceTools,
            ...overrides,
        });
        return { hud, drawer, sequenceTools, notify, unsubscribe };
    };

    it('manages open state, syncVisibility, and close request callback', () => {
        const onOpenChange = vi.fn();
        const onCloseRequest = vi.fn();
        let hudVisible = true;
        const { drawer } = mountDrawer({
            isHudVisible: () => hudVisible,
            onOpenChange,
            onCloseRequest,
        });

        const log = document.getElementById('jc-log')!;
        expect(log.hidden).toBe(true);
        expect(drawer.isOpen()).toBe(false);

        drawer.setOpen(true);
        expect(drawer.isOpen()).toBe(true);
        expect(log.hidden).toBe(false);
        expect(onOpenChange).toHaveBeenLastCalledWith(true);

        // Hiding HUD hides #jc-log without clearing railOpen; restoring shows it again
        hudVisible = false;
        drawer.syncVisibility(false);
        expect(log.hidden).toBe(true);
        expect(drawer.isOpen()).toBe(true);
        hudVisible = true;
        drawer.syncVisibility(true);
        expect(log.hidden).toBe(false);

        (log.querySelector('.jc-log-close') as HTMLButtonElement).click();
        expect(drawer.isOpen()).toBe(false);
        expect(log.hidden).toBe(true);
        expect(onCloseRequest).toHaveBeenCalledOnce();

        drawer.destroy();
    });

    it('renders day track, weather tide, gagName fallbacks, watch time, and progress', () => {
        const resolveEntry = vi.fn((script: string) => {
            if (script === 'THROWING.ADS') throw new Error('boom');
            if (script === 'FISHING.ADS') {
                return { scenes: [{ tagId: { id: 1, description: 'Reeling in a boot' } }] };
            }
            return { scenes: [] };
        });
        const { drawer, notify } = mountDrawer({ resolveEntry });

        // null active -> 'Johnny settles in'
        expect(document.getElementById('jc-current-gag')!.textContent).toBe('Johnny settles in');

        // POSE -> 'A moment on the island'
        notify({
            storyDay: 4,
            band: 'midday',
            lowTide: true,
            active: { script: 'POSE', tagId: 2 },
            current: 1,
            total: 3,
        });
        drawer.render({ day: 4, band: TIDE_BANDS[1], playbackRate: 2, watching: 125 });
        expect(document.getElementById('jc-log-day')!.textContent).toBe('Day 4 of 11');
        expect(document.getElementById('jc-log-weather')!.textContent).toContain('Low tide');
        expect(document.getElementById('jc-current-gag')!.textContent).toBe('A moment on the island');
        expect(document.getElementById('jc-visit-count')!.textContent).toBe('1 / 3');
        expect(document.getElementById('jc-watch-time')!.textContent).toBe('02:05');
        expect(document.getElementById('jc-live-speed')!.textContent).toBe('2×');
        expect(document.getElementById('jc-days-seen')!.textContent).toBe('2 / 11');

        const day4Mark = document.querySelector('.jc-day-track [data-day="4"]')!;
        const day1Mark = document.querySelector('.jc-day-track [data-day="1"]')!;
        expect(day4Mark.classList.contains('is-current')).toBe(true);
        expect(day4Mark.classList.contains('is-visited')).toBe(true);
        expect(day1Mark.classList.contains('is-current')).toBe(false);
        expect(day1Mark.classList.contains('is-visited')).toBe(true);

        // Resolved ADS description (1-based current: 2 -> '2 / 4')
        notify({
            storyDay: 4,
            band: 'night',
            lowTide: false,
            active: { script: 'FISHING.ADS', tagId: 1 },
            current: 2,
            total: 4,
        });
        drawer.render({ day: 4, band: TIDE_BANDS[2], playbackRate: 1, watching: 0 });
        expect(document.getElementById('jc-current-gag')!.textContent).toBe('Reeling in a boot');
        expect(document.getElementById('jc-log-weather')!.textContent).toContain('High tide');
        expect(document.getElementById('jc-visit-count')!.textContent).toBe('2 / 4');
        const progress = document.getElementById('jc-visit-progress') as HTMLProgressElement;
        expect(progress.max).toBe(4);
        expect(progress.value).toBe(2);

        // Missing description strips .ADS; thrown resolveEntry keeps script name
        notify({ storyDay: 4, active: { script: 'UNKNOWN.ADS', tagId: 9 }, preview: true, current: 1, total: 1 });
        expect(document.getElementById('jc-current-gag')!.textContent).toBe('UNKNOWN · 9');
        notify({ storyDay: 4, active: { script: 'THROWING.ADS', tagId: 7 }, current: 1, total: 2 });
        expect(document.getElementById('jc-current-gag')!.textContent).toBe('THROWING.ADS · 7');

        drawer.destroy();
    });

    it('handles day/gag navigation bounds, wraparound, missing tools, and startRun error recovery', () => {
        const onAnnounce = vi.fn();
        const startRun = vi.fn();
        const { drawer } = mountDrawer({
            onAnnounce,
            sequenceTools: {
                getStoryDay: () => 1,
                setStoryDay: vi.fn(),
                startRun,
                subscribeStatus: (fn) => {
                    fn({ storyDay: 1, band: 'early' });
                    return () => {};
                },
            },
        });

        const dayPrev = document.getElementById('jc-day-prev') as HTMLButtonElement;
        const dayNext = document.getElementById('jc-day-next') as HTMLButtonElement;
        const jumpDay = document.getElementById('jc-jump-day') as HTMLSelectElement;
        const jumpGag = document.getElementById('jc-jump-gag') as HTMLSelectElement;

        // Day 1 disables prev
        expect(dayPrev.disabled).toBe(true);
        expect(dayNext.disabled).toBe(false);

        // Day 11 disables next
        jumpDay.value = '11';
        jumpDay.dispatchEvent(new Event('change'));
        expect(dayNext.disabled).toBe(true);
        expect(dayPrev.disabled).toBe(false);

        // Gag prev wraps from index 0 to last option; gag next wraps back to 0
        const optionCount = jumpGag.options.length;
        expect(optionCount).toBeGreaterThan(1);
        jumpGag.value = '0';
        document.getElementById('jc-gag-prev')!.click();
        expect(jumpGag.value).toBe(String(optionCount - 1));
        document.getElementById('jc-gag-next')!.click();
        expect(jumpGag.value).toBe('0');

        // startRun throw populates #jc-log-error and onAnnounce; next success clears both
        startRun.mockImplementationOnce(() => {
            throw new Error('failed run');
        });
        document.getElementById('jc-play-gag')!.click();
        expect(document.getElementById('jc-log-error')!.textContent).toBe(
            'Could not start that visit. Try another gag.',
        );
        expect(onAnnounce).toHaveBeenLastCalledWith('Could not start that visit. Try another gag.');

        document.getElementById('jc-play-gag')!.click();
        expect(document.getElementById('jc-log-error')!.textContent).toBe('');
        expect(onAnnounce).toHaveBeenLastCalledWith('');

        drawer.destroy();

        // Missing setStoryDay disables day buttons while leaving gag buttons enabled
        const { drawer: drawerNoDay } = mountDrawer({
            sequenceTools: {
                getStoryDay: () => 2,
                startRun: vi.fn(),
            },
        });
        expect((document.getElementById('jc-play-day') as HTMLButtonElement).disabled).toBe(true);
        expect((document.getElementById('jc-day-prev') as HTMLButtonElement).disabled).toBe(true);
        expect((document.getElementById('jc-day-next') as HTMLButtonElement).disabled).toBe(true);
        expect((document.getElementById('jc-play-gag') as HTMLButtonElement).disabled).toBe(false);
        drawerNoDay.destroy();
    });

    it('unsubscribes subscribeStatus and removes #jc-log on idempotent destroy()', () => {
        const { drawer, unsubscribe } = mountDrawer();
        expect(document.getElementById('jc-log')).not.toBeNull();

        drawer.destroy();
        expect(unsubscribe).toHaveBeenCalledOnce();
        expect(document.getElementById('jc-log')).toBeNull();
        expect(() => drawer.destroy()).not.toThrow();
    });

    it('renders 1-based #jc-visit-count cleanly and treats post-destroy imperative calls as no-ops', () => {
        const onOpenChange = vi.fn();
        const { drawer, notify } = mountDrawer({ onOpenChange });
        const countEl = document.getElementById('jc-visit-count')!;
        const progressEl = document.getElementById('jc-visit-progress') as HTMLProgressElement;

        // First gag (1-based current: 1) renders '1 / 18', not '2 / 18'
        notify({ storyDay: 1, active: { script: 'FISHING.ADS', tagId: 1 }, current: 1, total: 18 });
        expect(countEl.textContent).toBe('1 / 18');
        expect(progressEl.value).toBe(1);
        expect(progressEl.max).toBe(18);

        // Queued state (current: 0) and out-of-range clamping
        notify({ storyDay: 1, active: null, current: 0, total: 18 });
        expect(countEl.textContent).toBe('0 / 18');
        notify({ storyDay: 1, active: { script: 'FISHING.ADS', tagId: 1 }, current: 99, total: 18 });
        expect(countEl.textContent).toBe('18 / 18');
        notify({ storyDay: 1, active: null, current: 0, total: 0 });
        expect(countEl.textContent).toBe('—');
        expect(progressEl.value).toBe(0);

        drawer.destroy();
        onOpenChange.mockClear();
        drawer.setOpen(true);
        drawer.syncVisibility(true);
        drawer.render({ day: 2, band: TIDE_BANDS[0], playbackRate: 4, watching: 10 });
        expect(onOpenChange).not.toHaveBeenCalled();
        expect(drawer.isOpen()).toBe(false);
    });
});
