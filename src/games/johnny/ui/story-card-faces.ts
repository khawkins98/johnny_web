/**
 * story-card-faces.ts — painted card faces for the story timeline.
 *
 * Each gag card shows a real frame of that gag, rendered by running it in its
 * own silent offscreen DGDS runtime (the same pipeline scene-flow-preview.ts
 * uses). Frames are made in the browser from the user's own game data and
 * cached in that browser (IndexedDB); nothing derived from the proprietary data
 * is committed or shipped. Until a frame exists, a card shows an original
 * pixel icon for its gag family.
 */
import { DGDS_TICK_MS } from '../../../dgds/scripting/timing.ts';
import type { DgdsRuntime } from '../../../dgds/scripting/runtime.ts';
import type { BrowserFramePresenter } from '../../../dgds/hosts/browser-frame-presenter.ts';
import { createJohnnyPreviewRuntime, createPreviewCanvas, type PreviewTitleStateProvider } from './preview-runtime.ts';
import type { PreferencesStore } from '../state/preferences-store.ts';
import type { GagRef } from '../story-steps.ts';

export const CARD_WIDTH = 320;
export const CARD_HEIGHT = 480;

// Beachcomber paper/ink for card furniture. Picture windows and the original
// fallback pixel illustrations keep their own island colours.
const PALETTE = Object.freeze({
    paper: '#fff9dc',
    paperShade: '#a9c9b7',
    brown: '#22553b',
    ink: '#234e52',
    blue: '#071998',
    blueMid: '#12339c',
    blueDeep: '#06146c',
    cyan: '#66d8e8',
    yellow: '#e99a32',
    cream: '#fffbe2',
});
const P = PALETTE;
const CARD_FONT = "'Trebuchet MS', Arial, sans-serif";

// How long (in game ticks) to search a gag for a good frame. 20 ms ticks, so
// 750 ticks is 15 s of game time.
const MAX_TICKS = 750;
const SAMPLE_EVERY = 15;
// Once Johnny (or anything) is on screen, keep watching this long for a busier frame.
const SETTLE_TICKS = 150;
const MIN_OPAQUE = 900;
// A candidate picture must be mostly lit. Some gags open on a "meanwhile" clock
// over black, which is the busiest early frame but a poor picture.
const MIN_LIT = 0.35;
// ...and its drawn layer mostly not black: the "meanwhile" clock sits in a
// black box over the sea, so the frame is lit but the box is most of the drawing.
const MAX_DARK = 0.5;
// Ticks run in short slices so the game behind the panel keeps animating.
const SLICE_BUDGET_MS = 6;

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const nextSlice = (fn: () => void): void => {
    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(fn, { timeout: 250 });
    } else {
        setTimeout(fn, 16);
    }
};

interface PixelBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

interface CropWindowRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export type CardFaceImage = ImageBitmap | HTMLCanvasElement;

interface FaceStore {
    get: (key: string) => Promise<CardFaceImage | null | undefined>;
    put: (key: string, canvas: HTMLCanvasElement | null) => Promise<void>;
}

export interface CardFaceQueue {
    request: (
        gag: GagRef & { storyDay?: number },
        onReady: (image: CardFaceImage | null) => void,
        options?: { wanted?: () => boolean },
    ) => void;
    prioritize: (gag: GagRef) => void;
    destroy: () => void;
}

/** Opaque-pixel count and bounding box of a 640x480 foreground. */
const measure = (data: Uint8ClampedArray): { count: number; darkShare: number; box: PixelBox | null } => {
    let count = 0;
    let dark = 0;
    let minX = 640;
    let minY = 480;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < 480; y += 2) {
        for (let x = 0; x < 640; x += 2) {
            const i = (y * 640 + x) * 4;
            if (!data[i + 3]) continue;
            count++;
            if ((data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0) <= 40) dark++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }
    return { count: count * 4, darkShare: count ? dark / count : 0, box: maxX < 0 ? null : { minX, minY, maxX, maxY } };
};

