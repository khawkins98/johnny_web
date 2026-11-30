import type { SpriteImageLike } from '../dgds/hosts/canvas-graphics.ts';
import { spritePixelReader } from '../dgds/resources/pixel-unpack.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import { loadResources } from '../dgds/resource.ts';
import { createEntryResourceProvider, type ResourceProvider } from '../dgds/resource-provider.ts';
import { isPlayableAdsResource } from '../dgds/resources/ads.ts';
import type { LoadedScrResource } from '../dgds/resources/scr.ts';
import {
    cancelResponseBody,
    clearActiveDataErrorListeners,
    dismissDataError,
    showDataError,
} from './data-error-overlay.ts';
import {
    abortReason,
    getRequiredPackageFiles,
    requireStringField,
    type BottleMountTargets,
    type BottleOverlayKind,
    type GamePackageDefinition,
} from './game-package.ts';
import { getDB, IdbResetError, loadFiles, resolvePackageDbName } from './idb.ts';

/**
 * Tab/document presentation ownership model across coordinated subsystems:
 * - `activeMountController`: primary per-tab startup/mount session (`isCurrent` / `isOwner`),
 *   whose supersession synchronously aborts the previous session and tears down its UI.
 * - `activeOwner` / `ownsRuntime`: ensures delayed mount teardown cannot retire a replacement runtime.
 * - `activeDataError`: single-owner window drop/click listener cleanup for the data-error overlay.
 * - `activeShelfByDocument` / `activeSaverByDocument`: defense-in-depth per-Document WeakMaps guarding
 *   shared `doc.body` classes across asynchronous or cross-document UI teardowns.
 */
let activeMountController: AbortController | null = null;

export class MountSupersededError extends Error {
    constructor(message = 'Presentation mount superseded by a newer startup attempt') {
        super(message);
        this.name = 'MountSupersededError';
    }
}

class MissingPackageFileError extends Error {
    readonly fileName: string;

    constructor(fileName: string) {
        super(`Missing or unreadable package file: ${fileName}`);
        this.fileName = fileName;
    }
}

export interface MountSession {
    readonly controller: AbortController;
    readonly signal: AbortSignal;
    /** True while this session remains registered as the latest session for this tab, including while unwinding. */
    readonly isCurrent: () => boolean;
    /** True when registered for this tab AND not yet aborted; safe to mutate live presentation state. */
    readonly isOwner: () => boolean;
    readonly release: () => void;
}

