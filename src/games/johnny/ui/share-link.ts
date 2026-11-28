/**
 * share-link.ts — keeps the address bar pointing at what is playing.
 *
 * As each gag starts, the page's hash is rewritten (without adding history entries) to the
 * same stage link the debug panel copies, plus the time of day:
 *
 *     #stage=FISHING.ADS:3&day=2&mode=preview&time=early
 *
 * so the address can be bookmarked or shared at any moment. Opening such a link is handled
 * where it always was (the host reads it at startup and plays that gag as a temporary
 * visit); this module also follows a hash edited or pasted into an open page.
 */
import { formatDebugStageHash, parseDebugStageHash } from '../../../bottle/debug-stage-link.ts';
import { bandForPhase, findRecord, type GagRef } from '../story-steps.ts';

interface DebugSequenceStatus {
    readonly storyDay: number;
    readonly band?: string | null;
    readonly preview?: boolean;
    readonly active?: { readonly script: string; readonly tagId: number } | null;
    readonly tidePhase?: number;
    readonly [key: string]: unknown;
}

interface DebugRunRequest {
    mode: 'live' | 'preview' | 'preview-child' | 'sequence';
    script?: string;
    tagId?: number;
    storyDay?: number;
    band?: string | null;
}

export interface ShareLinkStatus {
    readonly active?: GagRef | null;
    readonly storyDay?: number;
    readonly band?: string | null;
    readonly preview?: boolean;
    readonly tidePhase?: number | null;
}

export interface ShareLinkSequenceTools {
    subscribeStatus?: (listener: (status: DebugSequenceStatus | null) => void) => (() => void) | void;
    startRun?: (request: DebugRunRequest) => unknown;
}

// Idle fillers between gags are not worth linking to: the link keeps the last real gag.
const isLinkable = (gag: GagRef | null | undefined): gag is GagRef =>
    Boolean(gag && gag.script !== 'STAND.ADS' && /\.ADS$/.test(gag.script) && findRecord(gag));

/** The hash for a playback status, or null when nothing linkable is playing. */
export const shareHashFor = (status: ShareLinkStatus | null | undefined): string | null => {
    if (!isLinkable(status?.active)) return null;
    return formatDebugStageHash({
        script: status.active.script,
        tagId: status.active.tagId,
        storyDay: status.storyDay ?? 1,
        // A whole visit (the Log's Visit this day, or a sequence link) stays one; anything else is the single gag.
        mode: status.band && !status.preview ? 'sequence' : 'preview',
        band: status.band ?? bandForPhase(status.tidePhase)?.id ?? null,
    });
};

/** Keep the URL hash synchronized with the running gag and follow pasted stage hashes. */
export function setupShareLink({
    sequenceTools = null,
    win = window,
}: {
    sequenceTools?: ShareLinkSequenceTools | null;
    win?: Window;
} = {}): { destroy: () => void } {
    let written: string | null = null;
    const unsubscribe = sequenceTools?.subscribeStatus?.((status) => {
        const hash = shareHashFor(status);
        if (!hash || hash === written || hash === win.location.hash) {
            if (hash) written = hash;
            return;
        }
        written = hash;
        try {
            win.history.replaceState(win.history.state, '', hash);
        } catch {
            /* A sandboxed page may refuse; the link just stays as it was. */
        }
    });
    // replaceState never fires this, so it is only a hash someone typed or pasted.
    const onHashChange = (): void => {
        const stage = parseDebugStageHash(win.location.hash);
        if (!stage || win.location.hash === written || !findRecord(stage)) return;
        try {
            sequenceTools?.startRun?.(stage);
        } catch {
            /* Not a gag the game can start; leave playback alone. */
        }
    };
    win.addEventListener('hashchange', onHashChange);
    return {
        destroy() {
            if (typeof unsubscribe === 'function') unsubscribe();
            win.removeEventListener('hashchange', onHashChange);
        },
    };
}
