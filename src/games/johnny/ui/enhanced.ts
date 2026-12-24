import './styles/index.ts';
import { browserPlayback } from '../../../dgds/hosts/browser-playback.ts';
import { __DEBUG__ } from '../../../dgds/hosts/browser-process.ts';
import { isTextInput, isTyping } from '../../../dgds/hosts/dom-input.ts';
import type { PreferencesStore } from '../state/preferences-store.ts';
import type { JohnnyUIState } from '../state/ui-events.ts';
import { TIDE_BANDS, bandForPhase } from '../story-steps.ts';
import { ownerDoc, ownerWin } from './dom-context.ts';
import { createIslandLogDrawer, type IslandLogSequenceTools } from './enhanced/island-log-drawer.ts';
import { createPlaybackShelf, SHELF_SETTING_KEY } from './enhanced/playback-shelf.ts';
import { createTvCabinet, PLAYBACK_RATES, TV_TAB_SETTING_KEY } from './enhanced/tv-cabinet.ts';
import { SOUND_SETTING_KEY } from './settings.ts';

export { SHELF_SETTING_KEY, TV_TAB_SETTING_KEY };
export type { IslandLogSequenceTools };

interface EnhancedSettingsHandle {
    open: () => void;
    openPicture?: () => void;
    cyclePicturePreset?: () => string;
    getPicturePresetName?: () => string;
    subscribePicturePreset?: (listener: (name: string) => void) => () => void;
    refreshLayout?: () => void;
}

interface EnhancedUIHandle {
    hud: HTMLElement;
    setHudVisible: (value: boolean) => void;
    setRailOpen: (value: boolean) => void;
    setShelfReceded: (value: boolean, options?: { persist?: boolean }) => void;
    destroy: () => void;
}

interface SetupEnhancedUIOptions {
    settings?: EnhancedSettingsHandle | null;
    sequenceTools?: IslandLogSequenceTools | null;
    sceneFlow?: { open: () => void } | null;
    resolveEntry?: (name: string) => unknown;
    preferences: PreferencesStore;
    uiState: JohnnyUIState;
    isCurrentMount?: () => boolean;
    doc?: Document;
}

