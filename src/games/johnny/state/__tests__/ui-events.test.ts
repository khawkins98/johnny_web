import { describe, expect, it, vi } from 'vitest';
import { createAppEventBus, createJohnnyUIState, type JohnnyUISnapshot } from '../ui-events.ts';

describe('AppEventBus', () => {
    it('dispatches typed payloads to subscribers and supports safe unsubscribe during emit', () => {
        const bus = createAppEventBus<{ ping: number; label: string }>();
        const received: number[] = [];
        let unsubFirst: () => void = () => {};

        unsubFirst = bus.on('ping', (value) => {
            received.push(value);
            unsubFirst();
        });
        const second = vi.fn();
        bus.on('ping', second);

        bus.emit('ping', 1);
        bus.emit('ping', 2);

        expect(received).toEqual([1]);
        expect(second).toHaveBeenCalledTimes(2);
        expect(second).toHaveBeenNthCalledWith(1, 1);
        expect(second).toHaveBeenNthCalledWith(2, 2);

        bus.clear();
        bus.emit('ping', 3);
        expect(second).toHaveBeenCalledTimes(2);
    });
});

describe('JohnnyUIState', () => {
    it('starts with frozen defaults and honors initial overrides', () => {
        const ui = createJohnnyUIState();
        const snapshot = ui.getState();
        expect(snapshot).toEqual({
            playing: false,
            fullView: false,
            tvTab: 'shown',
            overlay: 'none',
            activeDialog: 'none',
        });
        expect(Object.isFrozen(snapshot)).toBe(true);

        const custom = createJohnnyUIState({ playing: true, overlay: 'title', activeDialog: 'settings' });
        expect(custom.getState()).toEqual({
            playing: true,
            fullView: false,
            tvTab: 'shown',
            overlay: 'title',
            activeDialog: 'settings',
        });
    });

    it('emits channel events and subscribe snapshots idempotently', () => {
        const ui = createJohnnyUIState();
        const playingEvents: boolean[] = [];
        const fullViewEvents: boolean[] = [];
        const tvTabEvents: string[] = [];
        const overlayEvents: string[] = [];
        const dialogEvents: string[] = [];
        const snapshots: Array<[JohnnyUISnapshot, JohnnyUISnapshot]> = [];

        const offPlaying = ui.on('playing', (v) => playingEvents.push(v));
        ui.on('fullView', (v) => fullViewEvents.push(v));
        ui.on('tvTab', (v) => tvTabEvents.push(v));
        ui.on('overlay', (v) => overlayEvents.push(v));
        ui.on('activeDialog', (v) => dialogEvents.push(v));
        const offSub = ui.subscribe((next, prev) => snapshots.push([next, prev]));

        ui.setOverlay('title');
        ui.setOverlay('title'); // Idempotent
        ui.setPlaying(true);
        ui.setPlaying(true); // Idempotent
        ui.setFullView(true);
        ui.setTvTab('hidden');
        ui.setActiveDialog('timeline');
        ui.setActiveDialog('timeline'); // Idempotent
        ui.setActiveDialog('none');

        offPlaying();
        offSub();
        ui.setPlaying(false);

        expect(playingEvents).toEqual([true]);
        expect(fullViewEvents).toEqual([true]);
        expect(tvTabEvents).toEqual(['hidden']);
        expect(overlayEvents).toEqual(['title']);
        expect(dialogEvents).toEqual(['timeline', 'none']);
        expect(snapshots).toHaveLength(6);
        expect(snapshots[0]![1].overlay).toBe('none');
        expect(snapshots[0]![0].overlay).toBe('title');
        expect(snapshots[4]![0]).toEqual({
            playing: true,
            fullView: true,
            tvTab: 'hidden',
            overlay: 'title',
            activeDialog: 'timeline',
        });
        expect(snapshots[5]![0]).toEqual({
            playing: true,
            fullView: true,
            tvTab: 'hidden',
            overlay: 'title',
            activeDialog: 'none',
        });
    });

    it('resets state to defaults and clears all listeners', () => {
        const ui = createJohnnyUIState();
        const listener = vi.fn();
        ui.subscribe(listener);
        ui.setPlaying(true);
        ui.setFullView(true);
        ui.setActiveDialog('settings');
        expect(listener).toHaveBeenCalledTimes(3);

        ui.reset();
        expect(ui.getState()).toEqual({
            playing: false,
            fullView: false,
            tvTab: 'shown',
            overlay: 'none',
            activeDialog: 'none',
        });

        ui.setOverlay('data-error');
        expect(listener).toHaveBeenCalledTimes(3);
    });
});
