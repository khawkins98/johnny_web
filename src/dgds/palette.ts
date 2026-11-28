export interface PaletteColor {
    readonly index?: number;
    readonly a: number;
    readonly r: number;
    readonly g: number;
    readonly b: number;
}

// Default 16-color DGDS palette used until authored PAL switching is complete.
export const PALETTE: readonly PaletteColor[] = [
    { a: 0, r: 168, g: 0, b: 168 },
    { a: 255, r: 0, g: 0, b: 168 },
    { a: 255, r: 0, g: 168, b: 0 },
    { a: 255, r: 0, g: 168, b: 168 },
    { a: 255, r: 168, g: 0, b: 0 },
    { a: 255, r: 0, g: 0, b: 0 },
    { a: 255, r: 168, g: 168, b: 0 },
    { a: 255, r: 212, g: 212, b: 212 },
    { a: 255, r: 128, g: 128, b: 128 },
    { a: 255, r: 0, g: 0, b: 255 },
    { a: 255, r: 0, g: 255, b: 0 },
    { a: 255, r: 0, g: 255, b: 255 },
    { a: 255, r: 255, g: 0, b: 0 },
    { a: 255, r: 255, g: 0, b: 255 },
    { a: 255, r: 255, g: 255, b: 0 },
    { a: 255, r: 255, g: 255, b: 255 },
];

export const INDEXED_PALETTE_COLORS: readonly PaletteColor[] = Object.freeze(
    PALETTE.map((c, index) => Object.freeze({ index, a: c.a, r: c.r, g: c.g, b: c.b })),
);

export const OPAQUE_INDEXED_PALETTE_COLORS: readonly PaletteColor[] = Object.freeze([
    Object.freeze({ index: 0, a: 255, r: PALETTE[0]!.r, g: PALETTE[0]!.g, b: PALETTE[0]!.b }),
    ...INDEXED_PALETTE_COLORS.slice(1),
]);
