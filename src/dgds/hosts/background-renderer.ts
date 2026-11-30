/**
 * background-renderer.ts — Background drawing, canvas helpers, and resource loaders.
 */
import { buildSpriteCanvas } from './canvas-graphics.ts';
import type { SpriteImageLike } from './canvas-graphics.ts';
import { WM_TIMER_MS } from '../scripting/timing.ts';
import type { BrowserPresentationPolicy } from './browser-presentation-policy.ts';
import type { LoadedBmpResource } from '../resources/bmp.ts';
import type { LoadedScrResource } from '../resources/scr.ts';
import type { BackgroundRenderState, DgdsGameConfig, DgdsTitleState } from '../scripting/runtime.ts';

export type { BackgroundRenderState } from '../scripting/runtime.ts';

const WAVE_REGION_COUNTERS = Object.freeze([0, 1, 2, 0] as const);

const advanceWaveCounters = ([a, b, c]: [number, number, number]): [number, number, number] => {
    if (a === c) a++;
    else if (b === a) c++;
    else b++;
    return [a > 2 ? 0 : a, b > 2 ? 0 : b, c > 2 ? 0 : c];
};

const BAKED_WAVE_COUNTERS = Object.freeze(advanceWaveCounters([2, 2, 2]));
const WAVE_COUNTDOWN_TICKS = 4;
const GAME_TICK_MS = 16;
const waveClockAt = (elapsedMs: number): number =>
    Math.floor((Math.floor(elapsedMs / WM_TIMER_MS) * WM_TIMER_MS) / GAME_TICK_MS);

export interface BackgroundRendererState {
    readonly game?: DgdsGameConfig | null;
    readonly backgroundId?: number;
    readonly titleState?: DgdsTitleState | null;
    readonly bkgScreen?: LoadedScrResource | LoadedBmpResource | null;
    readonly bkgOcean?: readonly LoadedScrResource[];
    readonly bkgRes?: LoadedBmpResource | null;
    readonly bkgRaft?: LoadedBmpResource | null;
    readonly dayOceanIndex?: number;
    readonly cloudIdx?: number | null;
}

export interface BackgroundPresentationReport {
    layoutId: number | null;
    cloudsOn: boolean;
    cloudCount: number;
    cloudDrift: number;
    cloudX: number | null;
}

const EMPTY_TITLE_STATE: DgdsTitleState = Object.freeze({});

/** Generic mapping used when a game profile has no `resolveState` hook. */
const defaultRenderState = (titleState: DgdsTitleState): BackgroundRenderState => ({
    night: titleState.night,
    forceNight: titleState.forceNight,
    band: titleState.band,
    oceanIndex: titleState.oceanIndex,
    x: titleState.x,
    y: titleState.y,
    presentationKey: titleState.presentationKey,
});

/** Resolve a title state into background renderer input via the game profile. */
export const resolveBackgroundRenderState = (
    game: DgdsGameConfig | null | undefined,
    titleState: DgdsTitleState | null | undefined,
): BackgroundRenderState => {
    const source = titleState ?? EMPTY_TITLE_STATE;
    return game?.background?.resolveState?.(source) ?? defaultRenderState(source);
};