export function acquireMountSession(externalSignal?: AbortSignal): MountSession {
    // Do not evict or supersede a live presentation for an already-cancelled startup attempt.
    if (externalSignal?.aborted) {
        const controller = new AbortController();
        controller.abort(abortReason(externalSignal));
        return {
            controller,
            signal: controller.signal,
            isCurrent: () => false,
            isOwner: () => false,
            release: () => {},
        };
    }

    const previous = activeMountController;
    const controller = new AbortController();
    const onExternalAbort = () => {
        controller.abort(abortReason(externalSignal));
    };
    // Attach the incoming signal before aborting `previous` so synchronous
    // abort listeners on `previous` cannot drop a cancellation of the newcomer.
    if (externalSignal) {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    activeMountController = controller;
    clearActiveDataErrorListeners();
    if (previous && !previous.signal.aborted) {
        previous.abort(new MountSupersededError('Superseded by newer mount attempt'));
    }
    if (externalSignal?.aborted && !controller.signal.aborted) {
        onExternalAbort();
    }

    return {
        controller,
        signal: controller.signal,
        isCurrent: () => activeMountController === controller,
        isOwner: () => !controller.signal.aborted && activeMountController === controller,
        release: () => {
            externalSignal?.removeEventListener('abort', onExternalAbort);
            if (activeMountController === controller) {
                activeMountController = null;
            }
        },
    };
}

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
    const readPixel = spritePixelReader(image);
    let left = image.width,
        top = image.height,
        right = -1,
        bottom = -1;
    for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
            const p = readPixel(y * image.width + x);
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
    onResetStorageComplete,
    signal,
    mountSession,
    overlayLifetime = 'mount',
}: {
    game: ValidatedBrowserPackage;
    mountTargets: BottleMountTargets;
    resetStorage: boolean;
    baseUrl: string;
    onOverlayChange?: (overlay: BottleOverlayKind) => void;
    onResetStorageComplete?: () => void;
    signal?: AbortSignal;
    mountSession?: MountSession;
    /**
     * How long data-error overlay listeners (drop-to-import, picker) live:
     * - `'mount'` (default): torn down when this load's mount session aborts.
     * - `'host'`: survive this failed load attempt and are removed only when the
     *   host `signal` aborts or a replacement mount calls `clearActiveDataErrorListeners()`.
     */
    overlayLifetime?: 'mount' | 'host';
}): Promise<LoadedBrowserPresentationResources | null> {
    const ownedSession = mountSession ? null : acquireMountSession(signal);
    const session = mountSession ?? ownedSession!;
    const dataErrorSignal = overlayLifetime === 'host' ? signal : (mountSession?.signal ?? signal);
    const isActive = (): boolean => session.isOwner();
    const reportDataError = ({
        missing,
        detail,
        allowImport = true,
    }: {
        missing: string[];
        detail?: string;
        allowImport?: boolean;
    }): null => {
        if (!isActive()) return null;
        showDataError({
            game,
            mountTargets,
            missing,
            detail,
            onOverlayChange,
            allowImport,
            signal: dataErrorSignal,
            isActive,
        });
        return null;
    };

    try {
        if (!isActive()) return null;

        // 1. Try to load from IndexedDB first
        const dbName = resolvePackageDbName(game);
        const requiredFiles = getRequiredPackageFiles(game);
        let idbReady = false;
        const fileBuffers = new Map<string, ArrayBuffer>();
        try {
            await getDB({ reset: resetStorage, dbName });
            idbReady = true;
        } catch (e) {
            if (!isActive()) return null;
            if (e instanceof IdbResetError) {
                return reportDataError({
                    missing: [...requiredFiles],
                    detail: e.message,
                    allowImport: false,
                });
            }
            browserLogger.warn('IndexedDB read failed:', e);
        }

        if (!isActive()) return null;
        if (idbReady && resetStorage) {
            onResetStorageComplete?.();
            if (!isActive()) return null;
        }
        if (idbReady) {
            try {
                const loadedBuffers = await loadFiles(requiredFiles, { dbName });
                if (!isActive()) return null;
                requiredFiles.forEach((name, index) => {
                    const buffer = loadedBuffers[index];
                    if (buffer) fileBuffers.set(name, buffer);
                });
            } catch (e) {
                if (!isActive()) return null;
                browserLogger.warn('IndexedDB read failed:', e);
            }
        }

        // 2. Fallback to network fetch if not in IDB (all-or-nothing so a partial IDB cache never mixes generations)
        if (requiredFiles.some((name) => !fileBuffers.has(name))) {
            const batchController = new AbortController();
            const onSessionAbort = () => batchController.abort(session.signal.reason);
            if (session.signal.aborted) {
                batchController.abort(session.signal.reason);
            } else {
                session.signal.addEventListener('abort', onSessionAbort, { once: true });
            }

            const openResponses = new Set<Response>();
            const cancelOpenResponses = (): void => {
                for (const response of openResponses) {
                    cancelResponseBody(response);
                }
                openResponses.clear();
            };
            const isMissing = (r: Response) => !r.ok || r.headers.get('content-type')?.startsWith('text/html');

            try {
                const responses = await Promise.all(
                    requiredFiles.map(async (name): Promise<readonly [string, Response]> => {
                        let response: Response;
                        try {
                            response = await fetch(`${baseUrl}data/${name}`, { signal: batchController.signal });
                        } catch {
                            throw new MissingPackageFileError(name);
                        }
                        if (batchController.signal.aborted || !isActive() || isMissing(response)) {
                            cancelResponseBody(response);
                            throw new MissingPackageFileError(name);
                        }
                        openResponses.add(response);
                        return [name, response];
                    }),
                );
                if (!isActive()) {
                    cancelOpenResponses();
                    return null;
                }

                const loadedEntries = await Promise.all(
                    responses.map(async ([name, response]): Promise<readonly [string, ArrayBuffer]> => {
                        try {
                            const buffer = await response.arrayBuffer();
                            return [name, buffer];
                        } catch {
                            throw new MissingPackageFileError(name);
                        } finally {
                            openResponses.delete(response);
                        }
                    }),
                );
                if (!isActive()) return null;

                for (const [name, buffer] of loadedEntries) {
                    fileBuffers.set(name, buffer);
                }
            } catch (err) {
                batchController.abort();
                cancelOpenResponses();
                if (!isActive()) return null;
                const failedName =
                    err instanceof MissingPackageFileError ? err.fileName : (requiredFiles[0] ?? game.resources.map);
                return reportDataError({ missing: [failedName] });
            } finally {
                session.signal.removeEventListener('abort', onSessionAbort);
            }
        }

        const mapBuf = fileBuffers.get(game.resources.map)!;
        const arcBuf = fileBuffers.get(game.resources.archive)!;
        const sndBuf = fileBuffers.get(game.audio.archive)!;

        let res;
        try {
            res = loadResources(mapBuf, arcBuf);
        } catch (err) {
            return reportDataError({
                missing: [game.resources.map, game.resources.archive],
                detail: `Could not parse game data: ${(err as Error).message}`,
            });
        }

        const resource = res.getResource(game.resources.archive);
        if (!resource) {
            return reportDataError({
                missing: [game.resources.archive],
                detail: `Could not parse game data: missing archive entry in ${game.resources.map}.`,
            });
        }
        const resourceProvider = createEntryResourceProvider(resource.entries);

        let introRes: LoadedScrResource | null = null;
        try {
            const loadedIntro = resource.loadEntry(game.resources.intro);
            introRes = isLoadedScrResource(loadedIntro) ? loadedIntro : null;
        } catch (err) {
            return reportDataError({
                missing: [game.resources.intro],
                detail: `Could not parse game data: ${(err as Error).message}`,
            });
        }

        const title = introRes?.images?.[0] ?? null;
        if (!introRes || !title || title.width <= 0 || title.height <= 0) {
            return reportDataError({
                missing: [game.resources.intro],
                detail: `Could not parse game data: missing ${game.resources.intro}`,
            });
        }

        if (!resourceProvider.has(game.resources.activity)) {
            return reportDataError({
                missing: [game.resources.activity],
                detail: `Could not parse game data: missing ${game.resources.activity}`,
            });
        }
        let loadedActivity: unknown;
        try {
            loadedActivity = resourceProvider.resolve(game.resources.activity);
        } catch (err) {
            return reportDataError({
                missing: [game.resources.activity],
                detail: `Could not parse game data: ${(err as Error).message}`,
            });
        }
        if (!isPlayableAdsResource(loadedActivity)) {
            return reportDataError({
                missing: [game.resources.activity],
                detail: `Could not parse game data: ${game.resources.activity} is not a valid ADS activity script.`,
            });
        }

        // Title presentation only: remove unused black surround, preserving every
        // visible source pixel and keeping native 640×480 buffers for live playback.
        const titleBounds = titleArtworkBounds(title);
        if (!isActive()) return null;
        dismissDataError(mountTargets);
        if (!isActive()) return null;

        return { sndBuf, resourceProvider, introRes, title, titleBounds };
    } finally {
        ownedSession?.release();
    }
}