/** Bounds of the lit part of the background (a framed scene inside black). */
const litBounds = (background: Uint8ClampedArray): PixelBox | null => {
    let minX = 640;
    let minY = 480;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < 480; y += 4) {
        for (let x = 0; x < 640; x += 4) {
            const i = (y * 640 + x) * 4;
            if ((background[i] ?? 0) + (background[i + 1] ?? 0) + (background[i + 2] ?? 0) <= 40) continue;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x + 3;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y + 3;
        }
    }
    return maxX < 0 ? null : { minX, minY, maxX, maxY };
};

/**
 * Share of a window of the composed frame that isn't (near) black, sampled on
 * a grid. Reads the two layers directly rather than composing them first.
 * Only the window that becomes the card picture counts: some scenes (Suzy's
 * beach, Johnny's office) are a small framed picture inside a black screen.
 */
const litFraction = (
    foreground: Uint8ClampedArray,
    background: Uint8ClampedArray,
    windowRect: CropWindowRect,
): number => {
    const isLit = (data: Uint8ClampedArray, i: number): boolean =>
        (data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0) > 40;
    let lit = 0;
    let total = 0;
    for (let y = windowRect.y; y < windowRect.y + windowRect.height; y += 4) {
        for (let x = windowRect.x; x < windowRect.x + windowRect.width; x += 4) {
            const i = (y * 640 + x) * 4;
            total++;
            if (foreground[i + 3] ? isLit(foreground, i) : isLit(background, i)) lit++;
        }
    }
    return total ? lit / total : 0;
};

/**
 * Run one gag offscreen and keep its busiest early frame, cropped around the
 * action. Resolves to a canvas, or null if the gag can't run here or never
 * shows a usable frame.
 */
function captureGagFrame({
    resolveEntry,
    sequenceTools,
    preferences,
    script,
    tagId,
    storyDay,
    isCancelled,
}: {
    resolveEntry: (name: string) => unknown;
    sequenceTools?: PreviewTitleStateProvider | null;
    preferences: PreferencesStore;
    script: string;
    tagId: number;
    storyDay?: number;
    isCancelled: () => boolean;
}): Promise<HTMLCanvasElement | null> {
    return new Promise((resolve) => {
        let background: ReturnType<typeof createPreviewCanvas>;
        let foreground: ReturnType<typeof createPreviewCanvas>;
        let runtime: DgdsRuntime;
        let presenter: BrowserFramePresenter;
        try {
            background = createPreviewCanvas({ willReadFrequently: true });
            foreground = createPreviewCanvas({ willReadFrequently: true });
            if (!background.context || !foreground.context) {
                resolve(null);
                return;
            }
            const titleState = sequenceTools?.preview?.(script, tagId, { storyDay })?.titleState;
            ({ runtime, presenter } = createJohnnyPreviewRuntime({
                resolveEntry,
                script,
                adsSceneTag: tagId,
                titleState,
                backgroundContext: background.context,
                foregroundContext: foreground.context,
                preferences,
            }));
        } catch {
            resolve(null);
            return;
        }

        const best = createPreviewCanvas({ willReadFrequently: true });
        if (!best.context) {
            resolve(null);
            return;
        }
        let bestCount = 0;
        let bestBox: PixelBox | null = null;
        let bestBounds: PixelBox | null = null;
        let ticks = 0;
        let firstSeenAt: number | null = null;

        const finish = (): void => resolve(bestBox ? crop(best.canvas, bestBox, bestBounds) : null);
        const consider = (): void => {
            if (!foreground.context || !background.context || !best.context) return;
            const front = foreground.context.getImageData(0, 0, 640, 480).data;
            const { count, darkShare, box } = measure(front);
            if (!box || count < MIN_OPAQUE || count <= bestCount || darkShare > MAX_DARK) return;
            const back = background.context.getImageData(0, 0, 640, 480).data;
            const bounds = litBounds(back);
            if (litFraction(front, back, cropWindow(box, bounds)) < MIN_LIT) return;
            bestCount = count;
            bestBox = box;
            bestBounds = bounds;
            firstSeenAt ??= ticks;
            best.context.clearRect(0, 0, 640, 480);
            best.context.drawImage(background.canvas, 0, 0);
            best.context.drawImage(foreground.canvas, 0, 0);
        };

        const slice = (): void => {
            if (isCancelled()) {
                resolve(null);
                return;
            }
            const started = now();
            try {
                while (ticks < MAX_TICKS && now() - started < SLICE_BUDGET_MS) {
                    const result = runtime.tick(DGDS_TICK_MS);
                    presenter.present(runtime.state, result.presentation);
                    if (ticks % SAMPLE_EVERY === 0) consider();
                    ticks++;
                    if (result.completed) {
                        finish();
                        return;
                    }
                }
            } catch {
                finish();
                return;
            }
            const settled = firstSeenAt !== null && ticks - firstSeenAt >= SETTLE_TICKS;
            if (ticks >= MAX_TICKS || settled) finish();
            else nextSlice(slice);
        };
        nextSlice(slice);
    });
}

