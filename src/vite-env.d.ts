/// <reference types="vite/client" />

declare const __BOTTLE_VERSION__: string;
declare const __BOTTLE_BUILD__: string;

interface Window {
    __DGDS__?: unknown;
    __NEXT_SCRIPT_OVERRIDE__?: Record<string, unknown> | null;
    __bottleDropWired?: boolean;
    webkitAudioContext?: typeof AudioContext;
}
