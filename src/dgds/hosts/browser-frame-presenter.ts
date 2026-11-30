import { composeTtmFrame } from '../scripting/composition.ts';
import { getCompositionRevision } from './composition-signature.ts';
import { drawBackground, resolveBackgroundRenderState } from './background-renderer.ts';
import type { BackgroundPresentationReport, BackgroundRenderState } from './background-renderer.ts';
import type { BrowserPresentationPolicy } from './browser-presentation-policy.ts';
import type { LoadedBmpResource } from '../resources/bmp.ts';
import type { LoadedScrResource } from '../resources/scr.ts';
import type {
    DgdsGameConfig,
    DgdsPresentationDirective,
    DgdsRuntimeState,
    DgdsTitleState,
    TtmRuntimeState,
} from '../scripting/runtime.ts';
import type { DgdsSurface } from '../scripting/surface.ts';

export interface BackgroundDecoratorState {
    readonly game?: DgdsGameConfig | null;
    readonly backgroundId?: number;
    readonly titleState?: DgdsTitleState | Record<string, unknown> | null;
    readonly bkgScreen?: LoadedScrResource | LoadedBmpResource | null;
    readonly bkgOcean?: readonly LoadedScrResource[];
}

export type BackgroundDecorator = (source: BackgroundDecoratorState, context: CanvasRenderingContext2D) => void;

interface BrowserFramePresenterOptions {
    context: CanvasRenderingContext2D;
    mainContext: CanvasRenderingContext2D;
    presentationPolicy: BrowserPresentationPolicy;
    backgroundDecorator?: BackgroundDecorator | null;
    preserveInitialForeground?: boolean;
}

export interface BrowserFramePresenter {
    clear: () => void;
    present: (state: DgdsRuntimeState, directive: DgdsPresentationDirective) => void;
    presentBackground: (state: DgdsRuntimeState) => BackgroundPresentationReport;
}

type FrameViewResolver = (source: BackgroundDecoratorState) => BackgroundRenderState;

/**
 * Per-frame memo of resolved background views keyed by the source's background
 * profile and title state. A child TTM that shares its parent's game and title
 * state reuses the parent's resolution; distinct inputs resolve separately.
 */
const createFrameViewResolver = (): FrameViewResolver => {
    const views: Array<{ profile: object | undefined; titleState: object | null; view: BackgroundRenderState }> = [];
    return (source) => {
        const profile = source.game?.background;
        const titleState = (source.titleState ?? null) as object | null;
        const cached = views.find((entry) => entry.profile === profile && entry.titleState === titleState);
        if (cached) return cached.view;
        const view = resolveBackgroundRenderState(source.game, source.titleState as DgdsTitleState | null | undefined);
        views.push({ profile, titleState, view });
        return view;
    };
};

/** Browser adapter for final composition, backgrounds, fades, and Canvas. */
export const createBrowserFramePresenter = ({
    context,
    mainContext,
    presentationPolicy,
    backgroundDecorator = null,
    preserveInitialForeground = false,
}: BrowserFramePresenterOptions): BrowserFramePresenter => {
    if (!context || !mainContext || !presentationPolicy) {
        throw new TypeError('Browser frame presenter requires contexts and a presentation policy');
    }

    let lastCompositionRevision: string | null = null;
    const clear = () => {
        context.clearRect(0, 0, 640, 480);
        lastCompositionRevision = null;
    };
    const backgroundState = (state: DgdsRuntimeState): DgdsRuntimeState | TtmRuntimeState =>
        state.scenes.find((scene) => scene?.state?.bkgScreen)?.state ?? state;
    const presentBackground = (state: DgdsRuntimeState, viewOf: FrameViewResolver = createFrameViewResolver()) => {
        mainContext.clearRect(0, 0, 640, 480);
        const source = backgroundState(state);
        const presentation = drawBackground(source, mainContext, presentationPolicy, viewOf(source));
        backgroundDecorator?.(source, mainContext);
        return presentation;
    };
    let foregroundImage: ImageData | null = null;
    let hasPresentedForeground = false;
    const presentForeground = (surface: DgdsSurface) => {
        if (!surface?.pixels || typeof context.putImageData !== 'function') return;
        const w = surface.width ?? 640;
        const h = surface.height ?? 480;
        if (!foregroundImage || foregroundImage.width !== w || foregroundImage.height !== h) {
            foregroundImage = context.createImageData(w, h);
        }
        foregroundImage.data.set(surface.pixels);
        context.putImageData(foregroundImage, 0, 0);
    };

    const present = (state: DgdsRuntimeState, directive: DgdsPresentationDirective) => {
        const cleared = Boolean(directive.clearForeground && !directive.compose);
        if (cleared) clear();
        // One resolution per (profile, title state) for this frame, shared by the
        // drawn background and the trace; resolved only when something needs it.
        const viewOf = createFrameViewResolver();
        if (directive.backgroundOnly) {
            const background = drawBackground(state, mainContext, presentationPolicy, viewOf(state));
            backgroundDecorator?.(state, mainContext);
            state.trace?.record('browser-background', { tick: state.tick ?? null, ...background });
        }
        if (!directive.compose) {
            state.trace?.record('browser-presentation', {
                tick: state.tick ?? null,
                compose: false,
                clearedForeground: cleared,
                backgroundOnly: Boolean(directive.backgroundOnly),
                uploadedForeground: false,
            });
            return;
        }

        const compositionRevision = getCompositionRevision(state);
        const fading = state.fadingOut || state.fadingIn;
        const changed = compositionRevision !== lastCompositionRevision;
        let retainedExternalForeground = false;
        if (changed || fading) {
            composeTtmFrame(state);
            retainedExternalForeground =
                preserveInitialForeground && !hasPresentedForeground && state.surface.bounds == null && !fading;
            if (!retainedExternalForeground) {
                context.clearRect(0, 0, 640, 480);
                presentForeground(state.surface);
                hasPresentedForeground = true;
            }
            lastCompositionRevision = compositionRevision;
        }
        const background = presentBackground(state, viewOf);

        state.trace?.record('browser-presentation', {
            tick: state.tick ?? null,
            compose: true,
            clearedForeground: cleared,
            backgroundOnly: false,
            uploadedForeground: (changed || fading) && !retainedExternalForeground,
            reusedForeground: (!changed && !fading) || retainedExternalForeground,
            retainedExternalForeground,
            compositionRevision,
            pixels: state.trace.pixelHashes ? (state.surface.fingerprint?.() ?? null) : undefined,
            fading,
            cloudCount: viewOf(state).driftingSprites?.length ?? (state.cloudIdx == null ? 0 : 1),
            background,
        });

        if (fading) {
            context.fillStyle = `rgba(0, 0, 0, ${state.fadeOpacity})`;
            context.fillRect(0, 0, 640, 480);

            if (state.fadingIn) {
                state.fadeOpacity -= state.frameDelta / 400;
                if (state.fadeOpacity <= 0) {
                    state.fadingIn = false;
                    state.fadeOpacity = 0;
                }
            }
        }
    };

    return { clear, present, presentBackground };
};