// The card's picture window, in card pixels. Frames are cropped to exactly
// this size from the 640x480 game frame, so they are drawn 1:1. The game art
// is dithered: any fractional nearest-neighbour resize breaks the dither into
// moire stripes. Shrinking the finished card is left to the browser's smooth
// downscale, which averages the dither into its intended colour.
export const IMAGE_WIDTH = CARD_WIDTH - 52;
export const IMAGE_HEIGHT = Math.round(IMAGE_WIDTH * 0.82);

/**
 * The picture-sized window of the 640x480 frame centred on the action, kept
 * inside the lit background when that is big enough to hold it.
 */
export function cropWindow(box: PixelBox, bounds: PixelBox | null = null): CropWindowRect {
    const place = (centre: number, size: number, low: number, high: number): number => {
        const [min, max] =
            high - low + 1 >= size ? [low, high + 1 - size] : [0, (size === IMAGE_WIDTH ? 640 : 480) - size];
        return Math.round(Math.max(min, Math.min(max, centre - size / 2)));
    };
    const x = place((box.minX + box.maxX) / 2, IMAGE_WIDTH, bounds?.minX ?? 0, bounds?.maxX ?? 639);
    const y = place((box.minY + box.maxY) / 2, IMAGE_HEIGHT, bounds?.minY ?? 0, bounds?.maxY ?? 479);
    return { x, y, width: IMAGE_WIDTH, height: IMAGE_HEIGHT };
}

/** Crop a native-resolution window around the action. No resampling. */
function crop(source: HTMLCanvasElement, box: PixelBox, bounds: PixelBox | null): HTMLCanvasElement {
    const { x, y } = cropWindow(box, bounds);
    const out = createPreviewCanvas({ width: IMAGE_WIDTH, height: IMAGE_HEIGHT });
    out.context?.drawImage(source, x, y, IMAGE_WIDTH, IMAGE_HEIGHT, 0, 0, IMAGE_WIDTH, IMAGE_HEIGHT);
    return out.canvas;
}

// Card pictures are kept in this browser's IndexedDB, beside the game data the
// user imported, so each gag is rendered once rather than on every visit.
// Bump CACHE_VERSION when the capture rules change so old pictures are redone.
const CACHE_VERSION = 5;
const DB_NAME = 'jc-card-faces';
const STORE = 'faces';
const NONE = 'none';

/** Delete the browser's cached card-face IndexedDB store (used during `/?reset`). */
export function deleteCardFaceCache(): Promise<void> {
    if (typeof indexedDB === 'undefined') return Promise.resolve();
    return new Promise((resolve) => {
        try {
            const request = indexedDB.deleteDatabase(DB_NAME);
            request.onsuccess = () => resolve();
            request.onerror = () => resolve();
            request.onblocked = () => resolve();
        } catch {
            resolve();
        }
    });
}

