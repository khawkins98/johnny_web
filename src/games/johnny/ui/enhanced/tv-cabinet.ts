import { browserPlayback } from '../../../../dgds/hosts/browser-playback.ts';
import { __DEBUG__ } from '../../../../dgds/hosts/browser-process.ts';
import type { PreferencesStore } from '../../state/preferences-store.ts';
import type { JohnnyUIState } from '../../state/ui-events.ts';
import { ownerDoc, ownerWin } from '../dom-context.ts';
import { cabinetArtwork } from '../island-art.ts';

export const PLAYBACK_RATES: readonly number[] = [0.5, 1, 2, 4];
/** 'hidden' removes the Show TV tab, leaving the bare picture when the Island TV is hidden. */
export const TV_TAB_SETTING_KEY = 'jc-tv-tab';

interface TvCabinetOptions {
    hud: HTMLElement;
    preferences: PreferencesStore;
    uiState: JohnnyUIState;
    isCurrentMount?: () => boolean;
    onCycleSpeed?: () => void;
    onCyclePicturePreset?: () => string | undefined;
    getPicturePresetName?: () => string;
    subscribePicturePreset?: (listener: (name: string) => void) => () => void;
    onTvTabChange?: (visible: boolean) => void;
    onPlaybackChange?: () => void;
}

interface TvCabinetHandle {
    isTvTabVisible: () => boolean;
    dismissTvTab: () => void;
    screenMessage: (message: string) => void;
    positionScreenOverlays: () => void;
    togglePause: () => void;
    setCabinetInert: (inert: boolean) => void;
    render: (state: { playbackRate: number; paused: boolean }) => void;
    destroy: () => void;
}

