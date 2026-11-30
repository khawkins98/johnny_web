import { describe, expect, it, vi } from 'vitest';
import { createDebugRunCoordinator } from '../debug-run-coordinator.ts';
import type { StorySequenceStatus } from '../game-package.ts';

describe('debug run coordinator', () => {
    const create = () => {
        const preview = vi.fn((script: string, tagId: number) => ({ script, tagId, preview: true }));
        const planFrom = vi.fn();
        const returnToLive = vi.fn();
        const status = vi.fn<() => StorySequenceStatus | null>(() => ({
            storyDay: 4,
            next: { script: 'ACTIVITY.ADS', tagId: 2 },
        }));
        const clearRun = vi.fn(() => status.mockReturnValue(null));
        let publishStatus!: (status: StorySequenceStatus | null) => void;
        const subscribeStatus = vi.fn((listener: (status: StorySequenceStatus | null) => void) => {
            publishStatus = listener;
            return vi.fn();
        });
        const stopRuntime = vi.fn();
        const stopAudio = vi.fn();
        const coordinator = createDebugRunCoordinator({
            sequenceTools: { preview, planFrom, returnToLive, clearRun, status, subscribeStatus },
            stopRuntime,
            stopAudio,
        })!;
        return {
            coordinator,
            preview,
            planFrom,
            returnToLive,
            clearRun,
            status,
            publishStatus,
            stopRuntime,
            stopAudio,
        };
    };

    it('holds the interrupted place for previews, and keeps a visit or preview without interrupting it', () => {
        const preview = vi.fn(
            (script: string, tagId: number, options?: { storyDay?: number; band?: string | null }) => ({
                script,
                tagId,
                preview: true,
                titleState: { storyDay: options?.storyDay, band: options?.band },
            }),
        );
        const holdPlace = vi.fn(),
            keepVisit = vi.fn(),
            planFrom = vi.fn(),
            returnToLive = vi.fn();
        let live: { storyDay: number; band: string | null } = { storyDay: 1, band: null };
        const stopRuntime = vi.fn();
        const coordinator = createDebugRunCoordinator({
            sequenceTools: {
                preview,
                planFrom,
                returnToLive,
                holdPlace,
                keepVisit,
                status: () => live,
                subscribeStatus: () => {},
            },
            stopRuntime,
        })!;
        expect(coordinator.keep()).toBe(false); // Nothing temporary to keep.

        coordinator.request({ mode: 'sequence', script: 'A.ADS', tagId: 1, storyDay: 6, band: 'night' });
        expect(holdPlace).not.toHaveBeenCalled(); // The story controller holds the place for visits.
        live = { storyDay: 6, band: 'night' };
        stopRuntime.mockClear();
        expect(coordinator.keep()).toBe(true);
        expect(keepVisit).toHaveBeenLastCalledWith({ storyDay: 6, band: 'night', preview: false });
        expect(stopRuntime).not.toHaveBeenCalled();

        live = { storyDay: 1, band: null };
        coordinator.request({ mode: 'preview', script: 'B.ADS', tagId: 2, storyDay: 3, band: 'early' });
        expect(holdPlace).toHaveBeenCalledWith('preview');
        coordinator.activate(coordinator.takeOverride()!);
        expect(coordinator.status()).toMatchObject({ storyDay: 3, band: 'early', preview: true });
        const statuses: Array<StorySequenceStatus | null> = [];
        coordinator.subscribeStatus((status) => statuses.push(status));
        stopRuntime.mockClear();
        expect(coordinator.keep()).toBe(true);
        expect(keepVisit).toHaveBeenLastCalledWith({ storyDay: 3, band: 'early', preview: true });
        expect(stopRuntime).not.toHaveBeenCalled();
        // Still the same gag, no longer reported as temporary.
        expect(statuses.at(-1)).toMatchObject({
            storyDay: 3,
            band: null,
            preview: false,
            active: { script: 'B.ADS', tagId: 2 },
        });
    });

    it('atomically interrupts the complete host attempt and queues a preview', () => {
        const { coordinator, preview, stopRuntime, stopAudio } = create();
        const attempt = coordinator.beginAttempt();

        coordinator.request({ mode: 'preview', script: 'BUILDING.ADS', tagId: 5, storyDay: 4 });

        expect(attempt.signal.aborted).toBe(true);
        expect(coordinator.interrupted(attempt)).toBe(true);
        expect(stopAudio).toHaveBeenCalledOnce();
        expect(stopRuntime).toHaveBeenCalledWith('script_override');
        expect(preview).toHaveBeenCalledWith('BUILDING.ADS', 5, { storyDay: 4 });
        expect(coordinator.takeOverride()).toEqual({ script: 'BUILDING.ADS', tagId: 5, preview: true });
        expect(coordinator.takeOverride()).toBeNull();
    });

    it('lets the latest repeated debug request win', () => {
        const { coordinator } = create();
        const firstAttempt = coordinator.beginAttempt();
        coordinator.request({ mode: 'preview', script: 'ACTIVITY.ADS', tagId: 1, storyDay: 1 });
        const secondAttempt = coordinator.beginAttempt();
        coordinator.request({ mode: 'preview', script: 'VISITOR.ADS', tagId: 6, storyDay: 10 });

        expect(coordinator.interrupted(firstAttempt)).toBe(true);
        expect(coordinator.interrupted(secondAttempt)).toBe(true);
        expect(coordinator.takeOverride()).toMatchObject({ script: 'VISITOR.ADS', tagId: 6 });
    });

    it('replaces the controller plan without retaining an older preview override', () => {
        const { coordinator, planFrom } = create();
        coordinator.request({ mode: 'preview', script: 'ACTIVITY.ADS', tagId: 1, storyDay: 1 });
        coordinator.request({ mode: 'sequence', script: 'FISHING.ADS', tagId: 3, storyDay: 4 });

        expect(planFrom).toHaveBeenCalledWith('FISHING.ADS', 3, { storyDay: 4 });
        expect(coordinator.takeOverride()).toBeNull();
    });

    it.each(['preview', 'preview-child', 'sequence'] as const)('forwards selected band for %s', (mode) => {
        const { coordinator, preview, planFrom } = create();
        coordinator.request({
            mode,
            script: 'MISCGAG.ADS',
            tagId: 1,
            storyDay: 3,
            band: 'night',
            slot: 1,
            childTag: 2,
        });
        expect(mode === 'sequence' ? planFrom : preview).toHaveBeenCalledWith('MISCGAG.ADS', 1, {
            storyDay: 3,
            band: 'night',
        });
    });

    it('return to live cancels the complete preview attempt and drops pending overrides', () => {
        const { coordinator, returnToLive, stopAudio, stopRuntime } = create();
        coordinator.request({ mode: 'preview', script: 'MISCGAG.ADS', tagId: 1, band: 'night' });
        coordinator.activate({ preview: true, titleState: { band: 'night', night: true, tidePhase: 12 } });
        expect(coordinator.status()).toMatchObject({ band: 'night', night: true, tidePhase: 12 });
        const attempt = coordinator.beginAttempt();
        coordinator.request({ mode: 'live' });
        expect(returnToLive).toHaveBeenCalledOnce();
        expect(attempt.signal.aborted).toBe(true);
        expect(coordinator.takeOverride()).toBeNull();
        expect(coordinator.status()!.band).toBeUndefined();
        expect(stopAudio).toHaveBeenCalledTimes(2);
        expect(stopRuntime).toHaveBeenLastCalledWith('script_override');
    });

    it('reports an active preview instead of the paused story queue', () => {
        const { coordinator, publishStatus } = create();
        const listener = vi.fn();
        coordinator.subscribeStatus(listener);
        listener.mockClear();

        coordinator.activate({
            script: 'VISITOR.ADS',
            tagId: 3,
            preview: true,
            titleState: { storyDay: 7, lowTide: true },
        });

        expect(coordinator.status()).toMatchObject({
            storyDay: 7,
            active: { script: 'VISITOR.ADS', tagId: 3 },
            preview: true,
            lowTide: true,
            resume: { storyDay: 4, next: { script: 'ACTIVITY.ADS', tagId: 2 } },
        });
        expect(listener).toHaveBeenCalledOnce();

        publishStatus(null);
        expect(listener).toHaveBeenCalledTimes(2);

        coordinator.activate({ script: 'FISHING.ADS', tagId: 4 });
        expect(coordinator.status()).toEqual({
            storyDay: 4,
            next: { script: 'ACTIVITY.ADS', tagId: 2 },
        });
    });

    it('returning to title clears queued previews and visible context without resuming playback', () => {
        const { coordinator, clearRun, stopRuntime } = create();
        coordinator.request({ mode: 'preview', script: 'MISCGAG.ADS', tagId: 1, band: 'night' });
        coordinator.activate({ preview: true, titleState: { band: 'night', night: true } });
        const listener = vi.fn();
        coordinator.subscribeStatus(listener);
        const attempt = coordinator.beginAttempt();

        coordinator.reset();

        expect(clearRun).toHaveBeenCalledOnce();
        expect(coordinator.status()).toBeNull();
        expect(listener).toHaveBeenLastCalledWith(null);
        expect(coordinator.takeOverride()).toBeNull();
        expect(attempt.signal.aborted).toBe(true);
        expect(coordinator.interruptionReason(attempt)).toBe('restart');
        expect(stopRuntime).toHaveBeenLastCalledWith('restart');
    });

    it('honors return to title when it overtakes an already aborted preview request', () => {
        const { coordinator } = create();
        const attempt = coordinator.beginAttempt();
        coordinator.request({ mode: 'preview', script: 'MISCGAG.ADS', tagId: 1, band: 'night' });
        coordinator.reset();
        expect(attempt.signal.reason).toBe('script_override');
        expect(coordinator.interruptionReason(attempt)).toBe('restart');
        expect(coordinator.takeOverride()).toBeNull();
    });

    it('forwards generic non-Johnny titleState fields and custom canKeep predicates', () => {
        const keepVisit = vi.fn();
        const coordinator = createDebugRunCoordinator({
            sequenceTools: {
                preview: (script, tagId, options) => ({
                    script,
                    tagId,
                    preview: true,
                    titleState: { storyDay: options?.storyDay ?? 2, weather: 'storm', chapter: 'bridge' },
                }),
                planFrom: vi.fn(),
                keepVisit,
                canKeep: (current) => (current as { weather?: string }).weather === 'storm',
                status: () => ({ storyDay: 1 }),
            },
            stopRuntime: vi.fn(),
        })!;

        coordinator.request({ mode: 'preview', script: 'SPACE.SCN', tagId: 9, storyDay: 2 });
        coordinator.activate(coordinator.takeOverride()!);

        const status = coordinator.status()!;
        expect(status).toMatchObject({
            storyDay: 2,
            weather: 'storm',
            chapter: 'bridge',
            preview: true,
            active: { script: 'SPACE.SCN', tagId: 9 },
        });
        expect('lowTide' in status).toBe(false);
        expect('band' in status).toBe(false);

        expect(coordinator.keep()).toBe(true);
        expect(keepVisit).toHaveBeenCalledWith({ storyDay: 2, band: null, preview: true });
        expect(coordinator.status()).toMatchObject({ preview: false, weather: 'storm' });
    });

    it('updates keptSelection before synchronous keepVisit status cascades and clears it on request()', () => {
        let publishToCoordinator: (status: StorySequenceStatus | null) => void = () => {};
        let liveStatus: StorySequenceStatus = { storyDay: 1 };
        const previewSelection = {
            script: 'VISITOR.ADS',
            tagId: 2,
            preview: true,
            titleState: { storyDay: 4, band: 'night' },
        };
        const keepVisit = vi.fn(() => {
            liveStatus = { storyDay: 4, band: 'night' };
            publishToCoordinator(liveStatus);
        });
        const coordinator = createDebugRunCoordinator({
            sequenceTools: {
                preview: () => previewSelection,
                planFrom: vi.fn(),
                returnToLive: vi.fn(),
                keepVisit,
                status: () => liveStatus,
                subscribeStatus: (listener) => {
                    publishToCoordinator = listener;
                    return () => {};
                },
            },
            stopRuntime: vi.fn(),
        })!;

        coordinator.request({ mode: 'preview', script: 'VISITOR.ADS', tagId: 2, storyDay: 4, band: 'night' });
        coordinator.activate(coordinator.takeOverride()!);

        const emitted: Array<StorySequenceStatus | null> = [];
        coordinator.subscribeStatus((status) => emitted.push(status));
        emitted.length = 0;

        expect(coordinator.keep()).toBe(true);
        expect(emitted.length).toBeGreaterThan(0);
        expect(emitted.every((entry) => entry?.preview === false && entry?.band === null)).toBe(true);

        // Returning to live clears keptSelection even if the same selection reference is reused.
        coordinator.request({ mode: 'live' });
        coordinator.request({ mode: 'preview', script: 'VISITOR.ADS', tagId: 2, storyDay: 4, band: 'night' });
        coordinator.activate(coordinator.takeOverride()!);
        expect(coordinator.status()).toMatchObject({ preview: true, band: 'night' });
    });

    it('unsubscribes upstream status, aborts active attempt, and neutralizes mutators on destroy()', () => {
        const upstreamUnsubscribe = vi.fn();
        let publishFromUpstream: (status: StorySequenceStatus | null) => void = () => {};
        const upstreamStatus = vi.fn<() => StorySequenceStatus | null>(() => ({ storyDay: 1, band: 'night' }));
        const subscribeStatus = vi.fn((listener: (status: StorySequenceStatus | null) => void) => {
            publishFromUpstream = listener;
            return upstreamUnsubscribe;
        });
        const preview = vi.fn((script: string, tagId: number) => ({ script, tagId, preview: true }));
        const planFrom = vi.fn();
        const returnToLive = vi.fn();
        const holdPlace = vi.fn();
        const keepVisit = vi.fn();
        const clearRun = vi.fn();
        const stopRuntime = vi.fn();
        const stopAudio = vi.fn();
        const coordinator = createDebugRunCoordinator({
            sequenceTools: {
                preview,
                planFrom,
                returnToLive,
                holdPlace,
                keepVisit,
                clearRun,
                status: upstreamStatus,
                subscribeStatus,
            },
            stopRuntime,
            stopAudio,
        })!;

        const downstreamListener = vi.fn();
        coordinator.subscribeStatus(downstreamListener);
        downstreamListener.mockClear();
        upstreamStatus.mockClear();
        const attempt = coordinator.beginAttempt();

        coordinator.destroy();
        coordinator.destroy();

        expect(upstreamUnsubscribe).toHaveBeenCalledOnce();
        expect(attempt.signal.aborted).toBe(true);
        expect(attempt.signal.reason).toBe('destroy');

        // Upstream publications after teardown neither query status nor reach downstream listeners.
        publishFromUpstream({ storyDay: 2 });
        expect(upstreamStatus).not.toHaveBeenCalled();
        expect(downstreamListener).not.toHaveBeenCalled();

        // Stale coordinator mutators do not stop runtime/audio or mutate shared sequenceTools.
        expect(coordinator.request({ mode: 'preview', script: 'ACTIVITY.ADS', tagId: 1, storyDay: 2 })).toBeNull();
        expect(coordinator.keep()).toBe(false);
        coordinator.reset();
        coordinator.activate({ script: 'FISHING.ADS', tagId: 3, preview: true });
        const postDestroyAttempt = coordinator.beginAttempt();
        expect(postDestroyAttempt.signal.aborted).toBe(true);
        expect(postDestroyAttempt.signal.reason).toBe('destroy');
        expect(stopRuntime).not.toHaveBeenCalled();
        expect(stopAudio).not.toHaveBeenCalled();
        expect(preview).not.toHaveBeenCalled();
        expect(planFrom).not.toHaveBeenCalled();
        expect(returnToLive).not.toHaveBeenCalled();
        expect(holdPlace).not.toHaveBeenCalled();
        expect(keepVisit).not.toHaveBeenCalled();
        expect(clearRun).not.toHaveBeenCalled();
        expect(upstreamStatus).not.toHaveBeenCalled();
        expect(downstreamListener).not.toHaveBeenCalled();

        // New subscriptions after destroy do not retain listeners either.
        const lateListener = vi.fn();
        coordinator.subscribeStatus(lateListener);
        expect(lateListener).not.toHaveBeenCalled();
    });

    it('validates preview target before mutating holdPlace state', () => {
        const holdPlace = vi.fn();
        const stopRuntime = vi.fn();
        const coordinator = createDebugRunCoordinator({
            sequenceTools: {
                preview: () => {
                    throw new RangeError('Unknown scene BOGUS.ADS#99');
                },
                planFrom: vi.fn(),
                holdPlace,
                status: () => ({ storyDay: 1 }),
                subscribeStatus: () => () => {},
            },
            stopRuntime,
        })!;

        expect(() => coordinator.request({ mode: 'preview', script: 'BOGUS.ADS', tagId: 99, storyDay: 1 })).toThrow(
            RangeError,
        );
        expect(holdPlace).not.toHaveBeenCalled();
        expect(stopRuntime).not.toHaveBeenCalled();
    });

    it('validates required target fields per debug run mode without mutating state', () => {
        const { coordinator, stopRuntime } = create();

        expect(() => coordinator.request({ mode: 'preview', tagId: 1 })).toThrow(TypeError);
        expect(() => coordinator.request({ mode: 'sequence', script: 'ACTIVITY.ADS' })).toThrow(TypeError);
        expect(() =>
            coordinator.request({ mode: 'preview-child', script: 'ACTIVITY.ADS', tagId: 1, childTag: 2 }),
        ).toThrow(TypeError);
        expect(stopRuntime).not.toHaveBeenCalled();
    });
});