/** A tiny IndexedDB key/value store. Every failure degrades to "not cached". */
function createFaceStore(): FaceStore {
    let opening: Promise<IDBDatabase | null> | null = null;
    const open = (): Promise<IDBDatabase | null> => {
        if (typeof indexedDB === 'undefined') return Promise.resolve(null);
        opening ??= new Promise((resolve) => {
            try {
                const request = indexedDB.open(DB_NAME, 1);
                request.onupgradeneeded = () => {
                    request.result.createObjectStore(STORE);
                };
                request.onsuccess = () => {
                    const db = request.result;
                    db.onclose = () => {
                        opening = null;
                    };
                    db.onversionchange = () => {
                        db.close();
                        opening = null;
                    };
                    resolve(db);
                };
                request.onerror = () => {
                    opening = null;
                    resolve(null);
                };
                request.onblocked = () => {
                    opening = null;
                    resolve(null);
                };
            } catch {
                opening = null;
                resolve(null);
            }
        });
        return opening;
    };
    const run = async <T>(
        mode: IDBTransactionMode,
        action: (store: IDBObjectStore) => IDBRequest<T>,
    ): Promise<T | undefined> => {
        const db = await open();
        if (!db) return undefined;
        return new Promise((resolve) => {
            try {
                const request = action(db.transaction(STORE, mode).objectStore(STORE));
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => resolve(undefined);
            } catch {
                resolve(undefined);
            }
        });
    };
    return {
        /** A cached picture (ImageBitmap), null for "no usable frame", or undefined if not cached. */
        async get(key) {
            const value = await run<unknown>('readonly', (store) => store.get(key));
            if (value === NONE) return null;
            if (!(value instanceof Blob) || typeof createImageBitmap !== 'function') return undefined;
            try {
                return await createImageBitmap(value);
            } catch {
                return undefined;
            }
        },
        async put(key, canvas) {
            if (!canvas) {
                await run('readwrite', (store) => store.put(NONE, key));
                return;
            }
            const blob = await new Promise<Blob | null>((resolve) => {
                try {
                    canvas.toBlob(resolve, 'image/png');
                } catch {
                    resolve(null);
                }
            });
            if (blob) await run('readwrite', (store) => store.put(blob, key));
        },
    };
}

const closeCardFaceImage = (image: CardFaceImage | null | undefined): void => {
    if (image && 'close' in image && typeof image.close === 'function') {
        image.close();
    }
};

/**
 * Renders card pictures one at a time, cheapest first: memory, then this
 * browser's cache, then a fresh offscreen run. Requests for cards that have
 * left the screen (`wanted()` false) are dropped before they cost anything.
 */
