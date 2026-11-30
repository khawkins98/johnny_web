/**
 * DOM mount targets and host callbacks a Bottle presentation attaches to.
 */
export interface BottleStorageAdapter {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
    removeItem?: (key: string) => void;
}

export type BottleOverlayKind = 'none' | 'title' | 'data-error';

export interface BottleTitleShell {
    readonly onOverlayChange?: (overlay: BottleOverlayKind) => void;
    readonly onPlaybackChange?: (playing: boolean) => void;
}

export interface BottleMountTargets {
    readonly mainCanvas: HTMLCanvasElement;
    readonly canvas: HTMLCanvasElement;
    readonly startOverlay?: HTMLElement | null;
    readonly titlePicture?: HTMLCanvasElement | null;
    readonly startPlayButton?: HTMLElement | null;
    readonly startPictureButton?: HTMLElement | null;
    readonly startHelpButton?: HTMLElement | null;
    readonly startHelp?: HTMLElement | null;
    readonly startSettingsButton?: HTMLElement | null;
    readonly dataErrorOverlay?: HTMLElement | null;
    readonly dataErrorCard?: HTMLElement | null;
    readonly dataErrorDetail?: HTMLElement | null;
    readonly dataErrorInstruction?: HTMLElement | null;
    readonly uploadInstruction?: HTMLElement | null;
    readonly filePicker?: HTMLInputElement | null;
    readonly titleShell?: BottleTitleShell | null;
    readonly onOverlayChange?: (overlay: BottleOverlayKind) => void;
    readonly onPlaybackChange?: (playing: boolean) => void;
    readonly onStartReady?: (start: () => void) => void;
    readonly onStageHashChange?: (hash: string) => void;
    readonly initialStageHash?: string;
    readonly storage?: BottleStorageAdapter | null;
    readonly isSoundEnabled?: () => boolean;
}
