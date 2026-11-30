export {
    sanitizeVgaSettings as sanitizeVga,
    vgaDefaults,
    vgaRanges,
    type VgaNumericKey,
    type VgaSettings,
} from '../../state/preferences-store.ts';

export function maskVisibility(width: number, triads: number): number {
    const density = width / triads;
    const t = Math.max(0, Math.min(1, (density - 3) / 3));
    return t * t * (3 - 2 * t);
}