export function createCardFaceQueue({
    resolveEntry,
    sequenceTools,
    preferences,
    store = createFaceStore(),
}: {
    resolveEntry: (name: string) => unknown;
    sequenceTools?: PreviewTitleStateProvider | null;
    preferences: PreferencesStore;
    store?: FaceStore;
}): CardFaceQueue {
    const memory = new Map<string, CardFaceImage | null>();
    const jobs = new Map<
        string,
        {
            gag: GagRef & { storyDay?: number };
            listeners: Set<{ onReady: (image: CardFaceImage | null) => void; wanted: () => boolean }>;
        }
    >();
    const order: string[] = [];
    let running = false;
    let destroyed = false;
    const keyOf = (gag: GagRef): string => `${gag.script}:${gag.tagId}`;
    const storeKey = (key: string): string => `${CACHE_VERSION}:${IMAGE_WIDTH}x${IMAGE_HEIGHT}:${key}`;

    const pump = async (): Promise<void> => {
        if (running) return;
        running = true;
        while (order.length && !destroyed) {
            const key = order.shift();
            if (!key) continue;
            const job = jobs.get(key);
            if (!job) continue;
            for (const listener of [...job.listeners]) if (!listener.wanted()) job.listeners.delete(listener);
            if (!job.listeners.size) {
                jobs.delete(key);
                continue;
            }
            let image = await store.get(storeKey(key));
            if (destroyed) {
                closeCardFaceImage(image);
                break;
            }
            if (image === undefined) {
                const captured = await captureGagFrame({
                    resolveEntry,
                    sequenceTools,
                    preferences,
                    ...job.gag,
                    isCancelled: () => destroyed,
                });
                image = captured;
                if (!destroyed) void store.put(storeKey(key), captured);
            }
            if (destroyed) {
                closeCardFaceImage(image);
                break;
            }
            memory.set(key, image);
            jobs.delete(key);
            for (const listener of job.listeners) listener.onReady(image);
        }
        running = false;
    };

    return {
        /** Ask for a gag's picture; `onReady(image|null)` fires once it exists. */
        request(gag, onReady, { wanted = () => true }: { wanted?: () => boolean } = {}) {
            if (gag.script === 'POSE') {
                onReady(null);
                return;
            }
            const key = keyOf(gag);
            if (memory.has(key)) {
                onReady(memory.get(key) ?? null);
                return;
            }
            const listener = { onReady, wanted };
            const job = jobs.get(key);
            if (job) {
                job.listeners.add(listener);
                if (!order.includes(key)) order.push(key);
                return;
            }
            jobs.set(key, { gag, listeners: new Set([listener]) });
            order.push(key);
            void pump();
        },
        /** Move a gag to the front of the queue (e.g. the chosen card). */
        prioritize(gag) {
            const key = keyOf(gag);
            const index = order.indexOf(key);
            if (index > 0) order.unshift(...order.splice(index, 1));
        },
        destroy() {
            destroyed = true;
            order.length = 0;
            jobs.clear();
            for (const image of memory.values()) {
                closeCardFaceImage(image);
            }
            memory.clear();
        },
    };
}

const wrap = (context: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] => {
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
        const next = line ? `${line} ${word}` : word;
        if (context.measureText(next).width > maxWidth && line) {
            lines.push(line);
            line = word;
        } else line = next;
    }
    if (line) lines.push(line);
    if (lines.length > maxLines) {
        lines.length = maxLines;
        const last = lines[maxLines - 1] ?? '';
        lines[maxLines - 1] = `${last.replace(/\s*\S*$/, '')}…`;
    }
    return lines;
};

// Cream paper with palm-green ink; the live card gets an orange edge.
const frame = (
    context: CanvasRenderingContext2D,
    { fill, border, inner, width = 6 }: { fill: string; border: string; inner: string; width?: number },
): void => {
    context.fillStyle = border;
    context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
    context.fillStyle = fill;
    context.fillRect(width, width, CARD_WIDTH - width * 2, CARD_HEIGHT - width * 2);
    context.strokeStyle = inner;
    context.lineWidth = 2;
    context.strokeRect(width + 7, width + 7, CARD_WIDTH - (width + 7) * 2, CARD_HEIGHT - (width + 7) * 2);
};

