import './styles/index.ts';
import { browserPlayback } from '../../../dgds/hosts/browser-playback.ts';
import { __DEBUG__ } from '../../../dgds/hosts/browser-process.ts';
import { isTextInput, isTyping } from '../../../dgds/hosts/dom-input.ts';
import { getSharedPreferencesStore, type PreferencesStore } from '../state/preferences-store.ts';
import { createJohnnyUIState, type JohnnyUIState } from '../state/ui-events.ts';
import { TIDE_BANDS, bandForPhase } from '../story-steps.ts';
import { createIslandLogDrawer } from './enhanced/island-log-drawer.ts';
import { createPlaybackShelf, SHELF_SETTING_KEY } from './enhanced/playback-shelf.ts';
import { createTvCabinet, PLAYBACK_RATES, TV_TAB_SETTING_KEY } from './enhanced/tv-cabinet.ts';
import type { SequenceTools } from './sequence-tools.ts';

export { SHELF_SETTING_KEY, TV_TAB_SETTING_KEY };

interface EnhancedSettingsHandle {
    open: () => void;
    openPicture?: () => void;
    cyclePicturePreset?: () => string;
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
    sequenceTools?: SequenceTools | null;
    sceneFlow?: { open: () => void } | null;
    resolveEntry?: (name: string) => unknown;
    preferences?: PreferencesStore;
    uiState?: JohnnyUIState;
}

/** Shared playback chrome. The engine and coordinator remain the only playback owners. */
export function setupEnhancedUI({
    settings = null,
    sequenceTools = null,
    sceneFlow = null,
    resolveEntry = () => null,
    preferences = getSharedPreferencesStore(),
    uiState = createJohnnyUIState(),
}: SetupEnhancedUIOptions = {}): EnhancedUIHandle {
    const hud = document.createElement('section');
    hud.id = 'enhanced-hud';
    hud.setAttribute('aria-label', 'Playback controls');
    document.body.append(hud);

    let destroyed = false;
    let initialized = false;
    let animationFrame: number | null = null;
    let lastPaint = -Infinity;
    let lastStatus: {
        muted: boolean;
        scene: number | null;
        name: string;
        playbackRate: number;
        paused: boolean;
        day: number;
        bandId: string | undefined;
        activeScript: string | undefined;
        activeTagId: number | undefined;
        total: number | undefined;
        current: number;
        preview: boolean | undefined;
        seenCount: number;
        watchingSeconds: number;
    } | null = null;
    let watching = 0;
    let previousTime: number | null = null;

    const tvCabinet = createTvCabinet({
        hud,
        preferences,
        uiState,
        onCycleSpeed: () => shelf.cycleSpeed(),
        onCyclePicturePreset: () => settings?.cyclePicturePreset?.(),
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
        if (destroyed) return;
        const p = __DEBUG__.getPresentation();
        const status = logDrawer.getStatus();
        const day = status?.storyDay ?? sequenceTools?.getStoryDay?.() ?? 1;
        const band = TIDE_BANDS.find(
            (b) => b.id === (status?.band || bandForPhase(status?.tidePhase as number | null | undefined)?.id),
        );
        const current = status?.total ? Math.max(0, Math.min(status.total, status.current ?? 0)) : 0;
        const muted = preferences.get('jc-sound') === 'off';
        const paused = browserPlayback.paused;
        const bandId = band?.id;
        const activeScript = status?.active?.script;
        const activeTagId = status?.active?.tagId;
        const total = status?.total;
        const preview = status?.preview;
        const seenCount = logDrawer.getSeenCount();
        const watchingSeconds = Math.floor(watching);
        if (
            lastStatus !== null &&
            lastStatus.muted === muted &&
            lastStatus.scene === p.scene &&
            lastStatus.name === p.name &&
            lastStatus.playbackRate === p.playbackRate &&
            lastStatus.paused === paused &&
            lastStatus.day === day &&
            lastStatus.bandId === bandId &&
            lastStatus.activeScript === activeScript &&
            lastStatus.activeTagId === activeTagId &&
            lastStatus.total === total &&
            lastStatus.current === current &&
            lastStatus.preview === preview &&
            lastStatus.seenCount === seenCount &&
            lastStatus.watchingSeconds === watchingSeconds
        ) {
            return;
        }
        if (lastStatus === null) {
            lastStatus = {
                muted,
                scene: p.scene,
                name: p.name,
                playbackRate: p.playbackRate,
                paused,
                day,
                bandId,
                activeScript,
                activeTagId,
                total,
                current,
                preview,
                seenCount,
                watchingSeconds,
            };
        } else {
            lastStatus.muted = muted;
            lastStatus.scene = p.scene;
            lastStatus.name = p.name;
            lastStatus.playbackRate = p.playbackRate;
            lastStatus.paused = paused;
            lastStatus.day = day;
            lastStatus.bandId = bandId;
            lastStatus.activeScript = activeScript;
            lastStatus.activeTagId = activeTagId;
            lastStatus.total = total;
            lastStatus.current = current;
            lastStatus.preview = preview;
            lastStatus.seenCount = seenCount;
            lastStatus.watchingSeconds = watchingSeconds;
        }
        shelf.renderStatus({
            day,
            bandLabel: band?.label || 'On island time',
            playbackRate: p.playbackRate,
            muted,
        });
        tvCabinet.render({
            playbackRate: p.playbackRate,
            paused,
        });
        logDrawer.render({
            day,
            band,
            playbackRate: p.playbackRate,
            watching,
        });
    }

    const unsubscribeSoundPref = preferences.subscribe('jc-sound', () => {
        if (!destroyed) renderStatus();
    });

    function render(time: number): void {
        if (destroyed) return;
        if (!document.hidden && !browserPlayback.paused) {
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
        if (!document.hidden) tvCabinet.positionScreenOverlays();
        animationFrame = requestAnimationFrame(render);
    }

    const handleKeydown = (event: KeyboardEvent): void => {
        if (destroyed || uiState.getState().activeDialog !== 'none') return;
        shelf.markKeyboardInput();
        if (event.key === 'Escape' && uiState.getState().fullView) {
            event.preventDefault();
            shelf.setFullView(false);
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
    document.addEventListener('visibilitychange', resetVisibilityClock);
    window.addEventListener('keydown', handleKeydown, true);
    const onResize = (): void => refreshLayout();
    window.addEventListener('resize', onResize);

    initialized = true;
    renderStatus();
    animationFrame = requestAnimationFrame(render);

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        if (animationFrame !== null) {
            cancelAnimationFrame(animationFrame);
            animationFrame = null;
        }
        unsubscribeSoundPref();
        document.removeEventListener('visibilitychange', resetVisibilityClock);
        window.removeEventListener('keydown', handleKeydown, true);
        window.removeEventListener('resize', onResize);
        logDrawer.destroy();
        shelf.destroy();
        tvCabinet.destroy();
        hud.remove();
        refreshLayout();
    };

    return {
        hud,
        setHudVisible: shelf.setHudVisible,
        setRailOpen: logDrawer.setOpen,
        setShelfReceded: shelf.setShelfReceded,
        destroy,
    };
}