export function createTvCabinet({
    hud,
    preferences,
    uiState,
    isCurrentMount = () => true,
    onCycleSpeed,
    onCyclePicturePreset,
    getPicturePresetName,
    subscribePicturePreset,
    onTvTabChange,
    onPlaybackChange,
}: TvCabinetOptions): TvCabinetHandle {
    const doc = ownerDoc(hud);
    const win = ownerWin(hud);
    const cabinetMatte = doc.createElement('div');
    cabinetMatte.id = 'jc-cabinet-matte';
    cabinetMatte.setAttribute('aria-hidden', 'true');
    cabinetMatte.innerHTML = '<div></div>';

    const cabinet = doc.createElement('div');
    cabinet.id = 'jc-cabinet';
    cabinet.setAttribute('role', 'group');
    cabinet.setAttribute('aria-label', 'TV controls');
    cabinet.innerHTML = `<div class="island-cabinet-art" aria-hidden="true">${cabinetArtwork}</div><span id="jc-tv-picture-paint" class="jc-tv-knob-paint jc-tv-knob-picture" aria-hidden="true"></span><span id="jc-tv-speed-paint" class="jc-tv-knob-paint jc-tv-knob-speed" aria-hidden="true"></span><button id="jc-tv-picture" class="jc-tv-dial" type="button" aria-label="Next picture preset" title="Next picture preset"><span class="jc-tv-caption">Picture preset</span></button><button id="jc-tv-speed" class="jc-tv-dial" type="button" aria-label="Change playback speed" title="Change playback speed"><span class="jc-tv-caption">Speed</span></button><button id="jc-tv-pause" type="button" aria-label="Pause screensaver" title="Pause screensaver" aria-pressed="false"><span class="jc-tv-caption">Pause</span></button>`;

    const $ = <T extends HTMLElement = HTMLElement>(id: string): T => cabinet.querySelector<T>(`[id="${id}"]`)!;
    const tvPictureBtn = $<HTMLButtonElement>('jc-tv-picture');
    const tvPicturePaint = $<HTMLElement>('jc-tv-picture-paint');
    const tvSpeedBtn = $<HTMLButtonElement>('jc-tv-speed');
    const tvSpeedPaint = $<HTMLElement>('jc-tv-speed-paint');
    const tvPauseBtn = $<HTMLButtonElement>('jc-tv-pause');

    hud.append(cabinetMatte, cabinet);

    const pauseOverlay = doc.createElement('div');
    pauseOverlay.id = 'jc-pause-overlay';
    pauseOverlay.hidden = true;
    pauseOverlay.innerHTML =
        '<button type="button" aria-label="Resume screensaver"><strong>Paused</strong><small>Click or Space to resume</small></button>';
    doc.body?.append(pauseOverlay);

    const osd = doc.createElement('div');
    osd.id = 'jc-tv-osd';
    osd.setAttribute('role', 'status');
    doc.body?.append(osd);

    let destroyed = false;
    let osdTimer: number | undefined;
    let pictureTurns = 0;
    let speedTurns = 0;
    let lastSpeedIndex: number | null = null;
    let lastOverlayRect: { left: number; top: number; width: number; height: number } | null = null;
    let tvTab = preferences.get(TV_TAB_SETTING_KEY) !== 'hidden';
    uiState.setTvTab(tvTab ? 'shown' : 'hidden');

    const applyTvTabDetail = (detail: string): void => {
        tvTab = detail !== 'hidden';
        onTvTabChange?.(tvTab);
    };
    const unsubscribeTvTabUi = uiState.on('tvTab', applyTvTabDetail);
    const unsubscribeTvTabPref = preferences.subscribe(TV_TAB_SETTING_KEY, (value) => {
        uiState.setTvTab(value);
        applyTvTabDetail(value);
    });

    const positionScreenOverlays = (): void => {
        if (destroyed || (pauseOverlay.hidden && !osd.classList.contains('is-visible'))) return;
        const picture = doc.getElementById('mainCanvas') || doc.getElementById('root');
        if (!picture) return;
        const rect = picture.getBoundingClientRect();
        if (
            lastOverlayRect &&
            lastOverlayRect.left === rect.left &&
            lastOverlayRect.top === rect.top &&
            lastOverlayRect.width === rect.width &&
            lastOverlayRect.height === rect.height
        ) {
            return;
        }
        lastOverlayRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        for (const element of [pauseOverlay, osd]) {
            Object.assign(element.style, {
                left: rect.left + 'px',
                top: rect.top + 'px',
                width: rect.width + 'px',
                height: rect.height + 'px',
            });
        }
    };

    const screenMessage = (message: string): void => {
        if (destroyed) return;
        osd.textContent = message;
        osd.classList.add('is-visible');
        positionScreenOverlays();
        win.clearTimeout(osdTimer);
        osdTimer = win.setTimeout(() => {
            if (!destroyed) osd.classList.remove('is-visible');
        }, 2200);
    };

    const dismissTvTab = (): void => {
        if (destroyed || !isCurrentMount()) return;
        preferences.set(TV_TAB_SETTING_KEY, 'hidden');
        uiState.setTvTab('hidden');
        applyTvTabDetail('hidden');
        (doc.activeElement as HTMLElement | null)?.blur?.();
        screenMessage('Tab removed · H shows the TV · Options brings the tab back');
    };

    const render = ({ playbackRate, paused }: { playbackRate: number; paused: boolean }): void => {
        if (destroyed) return;
        tvSpeedBtn.setAttribute('aria-label', `Playback speed ${playbackRate} times; next speed`);
        tvSpeedBtn.title = `Speed · ${playbackRate}×`;
        const speedIndex = PLAYBACK_RATES.indexOf(playbackRate);
        if (speedIndex >= 0 && speedIndex !== lastSpeedIndex) {
            if (lastSpeedIndex === null) speedTurns = speedIndex - 1;
            else {
                let step = speedIndex - lastSpeedIndex;
                if (step === -3) step = 1;
                if (step === 3) step = -1;
                speedTurns += step;
            }
            tvSpeedPaint.style.setProperty('--dial-angle', `${speedTurns * 90}deg`);
            lastSpeedIndex = speedIndex;
        }
        tvPauseBtn.setAttribute('aria-pressed', String(Boolean(paused)));
        tvPauseBtn.setAttribute('aria-label', paused ? 'Resume screensaver' : 'Pause screensaver');
        tvPauseBtn.title = paused ? 'Resume screensaver' : 'Pause screensaver';
        const pauseCaption = tvPauseBtn.querySelector('.jc-tv-caption');
        if (pauseCaption) pauseCaption.textContent = paused ? 'Resume' : 'Pause';
        tvPauseBtn.classList.toggle('is-paused', Boolean(paused));
        pauseOverlay.hidden = !paused;
        positionScreenOverlays();
    };

    const togglePause = (): void => {
        if (destroyed || !isCurrentMount()) return;
        browserPlayback.setPaused(!browserPlayback.paused);
        if (onPlaybackChange) {
            onPlaybackChange();
        } else {
            render({ playbackRate: __DEBUG__.getPresentation().playbackRate, paused: browserPlayback.paused });
        }
    };

    tvPauseBtn.onclick = togglePause;
    const pauseBtn = pauseOverlay.querySelector('button');
    if (pauseBtn) pauseBtn.onclick = togglePause;

    tvSpeedBtn.onclick = () => {
        if (destroyed || !isCurrentMount()) return;
        onCycleSpeed?.();
        screenMessage(`Speed · ${browserPlayback.rate}×`);
    };

    const syncPicturePresetLabel = (name: string): void => {
        if (destroyed || !name) return;
        tvPictureBtn.title = `Picture · ${name}`;
        tvPictureBtn.setAttribute('aria-label', `Picture preset ${name}; next preset`);
    };

    syncPicturePresetLabel(getPicturePresetName?.() ?? '');

    const unsubscribePicturePreset =
        subscribePicturePreset?.((name) => {
            if (!destroyed && isCurrentMount()) syncPicturePresetLabel(name);
        }) ?? (() => {});

    tvPictureBtn.onclick = () => {
        if (destroyed || !isCurrentMount()) return;
        const name = onCyclePicturePreset?.();
        if (name) {
            pictureTurns++;
            tvPicturePaint.style.setProperty('--dial-angle', `${pictureTurns * 45}deg`);
            syncPicturePresetLabel(name);
            screenMessage(name);
        }
    };

    const unsubscribePlayback = browserPlayback.subscribe(() => {
        if (destroyed || !isCurrentMount()) return;
        if (onPlaybackChange) {
            onPlaybackChange();
        } else {
            render({ playbackRate: __DEBUG__.getPresentation().playbackRate, paused: browserPlayback.paused });
        }
    });

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        lastOverlayRect = null;
        win.clearTimeout(osdTimer);
        unsubscribePlayback();
        unsubscribePicturePreset();
        unsubscribeTvTabUi();
        unsubscribeTvTabPref();
        tvPauseBtn.onclick = null;
        if (pauseBtn) pauseBtn.onclick = null;
        tvSpeedBtn.onclick = null;
        tvPictureBtn.onclick = null;
        if (isCurrentMount()) {
            browserPlayback.reset();
        }
        pauseOverlay.remove();
        osd.remove();
        cabinet.remove();
        cabinetMatte.remove();
    };

    return {
        isTvTabVisible: () => tvTab,
        dismissTvTab,
        screenMessage,
        positionScreenOverlays,
        togglePause,
        setCabinetInert: (inert: boolean) => {
            if (destroyed) return;
            cabinet.inert = inert;
        },
        render,
        destroy,
    };
}