// Original 12x12 pixel icons, one per gag family (the ADS script a gag lives
// in). Shown while a card's real frame renders, or when a gag has no usable
// frame. Drawn at a whole-number scale so the pixels stay square.
const ICON_COLOURS: Readonly<Record<string, string>> = {
    Y: '#ffe02d',
    W: P.cream,
    C: P.cyan,
    B: '#8b5a2b',
    R: '#d8432c',
    O: '#f08a24',
    G: '#3fae4a',
    K: P.ink,
};
const FAMILY_ICONS: Readonly<Record<string, readonly string[]>> = {
    FISHING: [
        '............',
        '............',
        '....CCCC...C',
        '..CCCCCCC.CC',
        '.CKCCCCCCCCC',
        '.CCCCCCCCCCC',
        '..CCCCCCC.CC',
        '....CCCC...C',
        '............',
        '...W........',
        '..W.W.......',
        '...W........',
    ],
    BUILDING: [
        '............',
        '.....R......',
        '....RR......',
        '....RRR.....',
        '...RRORR....',
        '...ROYORR...',
        '..RROYYORR..',
        '..ROYYYYOR..',
        '..ROYYYYOR..',
        '...ROYYOR...',
        '..BBBBBBBB..',
        '.BB.B..B.BB.',
    ],
    VISITOR: [
        '............',
        '.....W......',
        '.....WW.....',
        '.....WWW....',
        '.....WWWW...',
        '.....WWWWW..',
        '.....B......',
        'RRRRRRRRRRR.',
        '.RWWWWWWWR..',
        '..RRRRRRR...',
        'CCCCCCCCCCCC',
        '.C.C.C.C.C.C',
    ],
    MARY: [
        '............',
        '............',
        '..RR....RR..',
        '.RRRR..RRRR.',
        'RRRRRRRRRRRR',
        'RRWRRRRRRRRR',
        'RRRRRRRRRRRR',
        '.RRRRRRRRRR.',
        '..RRRRRRRR..',
        '...RRRRRR...',
        '....RRRR....',
        '.....RR.....',
    ],
    SUZY: [
        '............',
        '..W.........',
        '..W.....W...',
        '.WWW....WW..',
        '.WYW.WW.WW..',
        '.WWW.WY.WWW.',
        '.WYWWWWWWYW.',
        'WWWWWYWWWWWW',
        'WYWWWWWYWWYW',
        'WWWWWWWWWWWW',
        'CCCCCCCCCCCC',
        '............',
    ],
    JOHNNY: [
        '..........BB',
        '.........BB.',
        '........GG..',
        '.......GGG..',
        '......GWWG..',
        '.....GWWG...',
        '....GWWG....',
        '...GWWG.....',
        '..GGGG......',
        '..GGG.......',
        '............',
        'CCCCCCCCCCCC',
    ],
    ACTIVITY: [
        '.....Y......',
        '..Y..Y..Y...',
        '...Y...Y....',
        '....YYY.....',
        'YY.YYYYY.YY.',
        '....YYY.....',
        '...Y...Y....',
        '..Y..Y..Y...',
        '.....Y......',
        '............',
        'CCCCCCCCCCCC',
        'C.C.C.C.C.C.',
    ],
    WALKSTUF: [
        '............',
        '.........W..',
        '........WWW.',
        '........WWW.',
        '..W......W..',
        '.WWW........',
        '.WWW.....W..',
        '..W.....WWW.',
        '........WWW.',
        '..W......W..',
        '.WWW........',
        '.WWW........',
    ],
    MISCGAG: [
        '.....Y......',
        '.....Y......',
        '....YYY.....',
        'YYYYYYYYYYY.',
        '.YYYYYYYYY..',
        '..YYYYYYY...',
        '...YYYYY....',
        '..YYY.YYY...',
        '.YY.....YY..',
        'Y.........Y.',
        '............',
        '............',
    ],
    PAUSE: [
        '............',
        '............',
        '............',
        '............',
        '............',
        '............',
        '.WW..WW..WW.',
        '.WW..WW..WW.',
        '............',
        '............',
        '............',
        '............',
    ],
};
export const familyOf = (script?: string | null): string => {
    if (!script || script === 'POSE' || script === 'STAND.ADS') return 'PAUSE';
    const family = script.replace(/\.ADS$/, '');
    return FAMILY_ICONS[family] ? family : 'MISCGAG';
};

