/**
 * saver-mode.ts — the app opened as a screensaver, from a link ending in `?saver`.
 *
 * The link skips the title screen and goes straight to Full view (browser-app.ts does that
 * part). While that Full view lasts, this module does what a screensaver host would:
 *   - asks the browser to keep the screen awake, so the system's own saver or display
 *     sleep does not cut in
 *   - hides a pointer that has stopped moving
 *
 * Both wait for the picture. Over the title screen or the "add the game files" card the
 * page behaves normally. Leaving Full view (Esc, F, H) ends saver mode for the visit and
 * takes the flag off the address, so a reload opens the ordinary app.
 *
 * See docs/screensaver-mode.md.
 */
import type { JohnnyUIState } from '../state/ui-events.ts';
import { SAVER_PARAM, type UrlSyncService } from '../state/url-sync.ts';
import { ownerWin } from './dom-context.ts';

export const POINTER_IDLE_MS = 3000;

/** The link to bookmark or drag to the desktop: this copy of the app, in saver mode. */
export const saverLinkFor = ({ origin, pathname }: { origin: string; pathname: string }): string =>
    `${origin}${pathname}?${SAVER_PARAM}`;

interface SaverModeHandle {
    readonly armed: boolean;
    destroy: () => void;
}

// Multiple mounts in the same tab (e.g., during mount handoff) share `doc.body`.
// Only the handle that most recently engaged on a Document owns its shared classes.
const activeSaverByDocument = new WeakMap<Document, symbol>();

/** `armed` is true from a saver link until Full view has been entered and left. */
export function setupSaverMode({
    doc = document,
    win = ownerWin(doc),
    idleMs = POINTER_IDLE_MS,
    uiState,
    urlSync,
}: {
    win?: Window;
    doc?: Document;
    idleMs?: number;
    uiState: JohnnyUIState;
    urlSync: UrlSyncService;
}): SaverModeHandle {
    const body = doc.body;
    const ownerToken = Symbol('saver-mode');
    let armed = urlSync.isSaverRequested();
    let engaged = false;
    let destroyed = false;
    let sentinel: WakeLockSentinel | null = null;
    let idleTimer: number | null = null;
    const isDocOwner = (): boolean => activeSaverByDocument.get(doc) === ownerToken;

    const holdAwake = async (): Promise<void> => {
        const wakeLock = win.navigator?.wakeLock;
        if (!wakeLock?.request || sentinel || doc.visibilityState === 'hidden') return;
        try {
            const granted = await wakeLock.request('screen');
            // Saver mode may have ended, or a second request raced this one, while we waited.
            if (!engaged || sentinel) {
                granted.release?.().catch?.(() => {});
            } else {
                sentinel = granted;
                // The browser releases the lock itself when the tab is hidden.
                granted.addEventListener?.('release', () => {
                    if (sentinel === granted) sentinel = null;
                });
            }
        } catch {
            // No permission, low battery, or a hidden tab: the saver still plays.
        }
    };
    const letSleep = (): void => {
        sentinel?.release?.().catch?.(() => {});
        sentinel = null;
    };
    const onVisibility = (): void => {
        if (doc.visibilityState === 'hidden') return;
        // A lock held across a hidden spell has been released by the browser already.
        sentinel = null;
        void holdAwake();
    };
    const restPointer = (): void => {
        if (idleTimer !== null) win.clearTimeout(idleTimer);
        idleTimer = win.setTimeout(() => {
            if (!engaged || !isDocOwner()) return;
            body.classList.add('jc-saver-idle');
        }, idleMs);
    };
    const onPointer = (): void => {
        if (!engaged || !isDocOwner()) return;
        body.classList.remove('jc-saver-idle');
        restPointer();
    };

    const engage = (): void => {
        engaged = true;
        activeSaverByDocument.set(doc, ownerToken);
        body.classList.add('jc-saver');
        body.classList.remove('jc-saver-idle');
        win.addEventListener('pointermove', onPointer);
        win.addEventListener('pointerdown', onPointer);
        doc.addEventListener('visibilitychange', onVisibility);
        restPointer();
        void holdAwake();
    };
    const disengage = (): void => {
        engaged = false;
        if (idleTimer !== null) win.clearTimeout(idleTimer);
        idleTimer = null;
        win.removeEventListener('pointermove', onPointer);
        win.removeEventListener('pointerdown', onPointer);
        doc.removeEventListener('visibilitychange', onVisibility);
        if (isDocOwner()) {
            activeSaverByDocument.delete(doc);
            body.classList.remove('jc-saver', 'jc-saver-idle');
        }
        letSleep();
    };
    const follow = (fullView: boolean): void => {
        if (destroyed) return;
        if (armed && !engaged && fullView) engage();
        else if (engaged && !fullView) {
            disengage();
            armed = false;
            urlSync.setSaverParam(false);
        }
    };
    const unsubscribe = uiState.on('fullView', follow);
    follow(uiState.getState().fullView);

    return {
        get armed() {
            return armed;
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            unsubscribe();
            if (engaged) disengage();
        },
    };
}