/** Shared playback chrome. The engine and coordinator remain the only playback owners. */
export function setupEnhancedUI({
    settings = null,
    sequenceTools = null,
    sceneFlow = null,
    resolveEntry = () => null,
    preferences,
    uiState,
    isCurrentMount = () => true,
    doc,
}: SetupEnhancedUIOptions): EnhancedUIHandle {
    const resolvedDoc = ownerDoc(doc);
    const win = ownerWin(resolvedDoc);
    const scheduleFrame = (cb: FrameRequestCallback): number =>
        typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame(cb) : requestAnimationFrame(cb);
    const cancelFrame = (id: number): void =>
        typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame(id) : cancelAnimationFrame(id);

    const hud = resolvedDoc.createElement('section');
    hud.id = 'enhanced-hud';
    hud.setAttribute('aria-label', 'Playback controls');
    resolvedDoc.body?.append(hud);

    let destroyed = false;
    let initialized = false;
    let animationFrame: number | null = null;
    let lastPaint = -Infinity;
    let lastSignature = '';
    let watching = 0;
    let previousTime: number | null = null;

    const tvCabinet = createTvCabinet({
        hud,
        preferences,
        uiState,
        isCurrentMount,
        onCycleSpeed: () => shelf.cycleSpeed(),
        onCyclePicturePreset: () => settings?.cyclePicturePreset?.(),
        getPicturePresetName: () => settings?.getPicturePresetName?.() ?? '',
        subscribePicturePreset: (listener) => settings?.subscribePicturePreset?.(listener) ?? (() => {}),
        onTvTabChange: () => {
            if (initialized) shelf.syncRestoreBar();
        },
        onPlaybackChange: () => {
            if (initialized) {
                previousTime = null;
                renderStatus();
            }
        },
    });

    const refreshLayout = (): void => {
        settings?.refreshLayout?.();
        if (!destroyed) tvCabinet.positionScreenOverlays();
    };

    const shelf = createPlaybackShelf({
        hud,
        preferences,
        uiState,
        isCurrentMount,
        isTvTabVisible: tvCabinet.isTvTabVisible,
        onDismissTvTab: tvCabinet.dismissTvTab,
        onToggleLog: () => logDrawer.setOpen(!logDrawer.isOpen()),
        onOpenTimeline: () => sceneFlow?.open(),
        onOpenPicture: () => settings?.openPicture?.(),
        onOpenOptions: () => settings?.open(),
        onRefreshLayout: refreshLayout,
        onSyncLogVisibility: (hudVisible) => {
            if (initialized) logDrawer.syncVisibility(hudVisible);
        },
        getRailOpen: () => (initialized ? logDrawer.isOpen() : false),
        onSpeedChange: () => {
            if (initialized) renderStatus();
        },
        onSoundChange: () => {
            if (initialized) renderStatus();
        },
    });

    const logDrawer = createIslandLogDrawer({
        hud,
        sequenceTools,
        resolveEntry,
        isHudVisible: shelf.isHudVisible,
        onOpenChange: (open) => {
            tvCabinet.setCabinetInert(open);
            shelf.updateLogButtonState(open && shelf.isHudVisible(), open);
            refreshLayout();
        },
        onCloseRequest: () => shelf.focusLogButton(),
        onAnnounce: (message) => shelf.announce(message),
        onStatusChange: () => {
            if (initialized) renderStatus();
        },
    });

    function renderStatus(): void {
        if (destroyed || !isCurrentMount()) return;
        const p = __DEBUG__.getPresentation();
        const status = logDrawer.getStatus();
        const day = status?.storyDay ?? sequenceTools?.getStoryDay?.() ?? 1;
        const band = TIDE_BANDS.find(
            (b) => b.id === (status?.band || bandForPhase(status?.tidePhase as number | null | undefined)?.id),
        );
        const current = status?.total ? Math.max(0, Math.min(status.total, status.current ?? 0)) : 0;
        const muted = preferences.get(SOUND_SETTING_KEY) === 'off';
        const signature = JSON.stringify([
            muted,
            p.scene,
            p.name,
            p.playbackRate,
            browserPlayback.paused,
            day,
            band?.id,
            status?.active,
            status?.total,
            current,
            status?.preview,
            logDrawer.getSeenCount(),
            Math.floor(watching),
        ]);
        if (signature === lastSignature) return;
        lastSignature = signature;
        shelf.renderStatus({
            day,
            bandLabel: band?.label || 'On island time',
            playbackRate: p.playbackRate,
            muted,
        });
        tvCabinet.render({
            playbackRate: p.playbackRate,
            paused: browserPlayback.paused,
        });
        logDrawer.render({
            day,
            band,
            playbackRate: p.playbackRate,
            watching,
        });
    }

    const unsubscribeSoundPref = preferences.subscribe(SOUND_SETTING_KEY, () => {
        if (!destroyed) renderStatus();
    });

    function render(time: number): void {
        if (destroyed || !isCurrentMount()) return;
        if (!resolvedDoc.hidden && !browserPlayback.paused) {
            if (previousTime != null) watching += (time - previousTime) / 1000;
            previousTime = time;
            if (time - lastPaint >= 250) {
                renderStatus();
                lastPaint = time;
            }
        } else {
            previousTime = null;
            renderStatus();
        }
        if (!resolvedDoc.hidden) tvCabinet.positionScreenOverlays();
        animationFrame = scheduleFrame(render);
    }

    const handleKeydown = (event: KeyboardEvent): void => {
        if (destroyed || !isCurrentMount() || uiState.getState().activeDialog !== 'none') return;
        shelf.markKeyboardInput();
        if (event.key === 'Escape' && uiState.getState().fullView) {
            event.preventDefault();
            shelf.setFullView(false);
            return;
        }
        if (event.key === 'Escape' && !shelf.isHudVisible()) {
            event.preventDefault();
            shelf.setHudVisible(true);
            return;
        }
        if (event.key === 'Escape' && shelf.isShelfPeeking() && (shelf.isPeekPinned() || shelf.isFocusOnShelf())) {
            event.preventDefault();
            shelf.setShelfPeek(false, { moveFocus: false });
            shelf.focusShelfHandle();
            return;
        }
        if (event.key === 'Escape' && logDrawer.isOpen()) {
            event.preventDefault();
            logDrawer.setOpen(false);
            shelf.focusLogButton();
            return;
        }
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key.toLowerCase() === 'h' && !event.repeat && !isTextInput(event.target)) {
            event.preventDefault();
            shelf.setHudVisible(!shelf.isHudVisible());
            return;
        }
        if (event.key.toLowerCase() === 'f' && !event.repeat && !isTextInput(event.target)) {
            event.preventDefault();
            shelf.toggleFullView();
            return;
        }
        if (event.key.toLowerCase() === 'b' && !event.repeat && shelf.isHudVisible() && !isTextInput(event.target)) {
            event.preventDefault();
            shelf.toggleShelf();
            if (shelf.isShelfReceded()) tvCabinet.screenMessage('Shelf tucked away · point at it or press B');
            return;
        }
        if (isTyping(event.target)) return;
        const p = __DEBUG__.getPresentation();
        const index = Math.max(0, PLAYBACK_RATES.indexOf(p.playbackRate));
        if ((event.code === 'Space' || event.key === ' ') && !event.repeat) {
            event.preventDefault();
            tvCabinet.togglePause();
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            __DEBUG__.stepScene(event.key === 'ArrowRight' ? 1 : -1);
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            const nextRate = PLAYBACK_RATES[Math.max(0, Math.min(3, index + (event.key === 'ArrowUp' ? 1 : -1)))] ?? 1;
            __DEBUG__.setPlaybackRate(nextRate);
        }
    };

    const resetVisibilityClock = (): void => {
        previousTime = null;
    };
    resolvedDoc.addEventListener('visibilitychange', resetVisibilityClock);
    win.addEventListener('keydown', handleKeydown, true);
    const onResize = (): void => {
        if (!isCurrentMount()) return;
        refreshLayout();
    };
    win.addEventListener('resize', onResize);

    initialized = true;
    renderStatus();
    animationFrame = scheduleFrame(render);

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        if (animationFrame !== null) {
            cancelFrame(animationFrame);
            animationFrame = null;
        }
        unsubscribeSoundPref();
        resolvedDoc.removeEventListener('visibilitychange', resetVisibilityClock);
        win.removeEventListener('keydown', handleKeydown, true);
        win.removeEventListener('resize', onResize);
        logDrawer.destroy();
        shelf.destroy();
        tvCabinet.destroy();
        hud.remove();
        if (isCurrentMount()) {
            refreshLayout();
        }
    };

    return {
        hud,
        setHudVisible: shelf.setHudVisible,
        setRailOpen: logDrawer.setOpen,
        setShelfReceded: shelf.setShelfReceded,
        destroy,
    };
}