function paintFamilyIcon(
    context: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    script?: string | null,
): void {
    const rows = FAMILY_ICONS[familyOf(script)] ?? FAMILY_ICONS.MISCGAG!;
    const scale = Math.floor((Math.min(width, height) * 0.7) / 12);
    const left = x + Math.round((width - 12 * scale) / 2);
    const top = y + Math.round((height - 12 * scale) / 2);
    rows.forEach((row, rowIndex) => {
        [...row].forEach((cell, column) => {
            const colour = ICON_COLOURS[cell];
            if (!colour) return;
            context.fillStyle = colour;
            context.fillRect(left + column * scale, top + rowIndex * scale, scale, scale);
        });
    });
}

/**
 * Paint a card face: parchment card, real frame in a window, gag name below,
 * flag glyphs in the corners (☾ ends a visit, ✦N key scene for day N).
 */
export function paintCardFace(
    context: CanvasRenderingContext2D,
    {
        name,
        kicker,
        image = null,
        script = null,
        final = false,
        keyDay = null,
        sealed = false,
        live = false,
    }: {
        name: string;
        kicker?: string;
        image?: CardFaceImage | null;
        script?: string | null;
        final?: boolean;
        keyDay?: number | null;
        sealed?: boolean;
        live?: boolean;
    },
): void {
    frame(context, {
        fill: P.paper,
        border: live ? P.yellow : P.brown,
        inner: live ? P.brown : P.paperShade,
        width: live ? 10 : 6,
    });
    const windowX = 26;
    const windowY = 56;
    const windowW = IMAGE_WIDTH;
    const windowH = IMAGE_HEIGHT;
    context.fillStyle = P.blue;
    context.fillRect(windowX, windowY, windowW, windowH);
    if (image) {
        context.save();
        context.beginPath();
        context.rect(windowX, windowY, windowW, windowH);
        context.clip();
        // Frames arrive at exactly the window size: draw them 1:1.
        context.imageSmoothingEnabled = false;
        context.drawImage(
            image,
            windowX + Math.round((windowW - image.width) / 2),
            windowY + Math.round((windowH - image.height) / 2),
        );
        context.restore();
    } else {
        paintFamilyIcon(context, windowX, windowY, windowW, windowH, script);
    }
    context.strokeStyle = P.brown;
    context.lineWidth = 4;
    context.strokeRect(windowX, windowY, windowW, windowH);

    context.textAlign = 'center';
    context.textBaseline = 'alphabetic';
    context.fillStyle = P.brown;
    context.font = `700 24px ${CARD_FONT}`;
    context.fillText((kicker || '').toUpperCase(), CARD_WIDTH / 2, 44);

    context.fillStyle = P.ink;
    context.font = `700 32px ${CARD_FONT}`;
    const lines = wrap(context, name.toUpperCase(), CARD_WIDTH - 48, 3);
    const top = windowY + windowH + 46;
    lines.forEach((line, index) => context.fillText(line, CARD_WIDTH / 2, top + index * 38));

    context.font = `700 30px ${CARD_FONT}`;
    context.fillStyle = P.brown;
    if (final) {
        context.textAlign = 'left';
        context.fillText('☾', 24, CARD_HEIGHT - 22);
    }
    if (keyDay) {
        context.textAlign = 'right';
        context.fillText(`✦${keyDay}`, CARD_WIDTH - 24, CARD_HEIGHT - 22);
    }
    if (sealed) {
        context.fillStyle = 'rgba(35,78,82,.4)';
        context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
        // A stamp across the picture, so a sealed card reads as sealed at a glance.
        context.save();
        context.translate(CARD_WIDTH / 2, windowY + windowH / 2);
        context.rotate(-0.18);
        context.fillStyle = 'rgba(255,249,220,.95)';
        context.fillRect(-118, -30, 236, 60);
        context.strokeStyle = '#9a3412';
        context.lineWidth = 4;
        context.strokeRect(-112, -24, 224, 48);
        context.fillStyle = '#9a3412';
        context.font = `700 32px ${CARD_FONT}`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText('SEALED', 0, 2);
        context.restore();
    }
}
