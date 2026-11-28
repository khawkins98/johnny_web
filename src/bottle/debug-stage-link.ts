const MODES = new Set(['preview', 'sequence'] as const);

export type DebugStageMode = 'preview' | 'sequence';

export interface DebugStageLink {
    readonly script: string;
    readonly tagId: number;
    readonly storyDay: number;
    readonly mode: DebugStageMode;
    readonly band?: string;
}

export interface DebugStageInput {
    script: string;
    tagId: number;
    storyDay?: number;
    mode?: string;
    band?: string | null;
}

export interface DebugStageLinkOptions {
    readonly dayCount?: number;
    readonly extensions?: readonly string[];
}

export const parseDebugStageHash = (hash = '', options: DebugStageLinkOptions = {}): DebugStageLink | null => {
    const params = new URLSearchParams(String(hash).replace(/^#/, ''));
    const stage = params.get('stage');
    const separator = stage?.lastIndexOf(':') ?? -1;
    if (separator < 1 || !stage) return null;
    const script = stage.slice(0, separator).toUpperCase();
    const tagId = Number(stage.slice(separator + 1));
    const storyDay = Number(params.get('day') || 1);
    const mode = params.get('mode') || 'preview';

    const normalizedExtensions =
        options.extensions !== undefined
            ? options.extensions.map((ext) => (ext.startsWith('.') ? ext : `.${ext}`).toUpperCase())
            : null;
    const validScript = normalizedExtensions
        ? normalizedExtensions.some(
              (ext) => ext.length > 1 && script.endsWith(ext) && script.length > ext.length && script[0] !== '.',
          )
        : /^[^.].*\.[A-Z0-9]+$/.test(script);
    if (!validScript || !Number.isInteger(tagId) || tagId < 1) return null;

    const maxDay = options.dayCount;
    if (
        !Number.isInteger(storyDay) ||
        storyDay < 1 ||
        (maxDay !== undefined && storyDay > maxDay) ||
        !MODES.has(mode as DebugStageMode)
    ) {
        return null;
    }
    // Optional time of day (a game-defined band id such as "night"); left out when absent or malformed.
    const band = params.get('time');
    return Object.freeze({
        script,
        tagId,
        storyDay,
        mode: mode as DebugStageMode,
        ...(band && /^[a-z]{1,16}$/.test(band) ? { band } : {}),
    });
};

export const formatDebugStageHash = ({
    script,
    tagId,
    storyDay = 1,
    mode = 'preview',
    band = null,
}: DebugStageInput): string => {
    const params = new URLSearchParams();
    params.set('stage', `${script}:${tagId}`);
    params.set('day', String(storyDay));
    params.set('mode', MODES.has(mode as DebugStageMode) ? mode : 'preview');
    if (band) params.set('time', band);
    // A colon is legal in a fragment; leaving it unescaped keeps the link readable.
    return `#${params}`.replace(/%3A/g, ':');
};
