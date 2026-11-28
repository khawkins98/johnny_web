import { describe, expect, it } from 'vitest';
import { accumulateIslandLayout, isLayoutCompatible, resolveIslandOrigin } from '../island-origin.ts';

describe('island-origin', () => {
    describe('accumulateIslandLayout', () => {
        it('returns 0 for empty batches or records without flagsD layout bits', () => {
            expect(accumulateIslandLayout([])).toBe(0);
            expect(accumulateIslandLayout([{}, { flagsD: 0 }, { flagsD: 0xc0 }])).toBe(0);
        });

        it('maps 0x10 to fixed layout 1 (bit 2), 0x20 to fixed layout 2 (bit 1), and quadrants 1/2/4/8 to 0x04..0x20', () => {
            expect(accumulateIslandLayout([{ flagsD: 0x10 }])).toBe(2);
            expect(accumulateIslandLayout([{ flagsD: 0x20 }])).toBe(1);
            expect(accumulateIslandLayout([{ flagsD: 0x01 }])).toBe(0x04);
            expect(accumulateIslandLayout([{ flagsD: 0x02 }])).toBe(0x08);
            expect(accumulateIslandLayout([{ flagsD: 0x04 }])).toBe(0x10);
            expect(accumulateIslandLayout([{ flagsD: 0x08 }])).toBe(0x20);
        });

        it('resets earlier bits when a later fixed layout appears and ORs later quadrants onto fixed layouts', () => {
            expect(accumulateIslandLayout([{ flagsD: 0x20 }, { flagsD: 0x10 }])).toBe(2);
            expect(accumulateIslandLayout([{ flagsD: 0x08 }, { flagsD: 0x10 }])).toBe(2);
            expect(accumulateIslandLayout([{ flagsD: 0x10 }, { flagsD: 0x08 }])).toBe(0x22);
            expect(accumulateIslandLayout([{ flagsD: 0x01 }, { flagsD: 0x08 }])).toBe(0x24);
        });
    });

    describe('isLayoutCompatible', () => {
        it('accepts everything when bits === 0 or flagsD === 0', () => {
            for (const flagsD of [0, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x3f]) {
                expect(isLayoutCompatible(flagsD, 0)).toBe(true);
            }
            for (const bits of [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x3f]) {
                expect(isLayoutCompatible(0, bits)).toBe(true);
            }
        });

        it('enforces fixed layout 2 (0x20) vs layout 1 / right quadrants and layout 1 (0x10) vs layout 2 / left quadrants / top row', () => {
            expect(isLayoutCompatible(0x20, 0x02)).toBe(false);
            expect(isLayoutCompatible(0x20, 0x08)).toBe(false);
            expect(isLayoutCompatible(0x20, 0x20)).toBe(false);
            expect(isLayoutCompatible(0x20, 0x04)).toBe(true);
            expect(isLayoutCompatible(0x20, 0x10)).toBe(true);
            expect(isLayoutCompatible(0x20, 0x14)).toBe(true);

            expect(isLayoutCompatible(0x10, 0x01)).toBe(false);
            expect(isLayoutCompatible(0x10, 0x04)).toBe(false);
            expect(isLayoutCompatible(0x10, 0x10)).toBe(false);
            expect(isLayoutCompatible(0x10, 0x14)).toBe(false);
            expect(isLayoutCompatible(0x10, 0x0c)).toBe(false);
            expect(isLayoutCompatible(0x10, 0x08)).toBe(true);
            expect(isLayoutCompatible(0x10, 0x20)).toBe(true);
            expect(isLayoutCompatible(0x10, 0x28)).toBe(true);
        });

        it('enforces quadrant compatibility including row-mate (0x03, 0x0c) and column-mate (0x05, 0x0a) exceptions', () => {
            expect(isLayoutCompatible(0x01, 0x04)).toBe(true);
            expect(isLayoutCompatible(0x01, 0x08)).toBe(false);
            expect(isLayoutCompatible(0x01, 0x10)).toBe(false);
            expect(isLayoutCompatible(0x03, 0x08)).toBe(true);
            expect(isLayoutCompatible(0x03, 0x10)).toBe(false);
            expect(isLayoutCompatible(0x05, 0x10)).toBe(true);
            expect(isLayoutCompatible(0x05, 0x20)).toBe(false);
            expect(isLayoutCompatible(0x0a, 0x08)).toBe(true);
            expect(isLayoutCompatible(0x0a, 0x04)).toBe(false);
            expect(isLayoutCompatible(0x0c, 0x20)).toBe(true);
            expect(isLayoutCompatible(0x0c, 0x10)).toBe(true);
            expect(isLayoutCompatible(0x0c, 0x08)).toBe(false);
        });
    });

    describe('resolveIslandOrigin', () => {
        const recordDraws = (values: Record<string, number> = {}) => {
            const calls: Array<{ site: string; divisor: number }> = [];
            const draw = (divisor: number, site: string): number => {
                calls.push({ site, divisor });
                return values[site] ?? 0;
            };
            return { calls, draw };
        };

        it('returns fixed layout 1 (with precedence over bit 1) and fixed layout 2 with 0 draw calls', () => {
            const d1 = recordDraws();
            expect(resolveIslandOrigin(2, false, d1.draw)).toEqual({ x: 0, y: 20 });
            expect(resolveIslandOrigin(0x3e, true, d1.draw)).toEqual({ x: 0, y: 20 });
            expect(d1.calls).toEqual([]);

            const d2 = recordDraws();
            expect(resolveIslandOrigin(1, false, d2.draw)).toEqual({ x: -272, y: 30 });
            expect(resolveIslandOrigin(0x3d, true, d2.draw)).toEqual({ x: -272, y: 30 });
            expect(d2.calls).toEqual([]);
        });

        it('computes high-tide (226x129) and low-tide (111x59) min/max draw boundaries', () => {
            const highMin = recordDraws({ 'island-x': 0, 'island-y': 0 });
            expect(resolveIslandOrigin(0, false, highMin.draw)).toEqual({ x: 67 - 289, y: 255 - 279 });
            expect(highMin.calls).toEqual([
                { site: 'island-x', divisor: 226 },
                { site: 'island-y', divisor: 129 },
            ]);

            const highMax = recordDraws({ 'island-x': 225, 'island-y': 128 });
            expect(resolveIslandOrigin(0, false, highMax.draw)).toEqual({ x: 67 + 225 - 289, y: 255 + 128 - 279 });

            const lowMin = recordDraws({ 'island-x': 0, 'island-y': 0 });
            expect(resolveIslandOrigin(0, true, lowMin.draw)).toEqual({ x: 168 - 289, y: 255 - 279 });
            expect(lowMin.calls).toEqual([
                { site: 'island-x', divisor: 111 },
                { site: 'island-y', divisor: 59 },
            ]);

            const lowMax = recordDraws({ 'island-x': 110, 'island-y': 58 });
            expect(resolveIslandOrigin(0, true, lowMax.draw)).toEqual({ x: 168 + 110 - 289, y: 255 + 58 - 279 });
        });

        it('halves and offsets ranges for single quadrants, rows, columns, all-four, and diagonals', () => {
            const cases: Array<[number, number, number, number, number]> = [
                [0x04, 67, 255, 113, 64],
                [0x08, 67 + 113, 255, 113, 64],
                [0x10, 67, 255 + 64, 113, 64],
                [0x20, 67 + 113, 255 + 64, 113, 64],
                [0x0c, 67, 255, 226, 64],
                [0x30, 67, 255 + 64, 226, 64],
                [0x14, 67, 255, 113, 129],
                [0x28, 67 + 113, 255, 113, 129],
                [0x3c, 67, 255, 226, 129],
                [0x24, 67, 255, 113, 64],
            ];
            for (const [bits, x, y, width, height] of cases) {
                const { calls, draw } = recordDraws();
                expect(resolveIslandOrigin(bits, false, draw), `bits=0x${bits.toString(16)}`).toEqual({
                    x: x - 289,
                    y: y - 279,
                });
                expect(calls).toEqual([
                    { site: 'island-x', divisor: width },
                    { site: 'island-y', divisor: height },
                ]);
            }
        });
    });
});
