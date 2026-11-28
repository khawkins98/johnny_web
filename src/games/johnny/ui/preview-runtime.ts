import {
    DgdsRuntime,
    type DgdsGameConfig,
    type DgdsRuntimeState,
    type DgdsTitleState,
} from '../../../dgds/scripting/runtime.ts';
import { createSoftwareSurface } from '../../../dgds/scripting/surface.ts';
import { createTimingCompatibility } from '../../../dgds/scripting/timing-compatibility.ts';
import {
    createBrowserFramePresenter,
    type BackgroundDecorator,
    type BrowserFramePresenter,
} from '../../../dgds/hosts/browser-frame-presenter.ts';
import { createBrowserPresentationPolicy } from '../../../dgds/hosts/browser-presentation-policy.ts';
import {
    createPreviewRouteStepper,
    type ChildScenePreviewRoute,
    type PreviewRouteStepperController,
} from '../../../dgds/hosts/preview-route-stepper.ts';
import type { LoadedResource } from '../../../dgds/resource.ts';
import type { ResourceProvider } from '../../../dgds/resource-provider.ts';
import { withHostBackground } from '../../../bottle/host-background.ts';
import { createJohnnyIslandPresentationState, createPreviewHostPainter } from '../island-presenter.ts';
import { johnnyCastaway } from '../manifest.ts';
import { getSharedPreferencesStore, type PreferencesStore } from '../state/preferences-store.ts';

export interface PreviewCanvasOptions {
    width?: number;
    height?: number;
    willReadFrequently?: boolean;
    host?: HTMLElement | null;
    ariaHidden?: boolean;
}

export interface PreviewCanvasPair {
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D | null;
}

export const createPreviewCanvas = ({
    width = 640,
    height = 480,
    willReadFrequently = false,
    host = null,
    ariaHidden = false,
}: PreviewCanvasOptions = {}): PreviewCanvasPair => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    if (ariaHidden) canvas.setAttribute('aria-hidden', 'true');
    host?.appendChild(canvas);
    const context = willReadFrequently
        ? canvas.getContext('2d', { willReadFrequently: true })
        : canvas.getContext('2d');
    return { canvas, context };
};

export interface CreateJohnnyPreviewRuntimeOptions {
    resolveEntry: (name: string) => unknown;
    script: string;
    adsSceneTag: number;
    titleState?: DgdsTitleState | Record<string, unknown> | null;
    backgroundContext: CanvasRenderingContext2D;
    foregroundContext: CanvasRenderingContext2D;
    previewRoute?: ChildScenePreviewRoute | null;
    preferences?: PreferencesStore;
}

export interface JohnnyPreviewRuntimeHandle {
    runtime: DgdsRuntime;
    presenter: BrowserFramePresenter;
    routeStepper: PreviewRouteStepperController | null;
}

/** Build an isolated offscreen Johnny DGDS runtime and browser presenter pair for previews and card faces. */
export const createJohnnyPreviewRuntime = ({
    resolveEntry,
    script,
    adsSceneTag,
    titleState = null,
    backgroundContext,
    foregroundContext,
    previewRoute = null,
    preferences = getSharedPreferencesStore(),
}: CreateJohnnyPreviewRuntimeOptions): JohnnyPreviewRuntimeHandle => {
    const data = resolveEntry(script);
    if (!data) throw new Error(`Missing ADS resource ${script}`);

    const resourceProvider: ResourceProvider = {
        resolve: (name) => resolveEntry(name) as LoadedResource | undefined,
    };
    const policy = createBrowserPresentationPolicy({ storage: preferences.asStorageAdapter() });
    const island = createJohnnyIslandPresentationState({
        game: johnnyCastaway,
        resourceProvider,
    }) as { titleState: DgdsTitleState | Record<string, unknown> | null };
    island.titleState = titleState;

    const paintHost = createPreviewHostPainter({
        island,
        presentationPolicy: policy,
    }) as (context: CanvasRenderingContext2D) => unknown;
    paintHost(backgroundContext);

    const presenter = createBrowserFramePresenter({
        context: foregroundContext,
        mainContext: backgroundContext,
        presentationPolicy: policy,
        backgroundDecorator: withHostBackground<CanvasRenderingContext2D, unknown>({
            presentHost: paintHost,
            backgroundDecorator: null,
        }) as unknown as BackgroundDecorator,
    });

    const routeStepper = previewRoute ? createPreviewRouteStepper(previewRoute) : null;
    const runtime = new DgdsRuntime({
        type: 'ADS',
        data: data as never,
        adsSceneTag,
        singleAdsScene: true,
        previewRouteStepper: routeStepper?.step ?? null,
        resourceProvider,
        game: johnnyCastaway as unknown as DgdsGameConfig,
        titleState: (titleState ?? null) as DgdsRuntimeState['titleState'],
        hostManagedTransitions: true,
        random: Math.random,
        surfaceFactory: createSoftwareSurface,
        timingCompatibility: createTimingCompatibility(),
    });

    return { runtime, presenter, routeStepper };
};
