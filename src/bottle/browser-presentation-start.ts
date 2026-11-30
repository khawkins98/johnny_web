import { createAudioManager, type BrowserAudioManager } from '../dgds/hosts/browser-audio-manager.ts';
import { browserLogger } from '../dgds/hosts/browser-logger.ts';
import {
    abortReason,
    type BottleMountTargets,
    type BottleOverlayKind,
    type BottleStorageAdapter,
    type GamePackageDefinition,
} from './game-package.ts';

export interface BrowserPresentationSettingsHandle {
    open: () => void;
    refreshLayout?: () => void;
    destroy?: () => void;
}

interface WaitForStartOptions {
    mountTargets?: BottleMountTargets | null;
    settings: BrowserPresentationSettingsHandle;
    existingAudioManager?: BrowserAudioManager | null;
    game: GamePackageDefinition;
    isSoundEnabled?: () => boolean;
    isPaused?: () => boolean;
    storage?: BottleStorageAdapter | null;
    soundSettingKey?: string;
    onOverlayChange?: (overlay: BottleOverlayKind) => void;
    onPlaybackChange?: (playing: boolean) => void;
    onStartReady?: (start: () => void) => void;
    archiveBuffer?: ArrayBuffer | null;
    baseUrl?: string;
    autoStart?: boolean;
    signal?: AbortSignal;
}

export interface WaitForStartResult {
    audioManager: BrowserAudioManager | null;
    stopGestureResume?: () => void;
}

export const resolvePresentationCallbacks = ({
    mountTargets,
    storage,
    isSoundEnabled,
    soundSettingKey,
    onOverlayChange,
    onPlaybackChange,
    onStageHashChange,
    initialStageHash,
}: {
    mountTargets?: BottleMountTargets | null;
    storage?: BottleStorageAdapter | null;
    isSoundEnabled?: () => boolean;
    soundSettingKey?: string;
    onOverlayChange?: (overlay: BottleOverlayKind) => void;
    onPlaybackChange?: (playing: boolean) => void;
    onStageHashChange?: (hash: string) => void;
    initialStageHash?: string;
}) => {
    const resolvedStorage = storage !== undefined ? storage : (mountTargets?.storage ?? null);
    const notifyOverlay = onOverlayChange ?? mountTargets?.onOverlayChange ?? mountTargets?.titleShell?.onOverlayChange;
    const notifyPlayback =
        onPlaybackChange ?? mountTargets?.onPlaybackChange ?? mountTargets?.titleShell?.onPlaybackChange;
    const resolvedOnStageHashChange = onStageHashChange ?? mountTargets?.onStageHashChange ?? null;
    const resolvedInitialStageHash = initialStageHash ?? mountTargets?.initialStageHash;
    const resolvedIsSoundEnabled =
        isSoundEnabled ??
        mountTargets?.isSoundEnabled ??
        (resolvedStorage && soundSettingKey ? () => resolvedStorage.getItem(soundSettingKey) !== 'off' : () => true);

    return {
        resolvedStorage,
        notifyOverlay,
        notifyPlayback,
        resolvedOnStageHashChange,
        resolvedInitialStageHash,
        resolvedIsSoundEnabled,
    };
};

/**
 * Show the start overlay and resolve with a fresh AudioManager once the user
 * clicks. AudioContext must be constructed synchronously inside the click
 * handler — creating it after an await loses the user-activation context.
 *
 * With `autoStart` there is no overlay and no click, so the browser keeps the
 * new AudioContext suspended: playback begins silent and sound joins at the
 * first click or key press.
 *
 * Rejects with `signal.reason` (or an `AbortError` `DOMException`) if `signal`
 * aborts before playback starts; callers aborting mid-wait should catch it.
 */
