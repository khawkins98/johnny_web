import type { SpriteImageLike } from '../dgds/hosts/canvas-graphics.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import { loadResources } from '../dgds/resource.ts';
import { createEntryResourceProvider, type ResourceProvider } from '../dgds/resource-provider.ts';
import type { LoadedScrResource } from '../dgds/resources/scr.ts';
import { dismissDataError, showDataError } from './data-error-overlay.ts';
import {
    requireStringField,
    type BottleMountTargets,
    type BottleOverlayKind,
    type GamePackageDefinition,
} from './game-package.ts';
import { getDB, IdbResetBlockedError, loadFiles, resolvePackageDbName } from './idb.ts';

type ValidatedBrowserPackage = GamePackageDefinition & {
    readonly resources: GamePackageDefinition['resources'] & {
        readonly intro: string;
        readonly activity: string;
    };
    readonly audio: NonNullable<GamePackageDefinition['audio']>;
    readonly background: NonNullable<GamePackageDefinition['background']>;
};

interface LoadedBrowserPresentationResources {
    readonly sndBuf: ArrayBuffer;
    readonly resourceProvider: ResourceProvider;
    readonly introRes: LoadedScrResource;
    readonly title: SpriteImageLike;
    readonly titleBounds: ReturnType<typeof titleArtworkBounds>;
}

const isLoadedScrResource = (value: unknown): value is LoadedScrResource =>
    typeof value === 'object' &&
    value !== null &&
    'images' in value &&
    Array.isArray((value as { images?: unknown }).images);

export function requireBrowserPresentationPackage(
    game: GamePackageDefinition,
): asserts game is ValidatedBrowserPackage {
    requireStringField(game.resources?.intro, 'resources.intro', 'Bottle browser presentation');
    requireStringField(game.resources?.activity, 'resources.activity', 'Bottle browser presentation');
    requireStringField(game.audio?.archive, 'audio.archive', 'Bottle browser presentation');
    if (!Array.isArray(game.audio?.sampleOffsets)) {
        throw new TypeError('Bottle browser presentation requires audio.sampleOffsets');
    }
    if (!game.background || typeof game.background !== 'object') {
        throw new TypeError('Bottle browser presentation requires background metadata');
    }
}

/** Black padding is not title artwork; include a two-pixel safety margin. */
export function titleArtworkBounds(image: SpriteImageLike) {
    let left = image.width,
        top = image.height,
        right = -1,
        bottom = -1;
    for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
            const p = image.pixels[y * image.width + x];
            if (p?.a && (p.r || p.g || p.b)) {
                left = Math.min(left, x);
                top = Math.min(top, y);
                right = Math.max(right, x);
                bottom = Math.max(bottom, y);
            }
        }
    }
    if (right < left) return null;
    left = Math.max(0, left - 2);
    top = Math.max(0, top - 2);
    right = Math.min(image.width - 1, right + 2);
    bottom = Math.min(image.height - 1, bottom + 2);
    return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

export async function loadBrowserPresentationResources({
    game,
    mountTargets,
    resetStorage,
    baseUrl,
    onOverlayChange,
}: {
    game: ValidatedBrowserPackage;
    mountTargets: BottleMountTargets;
    resetStorage: boolean;
    baseUrl: string;
    onOverlayChange?: (overlay: BottleOverlayKind) => void;
}): Promise<LoadedBrowserPresentationResources | null> {
    // 1. Try to load from IndexedDB first
    const dbName = resolvePackageDbName(game);
    let mapBuf: ArrayBuffer | undefined;
    let arcBuf: ArrayBuffer | undefined;
    let sndBuf: ArrayBuffer | undefined;
    try {
        await getDB({ reset: resetStorage, dbName });
        [mapBuf, arcBuf, sndBuf] = await loadFiles([game.resources.map, game.resources.archive, game.audio.archive], {
            dbName,
        });
    } catch (e) {
        if (e instanceof IdbResetBlockedError) {
            showDataError({
                game,
                mountTargets,
                missing: [game.resources.map, game.resources.archive, game.audio.archive],
                detail: e.message,
                onOverlayChange,
            });
            return null;
        }
        browserLogger.warn('IndexedDB read failed:', e);
    }

    // 2. Fallback to network fetch if not in IDB
    if (!mapBuf || !arcBuf || !sndBuf) {
        const names = [game.resources.map, game.resources.archive, game.audio.archive] as const;
        const isMissing = (r: Response) => !r.ok || r.headers.get('content-type')?.startsWith('text/html');
        const fetchResults = await Promise.allSettled(names.map((name) => fetch(`${baseUrl}data/${name}`)));
        const failedFetches = names.filter((_name, index) => {
            const result = fetchResults[index]!;
            return result.status === 'rejected' || isMissing(result.value);
        });
        if (failedFetches.length) {
            showDataError({ game, mountTargets, missing: failedFetches, onOverlayChange });
            return null;
        }

        const responses = fetchResults.map((result) => (result as PromiseFulfilledResult<Response>).value);
        const bodyResults = await Promise.allSettled(responses.map((r) => r.arrayBuffer()));
        const failedBodies = names.filter((_name, index) => bodyResults[index]!.status === 'rejected');
        if (failedBodies.length) {
            showDataError({ game, mountTargets, missing: failedBodies, onOverlayChange });
            return null;
        }

        [mapBuf, arcBuf, sndBuf] = bodyResults.map(
            (result) => (result as PromiseFulfilledResult<ArrayBuffer>).value,
        ) as [ArrayBuffer, ArrayBuffer, ArrayBuffer];
    }

    let res;
    try {
        res = loadResources(mapBuf, arcBuf);
    } catch (err) {
        showDataError({
            game,
            mountTargets,
            missing: [game.resources.map, game.resources.archive],
            detail: `Could not parse game data: ${(err as Error).message}`,
            onOverlayChange,
        });
        return null;
    }

    const resource = res.getResource(game.resources.archive);
    if (!resource) {
        showDataError({
            game,
            mountTargets,
            missing: [game.resources.archive],
            detail: 'Could not parse game data: missing archive entry in RESOURCE.MAP.',
            onOverlayChange,
        });
        return null;
    }
    const resourceProvider = createEntryResourceProvider(resource.entries);

    let introRes: LoadedScrResource | null = null;
    try {
        const loadedIntro = resource.loadEntry(game.resources.intro);
        introRes = isLoadedScrResource(loadedIntro) ? loadedIntro : null;
    } catch (err) {
        showDataError({
            game,
            mountTargets,
            missing: [game.resources.intro],
            detail: `Could not parse game data: ${(err as Error).message}`,
            onOverlayChange,
        });
        return null;
    }

    const title = introRes?.images?.[0] ?? null;
    if (!introRes || !title) {
        showDataError({
            game,
            mountTargets,
            missing: [game.resources.intro],
            detail: `Could not parse game data: missing ${game.resources.intro}`,
            onOverlayChange,
        });
        return null;
    }

    // Title presentation only: remove unused black surround, preserving every
    // visible source pixel and keeping native 640×480 buffers for live playback.
    const titleBounds = titleArtworkBounds(title);
    dismissDataError(mountTargets);

    return { sndBuf, resourceProvider, introRes, title, titleBounds };
}
