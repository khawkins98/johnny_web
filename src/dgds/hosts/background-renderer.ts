/**
 * background-renderer.ts — Background drawing, canvas helpers, and resource loaders.
 */
import { buildSpriteCanvas } from './canvas-graphics.ts';
import type { SpriteImageLike } from './canvas-graphics.ts';
import { WM_TIMER_MS } from '../scripting/timing.ts';
import type { BrowserPresentationPolicy } from './browser-presentation-policy.ts';
import type { LoadedBmpResource } from '../resources/bmp.ts';
import type { LoadedScrResource } from '../resources/scr.ts';
import type {
    BackgroundRenderState,
    DgdsAnimatedLayerCadence,
    DgdsGameConfig,
    DgdsTitleState,
} from '../scripting/runtime.ts';

export type { BackgroundRenderState } from '../scripting/runtime.ts';

const GAME_TICK_MS = 16;
const animationClockAt = (elapsedMs: number): number =>
    Math.floor((Math.floor(elapsedMs / WM_TIMER_MS) * WM_TIMER_MS) / GAME_TICK_MS);

/** Default cadence: every animated layer advances one frame per step. */
const DEFAULT_ANIMATED_LAYER_CADENCE = Object.freeze<DgdsAnimatedLayerCadence>({
    stepTicks: 4,
    reset: (layers) => layers.map(() => 0),
    step: (counters, layers) =>
        layers.map((layer, index) => ((counters[index] ?? 0) + 1) % Math.max(1, layer.frames.length)),
    layerCounter: (counters, index) => counters[index] ?? 0,
});

export interface BackgroundRendererState {
    readonly game?: DgdsGameConfig | null;
    readonly backgroundId?: number;
    readonly titleState?: DgdsTitleState | null;
    readonly bkgScreen?: LoadedScrResource | LoadedBmpResource | null;
    readonly bkgOcean?: readonly LoadedScrResource[];
    readonly bkgRes?: LoadedBmpResource | null;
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

/**
 * Draw the background for `state`. Callers that already resolved this state's
 * title state for the same frame pass it as `view` so `resolveState` runs once.
 */
export const drawBackground = (
    state: BackgroundRendererState,
    context: CanvasRenderingContext2D,
    policy: BrowserPresentationPolicy,
    view: BackgroundRenderState = resolveBackgroundRenderState(state.game, state.titleState),
): BackgroundPresentationReport => {
    if (!policy) throw new TypeError('Background renderer requires a presentation policy');
    const profile = state.game?.background;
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
        const animatedSettingKey = profile?.settings?.animatedLayers;
        const animatedLayersOn =
            (animatedSettingKey ? policy.setting(animatedSettingKey, 'on') === 'on' : true) &&
            view.animatedLayers !== false;

        if (cloudsOn) {
            if (!animation.cloudElapsed) {
                animation.cloudElapsed = Math.floor(policy.random() * 640) + now;
            }
            if (now > animation.cloudElapsed) {
                animation.cloudElapsed = 0;
                animation.cloudX--;
                // A laid-out sky wraps each cloud on its own below; only a lone cloud wraps here.
                if (!view.driftingSprites && animation.cloudX < -200) {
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
            // Mirrored clouds have the wind blowing right (see the game's cloud layout).
            const leftward = cloudsOn ? animation.cloudX - animation.cloudOriginX : 0;
            const drift = view.driftingSprites[0]?.flipX ? 0 - leftward : leftward;
            presentation.cloudCount = view.driftingSprites.length;
            presentation.cloudDrift = drift;
            presentation.cloudX = animation.cloudX;
            for (const cloud of view.driftingSprites) {
                const mirrorShift = cloud.flipX ? 1 : 0;
                const width = stateRecord[driftingSprite.source]?.images?.[cloud.frame]?.width ?? 0;
                // Leave by one edge of the screen, come back in from the other.
                const span = 640 + width;
                const x = ((((cloud.x + drift + width) % span) + span) % span) - width;
                blit(driftingSprite.source, cloud.frame, x + mirrorShift, cloud.y, cloud.flipX);
            }
        } else if (driftingSprite) {
            presentation.cloudCount = state.cloudIdx == null ? 0 : 1;
            presentation.cloudX = animation.cloudX;
            if (state.cloudIdx != null) {
                blit(driftingSprite.source, state.cloudIdx, animation.cloudX, animation.cloudY);
            }
        }

        const variantKey = view.variant ?? '';
        const variant = view.variant !== undefined ? profile?.variants?.[view.variant] : undefined;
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

        // Per-presentation animation state lives on the policy's background
        // record (its wave* field names predate the generic cadence hook).
        const animatedLayers = variant?.animatedLayers || profile?.animatedLayers || [];
        const cadence = profile?.animatedLayerCadence ?? DEFAULT_ANIMATED_LAYER_CADENCE;
        if (animation.waveTide !== variantKey || animation.waveRegions?.length !== animatedLayers.length) {
            animation.waveTide = variantKey;
            animation.waveCounters = [...cadence.reset(animatedLayers)];
            animation.waveStart = now;
            animation.waveStepClock = 0;
        }
        const animationClock = animationClockAt(now - (animation.waveStart ?? 0));
        if (!animatedLayersOn) {
            animation.waveCounters = [...cadence.reset(animatedLayers)];
        } else if (animationClock - (animation.waveStepClock ?? 0) >= cadence.stepTicks) {
            const current = animation.waveCounters ?? cadence.reset(animatedLayers);
            animation.waveCounters = [...cadence.step(current, animatedLayers)];
            animation.waveStepClock = animationClock;
        }
        const counters = animation.waveCounters ?? cadence.reset(animatedLayers);
        animation.waveRegions = animatedLayers.map((_, index) => cadence.layerCounter(counters, index));
        animatedLayers.forEach((layer, index) => {
            const layerCounter = animation.waveRegions?.[index] ?? 0;
            const frame = layer.frames[layerCounter % layer.frames.length] ?? 0;
            blit(layer.source, frame, posX + layer.x, posY + layer.y);
        });
    }
    return presentation;
};
