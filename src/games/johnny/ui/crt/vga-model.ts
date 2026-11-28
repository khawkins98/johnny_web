export interface VgaSettings {
    horizontal: number;
    beam: number;
    growth: number;
    gamma: number;
    phase: number;
    exposure: number;
    mask: number;
    triads: number;
    input: 'drive' | 'srgb';
    bypass: boolean;
}

export type VgaNumericKey = 'horizontal' | 'beam' | 'growth' | 'gamma' | 'phase' | 'exposure' | 'mask' | 'triads';

export const vgaDefaults: Readonly<VgaSettings> = {
    horizontal: 0.35,
    beam: 0.32,
    growth: 0.06,
    gamma: 2.2,
    phase: 0.25,
    exposure: 0.9,
    mask: 0,
    triads: 640,
    input: 'drive',
    bypass: false,
};

export const vgaRanges: Readonly<Record<VgaNumericKey, readonly [number, number]>> = {
    horizontal: [0.2, 0.8],
    beam: [0.18, 0.55],
    growth: [0, 0.15],
    gamma: [1.8, 2.6],
    phase: [-0.5, 0.5],
    exposure: [0.5, 1.2],
    mask: [0, 0.35],
    triads: [320, 960],
};

const clampRange = (value: unknown, [min, max]: readonly [number, number], fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

export function sanitizeVga(input?: Partial<Record<keyof VgaSettings, unknown>> | null): VgaSettings {
    return {
        horizontal: clampRange(input?.horizontal, vgaRanges.horizontal, vgaDefaults.horizontal),
        beam: clampRange(input?.beam, vgaRanges.beam, vgaDefaults.beam),
        growth: clampRange(input?.growth, vgaRanges.growth, vgaDefaults.growth),
        gamma: clampRange(input?.gamma, vgaRanges.gamma, vgaDefaults.gamma),
        phase: clampRange(input?.phase, vgaRanges.phase, vgaDefaults.phase),
        exposure: clampRange(input?.exposure, vgaRanges.exposure, vgaDefaults.exposure),
        mask: clampRange(input?.mask, vgaRanges.mask, vgaDefaults.mask),
        triads: clampRange(input?.triads, vgaRanges.triads, vgaDefaults.triads),
        input: input?.input === 'srgb' ? 'srgb' : 'drive',
        bypass: input?.bypass === true,
    };
}

export function maskVisibility(width: number, triads: number): number {
    const density = width / triads;
    const t = Math.max(0, Math.min(1, (density - 3) / 3));
    return t * t * (3 - 2 * t);
}
