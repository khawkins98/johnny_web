/**
 * Fold the planned records' layout words into the binary's 30c0 (FUN_1010_1c41,
 * 1010:1c41), in the binary's order: the ending first, then the rest of the batch.
 * A 0x20 record sets 1, a 0x10 record sets 2 (replacing earlier quadrant bits);
 * bits 1/2/4/8 OR in 0x04/0x08/0x10/0x20. Returns 0 when no record carries a word.
 */
export const accumulateIslandLayout = (scenes: readonly { flagsD?: number }[]): number => {
    let bits: number | null = null;
    for (const { flagsD = 0 } of scenes) {
        if ((flagsD & 0x3f) === 0) continue;
        if (bits === null) bits = 0;
        if (flagsD & 0x20) bits = 1;
        else if (flagsD & 0x10) bits = 2;
        if (flagsD & 0x01) bits |= 0x04;
        if (flagsD & 0x02) bits |= 0x08;
        if (flagsD & 0x04) bits |= 0x10;
        if (flagsD & 0x08) bits |= 0x20;
    }
    return bits ?? 0;
};

/**
 * The picker's layout compatibility test (FUN_1018_0edb, 1018:0edb): a candidate's
 * +0xd word is refused when it conflicts with the batch's 30c0 so far. Fixed layout
 * 2 conflicts with layout 1 or a right quadrant (0x2a); layout 1 with layout 2 or a
 * left quadrant (0x15); a quadrant bit conflicts with the opposite column unless its
 * row-mate is set, and with the opposite row unless its column-mate is set.
 */
export const isLayoutCompatible = (flagsD: number, bits: number): boolean => {
    if (!bits) return true;
    if (flagsD & 0x20 && bits & 0x2a) return false;
    if (flagsD & 0x10 && bits & 0x15) return false;
    if (flagsD & 0x01 && ((!(flagsD & 0x02) && bits & 0x2a) || (!(flagsD & 0x04) && bits & 0x30))) return false;
    if (flagsD & 0x02 && ((!(flagsD & 0x01) && bits & 0x15) || (!(flagsD & 0x08) && bits & 0x30))) return false;
    if (flagsD & 0x04 && ((!(flagsD & 0x08) && bits & 0x2a) || (!(flagsD & 0x01) && bits & 0x0c))) return false;
    if (flagsD & 0x08 && ((!(flagsD & 0x04) && bits & 0x15) || (!(flagsD & 0x02) && bits & 0x0c))) return false;
    return true;
};

// Island layer 0 top-left for each world origin: the bake draws it at
// 30c6 + 0x121, 30c4 + 0x117, so titleState (= 30c6/30c4) is origin - (289, 279).
const ISLAND_LAYER0 = Object.freeze({ x: 0x121, y: 0x117 });
const FIXED_LAYOUTS = Object.freeze({
    layout1: Object.freeze({ x: 0x121, y: 299 }),
    layout2: Object.freeze({ x: 0x11, y: 0x135 }),
});
// Random bands (FUN_1010_1b00): x/y minimum and range, by 30c2 (low tide).
const ISLAND_BANDS = Object.freeze({
    high: Object.freeze({ x: 0x43, width: 0xe2, y: 0xff, height: 0x81 }),
    low: Object.freeze({ x: 0xa8, width: 0x6f, y: 0xff, height: 0x3b }),
});

/**
 * Resolve the island world origin (titleState x/y) from the accumulated layout
 * word, the tide, and a `draw(divisor, site)` random source (FUN_1010_1b00,
 * 1010:1b00). 30c0 & 2 is fixed layout 1 (289/299), 30c0 & 1 fixed layout 2
 * (17/309); otherwise x = xmin + rand % width, y = ymin + rand % height in the
 * tide's band, with the quadrant bits halving a range (unless a whole row or
 * column is allowed) and offsetting it for the right/bottom quadrants.
 */
export const resolveIslandOrigin = (
    layoutBits: number,
    lowTide: boolean,
    draw: (divisor: number, site: string) => number,
): { x: number; y: number } => {
    const fixed = layoutBits & 2 ? FIXED_LAYOUTS.layout1 : layoutBits & 1 ? FIXED_LAYOUTS.layout2 : null;
    if (fixed) return { x: fixed.x - ISLAND_LAYER0.x, y: fixed.y - ISLAND_LAYER0.y };
    const band = lowTide ? ISLAND_BANDS.low : ISLAND_BANDS.high;
    let { x, y, width, height }: { x: number; y: number; width: number; height: number } = band;
    const bits = layoutBits & 0x3c;
    if (bits !== 0) {
        const halfWidth = Math.floor(width / 2);
        const halfHeight = Math.floor(height / 2);
        if (bits === 0x10 || bits === 0x20 || bits === 0x30) y += halfHeight;
        if (!((bits & 0x04 && bits & 0x10) || (bits & 0x08 && bits & 0x20))) height = halfHeight;
        if (bits === 0x08 || bits === 0x20 || bits === 0x28) x += halfWidth;
        if (!((bits & 0x04 && bits & 0x08) || (bits & 0x10 && bits & 0x20))) width = halfWidth;
    }
    const originX = x + (width > 0 ? draw(width, 'island-x') : 0);
    const originY = y + (height > 0 ? draw(height, 'island-y') : 0);
    return { x: originX - ISLAND_LAYER0.x, y: originY - ISLAND_LAYER0.y };
};
