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
import { createJohnnyUIState, type JohnnyUIState } from '../state/ui-events.ts';
import { createUrlSyncService, type UrlSyncService, type UrlSyncWindowLike } from '../state/url-sync.ts';

export const SAVER_PARAM = 'saver';
export const POINTER_IDLE_MS = 3000;
const OFF_VALUES = new Set(['0', 'off', 'false']);

/** Does this address ask for saver mode? `?saver` and `?saver=1` do; `?saver=off` does not. */
export const isSaverRequest = (search?: string | null): boolean => {
    try {
        const value = new URLSearchParams(search ?? '').get(SAVER_PARAM);
        return value !== null && !OFF_VALUES.has(value.toLowerCase());
    } catch {
        return false;
    }
};

/** The link to bookmark or drag to the desktop: this copy of the app, in saver mode. */
export const saverLinkFor = ({ origin, pathname }: { origin: string; pathname: string }): string =>
    `${origin}${pathname}?${SAVER_PARAM}`;

export interface SaverModeHandle {
    readonly armed: boolean;
    destroy: () => void;
}

/** `armed` is true from a saver link until Full view has been entered and left. */
export function setupSaverMode({
    win = window,
    doc = document,
    idleMs = POINTER_IDLE_MS,
    uiState = createJohnnyUIState(),
    urlSync = createUrlSyncService({ win: win as unknown as UrlSyncWindowLike }),
}: {
    win?: Window;
    doc?: Document;
    idleMs?: number;
    uiState?: JohnnyUIState;
    urlSync?: UrlSyncService;
} = {}): SaverModeHandle {
    const body = doc.body;
    let armed = urlSync.isSaverRequested();
    let engaged = false;
    let sentinel: WakeLockSentinel | null = null;
    let idleTimer: number | null = null;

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
        idleTimer = win.setTimeout(() => body.classList.add('jc-saver-idle'), idleMs);
    };
    const onPointer = (): void => {
        body.classList.remove('jc-saver-idle');
        restPointer();
    };

    const engage = (): void => {
        engaged = true;
        body.classList.add('jc-saver');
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
        body.classList.remove('jc-saver', 'jc-saver-idle');
        letSleep();
    };
    const follow = (fullView: boolean): void => {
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
            unsubscribe();
            if (engaged) disengage();
        },
    };
}
