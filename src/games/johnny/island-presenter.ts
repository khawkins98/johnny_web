import { drawBackground } from '../../dgds/hosts/background-renderer.ts';
import type { BrowserPresentationPolicy } from '../../dgds/hosts/browser-presentation-policy.ts';
import type { ResourceProvider } from '../../dgds/resource-provider.ts';
import type { LoadedBmpResource } from '../../dgds/resources/bmp.ts';
import type { LoadedScrResource } from '../../dgds/resources/scr.ts';
import type { DgdsGameConfig, DgdsRuntimeState, DgdsTitleState } from '../../dgds/scripting/runtime.ts';
import type { GamePackageDefinition } from '../../bottle/game-package.ts';

export interface SelectionWithTitleState {
    readonly titleState?: DgdsTitleState | Record<string, unknown> | null;
}

export interface JohnnyIslandPresentationState {
    game: GamePackageDefinition | DgdsGameConfig;
    backgroundId: number;
    bkgScreen: LoadedScrResource | LoadedBmpResource | null;
    bkgOcean: LoadedScrResource[];
    bkgRes: LoadedBmpResource | null;
    bkgRaft: LoadedBmpResource | null;
    dayOceanIndex: number;
    cloudIdx: number;
    cloudX: number;
    cloudY: number;
    cloudElapsed: number;
    waveElapsed: number;
    waveFrame: number;
    titleState: (DgdsTitleState & { oceanIndex?: number }) | Record<string, unknown> | null;
}

export const createJohnnyIslandPresentationState = ({
    game,
    resourceProvider,
}: {
    game: GamePackageDefinition | DgdsGameConfig;
    resourceProvider: ResourceProvider;
}): JohnnyIslandPresentationState => {
    const bg = (game as DgdsGameConfig).background;
    const oceans = (bg as { oceans?: readonly string[] } | undefined)?.oceans ?? [];
    return {
        game,
        backgroundId: 1,
        bkgScreen: null,
        bkgOcean: oceans
            .map((name) => resourceProvider.resolve(name))
            .filter((r): r is LoadedScrResource => Boolean(r)),
        bkgRes: (resourceProvider.resolve('BACKGRND.BMP') as LoadedBmpResource | undefined) ?? null,
        bkgRaft: (resourceProvider.resolve('MRAFT.BMP') as LoadedBmpResource | undefined) ?? null,
        dayOceanIndex: 0,
        cloudIdx: bg?.cloud?.frames[0] ?? 0,
        cloudX: 0,
        cloudY: 0,
        cloudElapsed: 0,
        waveElapsed: 0,
        waveFrame: 0,
        titleState: null,
    };
};

/** Keep Johnny's host-owned island alive while ADS runtimes come and go. */
export const createJohnnySelectionPresenter = ({
    game,
    resourceProvider,
    presentationPolicy,
}: {
    game: GamePackageDefinition | DgdsGameConfig;
    resourceProvider: ResourceProvider;
    presentationPolicy: BrowserPresentationPolicy;
}): ((
    selection: SelectionWithTitleState,
    mainContext: CanvasRenderingContext2D,
) => JohnnyIslandPresentationState | null) => {
    const state = createJohnnyIslandPresentationState({ game, resourceProvider });
    return (selection, mainContext) => {
        const titleState = selection.titleState as (DgdsTitleState & { oceanIndex?: number }) | null | undefined;
        if (!titleState?.island) return null;
        state.titleState = titleState;
        state.dayOceanIndex = titleState.oceanIndex ?? 0;
        drawBackground(state as unknown as DgdsRuntimeState, mainContext, presentationPolicy);
        return state;
    };
};

/**
 * Paint the host backdrop for an offscreen gag preview, matching
 * createJohnnySelectionPresenter: island scenes get the island and its ocean;
 * scenes the story marks as not on the island (Suzy, the office, the ending,
 * and their "meanwhile" clock) start on black, as in the original. Returns
 * the island state when it painted the island, else null.
 */
export const createPreviewHostPainter =
    ({
        island,
        presentationPolicy,
    }: {
        island: JohnnyIslandPresentationState | { titleState?: { island?: boolean } | null };
        presentationPolicy: BrowserPresentationPolicy;
    }) =>
    (
        context: CanvasRenderingContext2D,
    ): JohnnyIslandPresentationState | { titleState?: { island?: boolean } | null } | null => {
        if (island.titleState?.island === false) {
            context.fillStyle = '#000';
            context.fillRect(0, 0, 640, 480);
            return null;
        }
        drawBackground(island as unknown as DgdsRuntimeState, context, presentationPolicy);
        return island;
    };
