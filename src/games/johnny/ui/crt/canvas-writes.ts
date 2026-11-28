/**
 * Counts drawing calls on a 2D canvas, so a reader can tell whether its pixels may have
 * changed without reading them back. The game has many direct writers (scenes, walks,
 * fades, clouds), so the count is taken at the context rather than at each writer.
 *
 * These are the Canvas 2D methods that change pixels. Assigning the canvas's width or height
 * also clears it without a call: callers should compare dimensions, and a same-size assignment
 * is only noticed through the drawing that follows it (the game always redraws after one).
 * Drawing behaviour is unchanged.
 */
export const WRITERS = [
    'clearRect',
    'fillRect',
    'strokeRect',
    'fillText',
    'strokeText',
    'fill',
    'stroke',
    'drawImage',
    'putImageData',
    'drawFocusIfNeeded',
    'reset',
] as const;

interface WriteCounter {
    writes: number;
    tracked: boolean;
}

const counters = new WeakMap<object, WriteCounter>();

export interface CanvasLike {
    getContext: (type: '2d') => unknown;
}

/** Returns a function giving the canvas's current write count. */
export function trackCanvasWrites(canvas: CanvasLike): () => number {
    let counter = counters.get(canvas);
    if (!counter) {
        counter = { writes: 0, tracked: false };
        let context: Record<string, unknown> | null = null;
        try {
            context = canvas.getContext('2d') as Record<string, unknown> | null;
        } catch {
            /* Not a 2D canvas. */
        }
        if (context) {
            for (const name of WRITERS) {
                const native = context[name];
                if (typeof native !== 'function') continue;
                const fn = native as (...args: unknown[]) => unknown;
                context[name] = function (this: unknown, ...args: unknown[]) {
                    counter!.writes++;
                    return fn.apply(this, args);
                };
            }
            counter.tracked = true;
        }
        counters.set(canvas, counter);
    }
    // Without a context to observe, report a change every time rather than risk a stale picture.
    return () => (counter.tracked ? counter.writes : ++counter.writes);
}