export const drawBackground = (
    state: BackgroundRendererState,
    context: CanvasRenderingContext2D,
    policy: BrowserPresentationPolicy,
): BackgroundPresentationReport => {
    if (!policy) throw new TypeError('Background renderer requires a presentation policy');
    const profile = state.game?.background;
    const view = resolveBackgroundRenderState(state.game, state.titleState);
    const now = policy.now();
    const presentation: BackgroundPresentationReport = {
        layoutId: null,
        cloudsOn: false,
        cloudCount: 0,
        cloudDrift: 0,
        cloudX: null,
    };

    let backgroundScreen = state.bkgScreen;
    const bkgOcean = state.bkgOcean ?? [];
    if (
        !view.band &&
        !view.forceNight &&
        profile?.settings?.time &&
        policy.setting(profile.settings.time, 'original') === 'local' &&
        bkgOcean.length > 0
    ) {
        const hour = policy.currentHour();
        backgroundScreen =
            hour < 6 || hour >= 18
                ? (bkgOcean[bkgOcean.length - 1] ?? null)
                : (bkgOcean[state.dayOceanIndex ?? 0] ?? null);
    } else if (view.night != null && bkgOcean.length > 0) {
        backgroundScreen = view.night
            ? (bkgOcean[bkgOcean.length - 1] ?? null)
            : (bkgOcean[view.oceanIndex ?? state.dayOceanIndex ?? 0] ?? null);
    }
    if (backgroundScreen) {
        context.clearRect(0, 0, 640, 480);
        const firstImg = backgroundScreen.images[0] as SpriteImageLike | undefined;
        const bgCanvas = firstImg ? buildSpriteCanvas(firstImg) : null;
        if (bgCanvas) context.drawImage(bgCanvas, 0, 0);
    }

    const layoutId = view.layoutId ?? state.backgroundId;
    presentation.layoutId = layoutId ?? null;
    const layout = layoutId !== undefined ? profile?.layouts?.[layoutId] : undefined;
    if (layout && view.showLayout !== false) {
        const animation = policy.backgroundState(view.presentationKey || state);
        const posX = layout.x + (view.x || 0);
        const posY = view.y || 0;
        const cloudsSettingKey = profile?.settings?.driftingSprites;
        const cloudsOn = cloudsSettingKey ? policy.setting(cloudsSettingKey, 'off') === 'on' : false;
        presentation.cloudsOn = cloudsOn;
        const wavesSettingKey = profile?.settings?.animatedLayers;
        const wavesOn =
            (wavesSettingKey ? policy.setting(wavesSettingKey, 'on') === 'on' : true) && view.animatedLayers !== false;

        if (cloudsOn) {
            if (!animation.cloudElapsed) {
                animation.cloudElapsed = Math.floor(policy.random() * 640) + now;
            }
            if (now > animation.cloudElapsed) {
                animation.cloudElapsed = 0;
                animation.cloudX--;
                if (animation.cloudX < -200) {
                    animation.cloudX = 640;
                }
            }
        }

        const stateRecord = state as unknown as Record<string, { images?: SpriteImageLike[] } | undefined>;
        const blit = (source: string, frame: number, dx: number, dy: number, flipX = false) => {
            const image = stateRecord[source]?.images?.[frame];
            const canvas = image && buildSpriteCanvas(image);
            if (canvas && image) {
                if (flipX && typeof context.save === 'function') {
                    context.save();
                    context.translate(dx + image.width, dy);
                    context.scale(-1, 1);
                    context.drawImage(canvas, 0, 0);
                    context.restore();
                } else {
                    context.drawImage(canvas, 0, 0, image.width, image.height, dx, dy, image.width, image.height);
                }
            }
        };

        const driftingSprite = profile?.driftingSprite;
        if (view.driftingSprites && driftingSprite) {
            const drift = cloudsOn ? animation.cloudX - animation.cloudOriginX : 0;
            presentation.cloudCount = view.driftingSprites.length;
            presentation.cloudDrift = drift;
            presentation.cloudX = animation.cloudX;
            for (const cloud of view.driftingSprites) {
                const mirrorShift = cloud.flipX ? 1 : 0;
                blit(driftingSprite.source, cloud.frame, cloud.x + mirrorShift + drift, cloud.y, cloud.flipX);
            }
        } else if (driftingSprite) {
            presentation.cloudCount = state.cloudIdx == null ? 0 : 1;
            presentation.cloudX = animation.cloudX;
            if (state.cloudIdx != null) {
                blit(driftingSprite.source, state.cloudIdx, animation.cloudX, animation.cloudY);
            }
        }

        const variantName = view.variant ?? '';
        const variant = view.variant !== undefined ? profile?.tides?.[view.variant] : undefined;
        const propFrame = view.propFrame ?? 0;
        const propPosition = view.variant !== undefined ? profile?.prop?.positions[view.variant] : undefined;
        if (profile?.prop && propPosition && propFrame > 0) {
            blit(profile.prop.source, propFrame - 1, posX + propPosition.x, posY + propPosition.y);
        }
        for (const layer of profile?.layers ?? []) {
            blit(layer.source, layer.frame, posX + layer.x, posY + layer.y);
        }
        for (const layer of variant?.staticLayers || []) {
            blit(layer.source, layer.frame, posX + layer.x, posY + layer.y);
        }

        const waves = variant?.waves || profile?.animatedLayers || [];
        if (animation.waveTide !== variantName || animation.waveRegions?.length !== waves.length) {
            animation.waveTide = variantName;
            animation.waveCounters = [...BAKED_WAVE_COUNTERS];
            animation.waveStart = now;
            animation.waveStepClock = 0;
        }
        const waveClock = waveClockAt(now - (animation.waveStart ?? 0));
        if (!wavesOn) {
            animation.waveCounters = [...BAKED_WAVE_COUNTERS];
        } else if (waveClock - (animation.waveStepClock ?? 0) >= WAVE_COUNTDOWN_TICKS) {
            const cur = animation.waveCounters ?? [...BAKED_WAVE_COUNTERS];
            animation.waveCounters = advanceWaveCounters([cur[0] ?? 0, cur[1] ?? 0, cur[2] ?? 0]);
            animation.waveStepClock = waveClock;
        }
        const counters = animation.waveCounters ?? [...BAKED_WAVE_COUNTERS];
        animation.waveRegions = waves.map((_, index) => counters[WAVE_REGION_COUNTERS[index] ?? 0] ?? 0);
        waves.forEach((layer, index) => {
            const regionCounter = animation.waveRegions?.[index] ?? 0;
            const frame = layer.frames[regionCounter % layer.frames.length] ?? 0;
            blit(layer.source, frame, posX + layer.x, posY + layer.y);
        });
    }
    return presentation;
};
