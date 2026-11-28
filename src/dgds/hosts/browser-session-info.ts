import type { DiagnosticsMode } from '../scripting/diagnostics.ts';

const appVersion = typeof __BOTTLE_VERSION__ === 'string' ? __BOTTLE_VERSION__ : 'development';
const buildId = typeof __BOTTLE_BUILD__ === 'string' ? __BOTTLE_BUILD__ : 'unknown';

type NavigatorWithHints = Navigator & {
    userAgentData?: { platform?: string };
    deviceMemory?: number;
};

export interface ApplicationInfo {
    readonly name: string;
    readonly version: string;
    readonly build: string;
}

export const applicationInfo: ApplicationInfo = Object.freeze({
    name: 'Bottle DGDS',
    version: appVersion,
    build: buildId,
});

export interface SessionInfoOptions {
    mode?: DiagnosticsMode | string;
    tick?: number | null;
}

export const createSessionInfo = ({ mode, tick = null }: SessionInfoOptions = {}) => {
    const nav = typeof navigator === 'undefined' ? undefined : (navigator as NavigatorWithHints);
    const browser =
        nav === undefined
            ? {}
            : {
                  userAgent: nav.userAgent,
                  platform: nav.userAgentData?.platform || nav.platform || null,
                  language: nav.language,
                  hardwareConcurrency: nav.hardwareConcurrency ?? null,
                  deviceMemoryGiB: nav.deviceMemory ?? null,
                  maxTouchPoints: nav.maxTouchPoints ?? null,
              };
    const display =
        typeof window === 'undefined'
            ? {}
            : {
                  viewport: { width: window.innerWidth, height: window.innerHeight },
                  screen: window.screen
                      ? {
                            width: window.screen.width,
                            height: window.screen.height,
                            colorDepth: window.screen.colorDepth,
                        }
                      : null,
                  devicePixelRatio: window.devicePixelRatio,
              };

    return {
        enabledAt: new Date().toISOString(),
        mode,
        tick,
        application: applicationInfo,
        page: typeof location === 'undefined' ? null : location.href,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        browser,
        display,
    };
};
