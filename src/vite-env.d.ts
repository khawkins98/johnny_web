/// <reference types="vite/client" />

declare const __BOTTLE_VERSION__: string;
declare const __BOTTLE_BUILD__: string;

interface Window {
    webkitAudioContext?: typeof AudioContext;
}
