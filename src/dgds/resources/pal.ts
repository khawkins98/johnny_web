import { getString } from '../utils/string.ts';
import type { PaletteColor } from '../palette.ts';
import type { ResourceEntry } from '../resource.ts';

export interface LoadedPalResource {
    name: string;
    type: string;
    palette: PaletteColor[];
}

export const loadPALResourceEntry = (entry: ResourceEntry): LoadedPalResource => {
    let offset = 0;
    const type = getString(entry.data, offset, 3);
    if (type !== 'PAL') {
        throw new Error(`Invalid Type ${type}: expecting header type PAL`);
    }
    offset += 4;
    // skip unknown bytes
    offset += 4;

    const block = getString(entry.data, offset, 3);
    if (block !== 'VGA') {
        throw new Error(`Invalid Type ${block}: expecting block type VGA`);
    }
    offset += 4;

    const palette: PaletteColor[] = [];
    // read all 256 palette colors
    for (let c = 0; c < 256; c += 1) {
        const r = entry.data.getUint8(offset + 0);
        const g = entry.data.getUint8(offset + 1);
        const b = entry.data.getUint8(offset + 2);
        offset += 3;

        palette.push({
            index: c,
            a: 255,
            r: r * 4,
            g: g * 4,
            b: b * 4,
        });
    }

    return {
        name: entry.name,
        type,
        palette,
    };
};