export function waitForStart({
    mountTargets = null,
    settings,
    existingAudioManager = null,
    game,
    isSoundEnabled,
    isPaused,
    storage,
    soundSettingKey,
    onOverlayChange,
    onPlaybackChange,
    onStartReady,
    archiveBuffer,
    baseUrl,
    autoStart = false,
    signal,
}: WaitForStartOptions): Promise<WaitForStartResult> {
    const { notifyOverlay, notifyPlayback, resolvedIsSoundEnabled } = resolvePresentationCallbacks({
        mountTargets,
        // Preserve waitForStart's null-coalescing fallback to mountTargets.storage.
        storage: storage ?? undefined,
        isSoundEnabled,
        soundSettingKey,
        onOverlayChange,
        onPlaybackChange,
    });

    return new Promise((resolve, reject) => {
        let settled = false;
        const rejectOnce = (reason: unknown): void => {
            if (settled) return;
            settled = true;
            reject(reason);
        };
        const rejectIfAborted = (): boolean => {
            if (!signal?.aborted) return false;
            rejectOnce(abortReason(signal));
            return true;
        };

        if (rejectIfAborted()) {
            return;
        }

        const audioManagerForStart = (): BrowserAudioManager | null => {
            let enabled = true;
            try {
                enabled = Boolean(resolvedIsSoundEnabled());
            } catch (err) {
                browserLogger.warn('[DGDS] Sound preference unavailable, defaulting to enabled:', err);
            }
            if (existingAudioManager) {
                existingAudioManager.setEnabled(enabled);
                return existingAudioManager;
            }
            try {
                const nextAudioManager = createAudioManager({
                    soundFxVolume: 0.5,
                    enabled,
                    sampleCatalog: game.audio!,
                    archiveBuffer,
                    baseUrl,
                });
                nextAudioManager.setEnabled(enabled);
                return nextAudioManager;
            } catch (err) {
                browserLogger.warn('[DGDS] Audio unavailable, continuing muted:', err);
                return null;
            }
        };

        const rollbackStart = (
            audioManager: BrowserAudioManager | null,
            playbackPublished: boolean,
            stopGestureResume?: () => void,
        ) => {
            stopGestureResume?.();
            audioManager?.stopAll?.();
            if (audioManager && audioManager !== existingAudioManager) {
                void Promise.resolve(audioManager.dispose?.()).catch(() => {});
            }
            if (!playbackPublished) return;
            try {
                notifyPlayback?.(false);
            } catch (err) {
                browserLogger.warn('[DGDS] Failed to roll back playback notification:', err);
            }
        };

        const abortIfCancelled = (
            audioManager: BrowserAudioManager | null,
            playbackPublished: boolean,
            stopGestureResume?: () => void,
        ): boolean => {
            if (!rejectIfAborted()) return false;
            rollbackStart(audioManager, playbackPublished, stopGestureResume);
            return true;
        };

        if (autoStart) {
            let audioManager: BrowserAudioManager | null = null;
            let stopGestureResume: (() => void) | undefined;
            let playbackPublished = false;
            try {
                audioManager = audioManagerForStart();
                if (abortIfCancelled(audioManager, playbackPublished, stopGestureResume)) return;
                notifyOverlay?.('none');
                if (abortIfCancelled(audioManager, playbackPublished, stopGestureResume)) return;
                stopGestureResume = resumeAudioOnFirstGesture(audioManager, signal, isPaused);
                playbackPublished = true;
                notifyPlayback?.(true);
                if (abortIfCancelled(audioManager, playbackPublished, stopGestureResume)) return;
                settled = true;
                resolve({ audioManager, stopGestureResume });
            } catch (err) {
                rollbackStart(audioManager, playbackPublished, stopGestureResume);
                rejectOnce(err);
            }
            return;
        }

        const overlay = mountTargets?.startOverlay ?? null;
        const playBtn = mountTargets?.startPlayButton ?? null;
        const pictureBtn = mountTargets?.startPictureButton ?? null;
        const helpBtn = mountTargets?.startHelpButton ?? null;
        const help = mountTargets?.startHelp ?? null;
        const settingsBtn = mountTargets?.startSettingsButton ?? null;
        const startReady = onStartReady ?? mountTargets?.onStartReady ?? null;

        if (!playBtn && !pictureBtn && !startReady) {
            rejectOnce(
                new TypeError(
                    'Bottle interactive start requires mountTargets.startPlayButton, mountTargets.startPictureButton, or onStartReady',
                ),
            );
            return;
        }

        const startAbort = new AbortController();
        const abortStartOverlay = (): void => {
            startAbort.abort();
            signal?.removeEventListener('abort', onAbort);
            overlay?.classList.remove('visible');
        };
        const onAbort = () => {
            abortStartOverlay();
            rejectOnce(abortReason(signal));
        };
        // Tear the title overlay down if the host cancelled while it was being published.
        const abortOverlayIfCancelled = (): boolean => {
            if (!rejectIfAborted()) return false;
            abortStartOverlay();
            return true;
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        let titleOverlayPublished = false;
        try {
            overlay?.classList.add('visible');
            titleOverlayPublished = true;
            notifyOverlay?.('title');
            if (abortOverlayIfCancelled()) return;
            settings.refreshLayout?.();
            if (abortOverlayIfCancelled()) return;
            help?.classList.remove('visible');
            helpBtn?.setAttribute('aria-expanded', 'false');

            const closeHelp = (restoreFocus = false): boolean => {
                if (!help || !help.classList.contains('visible')) return false;
                help.classList.remove('visible');
                helpBtn?.setAttribute('aria-expanded', 'false');
                if (restoreFocus) helpBtn?.focus?.();
                return true;
            };
            const openSettings = () => {
                closeHelp(false);
                settings.open();
            };
            const toggleHelp = () => {
                if (!help) return;
                const visible = help.classList.toggle('visible');
                helpBtn?.setAttribute('aria-expanded', String(visible));
            };
            const titleDoc =
                overlay?.ownerDocument ?? help?.ownerDocument ?? helpBtn?.ownerDocument ?? globalThis.document;
            const onKeyDown = (event: KeyboardEvent) => {
                if (event.key !== 'Escape') return;
                if (closeHelp(true)) {
                    event.preventDefault();
                }
            };
            settingsBtn?.addEventListener('click', openSettings, { signal: startAbort.signal });
            helpBtn?.addEventListener('click', toggleHelp, { signal: startAbort.signal });
            titleDoc?.addEventListener('keydown', onKeyDown, { signal: startAbort.signal });

            const start = () => {
                if (settled || startAbort.signal.aborted || signal?.aborted) return;
                startAbort.abort();
                let audioManager: BrowserAudioManager | null = null;
                let playbackPublished = false;
                try {
                    overlay?.classList.remove('visible');
                    notifyOverlay?.('none');
                    if (rejectIfAborted()) return;
                    settings.refreshLayout?.();
                    if (rejectIfAborted()) return;
                    audioManager = audioManagerForStart();
                    if (abortIfCancelled(audioManager, playbackPublished)) return;
                    playbackPublished = true;
                    notifyPlayback?.(true);
                    if (abortIfCancelled(audioManager, playbackPublished)) return;
                    settled = true;
                    signal?.removeEventListener('abort', onAbort);
                    resolve({ audioManager });
                } catch (err) {
                    rollbackStart(audioManager, playbackPublished);
                    if (!settled) {
                        signal?.removeEventListener('abort', onAbort);
                        rejectOnce(err);
                    }
                }
            };
            playBtn?.addEventListener('click', start, { signal: startAbort.signal });
            pictureBtn?.addEventListener('click', start, { signal: startAbort.signal });
            if (startReady) {
                startReady(start);
                if (abortOverlayIfCancelled()) return;
            }
        } catch (err) {
            abortStartOverlay();
            if (titleOverlayPublished && !signal?.aborted) {
                try {
                    notifyOverlay?.('none');
                } catch (rollbackErr) {
                    browserLogger.warn('[DGDS] Failed to roll back title overlay notification:', rollbackErr);
                }
            }
            rejectOnce(err);
            return;
        }
    });
}

/**
 * An AudioContext made without a click stays suspended until the page is interacted
 * with. Resume it at the first click or key press, dropping any sample queued while it
 * was silent so an old sound does not play late.
 *
 * Not every key press counts: browsers do not accept Esc (the key that leaves saver mode)
 * as an interaction, and the resume it asks for is left waiting. So keep listening until
 * the context has really started.
 */
function resumeAudioOnFirstGesture(
    audioManager: BrowserAudioManager | null,
    signal?: AbortSignal,
    isPaused?: () => boolean,
): () => void {
    if (signal?.aborted || audioManager?.context?.state !== 'suspended') return () => {};
    const listenerAbort = new AbortController();
    const stopListening = () => {
        signal?.removeEventListener('abort', stopListening);
        listenerAbort.abort();
    };
    signal?.addEventListener('abort', stopListening, { once: true });
    const settle = () => {
        if (isPaused?.()) {
            void Promise.resolve(audioManager.setPaused?.(true)).catch(() => {});
            return;
        }
        if (audioManager.context!.state !== 'suspended') stopListening();
    };
    const resume = (event: Event) => {
        if (isPaused?.()) return;
        if (
            event.type === 'keydown' &&
            ((event as KeyboardEvent).key === ' ' || (event as KeyboardEvent).code === 'Space')
        ) {
            return;
        }
        if (audioManager.context!.state !== 'suspended') return stopListening();
        audioManager.stopAll?.();
        Promise.resolve(audioManager.context!.resume?.()).then(settle, () => {});
    };
    window.addEventListener('pointerdown', resume, { capture: true, signal: listenerAbort.signal });
    window.addEventListener('keydown', resume, { capture: true, signal: listenerAbort.signal });
    return stopListening;
}
