import { describe, expect, it } from 'vitest';
import { runScript } from '../script-runner.ts';
import { TTMDispatch } from '../script-dispatch.ts';
import type { TtmOpcodeState } from '../ttm-opcodes.ts';
import { createRecordingSurface, createSoftwareSurface } from '../surface.ts';
import type { DgdsSurface } from '../surface.ts';
import { presentSurfaceFrameOperation } from '../surface-frame-presenter.ts';
import type { FrameOperation } from '../frame-operation.ts';
import { unpack4BitImages } from '../../resources/pixel-unpack.ts';

const opcode = (value: number) => TTMDispatch.find((entry) => entry.opcode === value)!.callback;
const withPresenter = (state: Record<string, unknown>) =>
    ({
        frameOperations: [] as FrameOperation[],
        presentFrameOperation: presentSurfaceFrameOperation as never,
        ...state,
    }) as TtmOpcodeState & { frameOps?: FrameOperation[] };

const pixel = (surface: DgdsSurface, x: number, y: number) =>
    Array.from(surface.pixels!.slice((y * surface.width! + x) * 4, (y * surface.width! + x) * 4 + 4));

describe('software DGDS surface', () => {
    it('rasterizes clipped sprites and horizontal flips deterministically', () => {
        const [image] = unpack4BitImages(
            Uint8Array.of(0x01, 0x20),
            [{ width: 3, height: 1 }],
            [
                { r: 255, g: 0, b: 0, a: 255 },
                { r: 0, g: 255, b: 0, a: 255 },
                { r: 0, g: 0, b: 255, a: 255 },
            ],
        );
        const normal = createSoftwareSurface({ width: 5, height: 2 });
        const flipped = createSoftwareSurface({ width: 5, height: 2 });

        normal.drawSprite(image!, 1, 0, { clip: { x: 2, y: 0, width: 2, height: 1 } });
        flipped.drawSprite(image!, 1, 0, { flipX: true });

        expect(pixel(normal, 1, 0)).toEqual([0, 0, 0, 0]);
        expect(pixel(normal, 2, 0)).toEqual([0, 255, 0, 255]);
        expect(pixel(normal, 3, 0)).toEqual([0, 0, 255, 255]);
        expect(pixel(flipped, 1, 0)).toEqual([0, 0, 255, 255]);
        expect(pixel(flipped, 3, 0)).toEqual([255, 0, 0, 255]);
    });

    it('overwrites a GET/PUT region, including transparent saved pixels', () => {
        const destination = createSoftwareSurface({ width: 4, height: 2 });
        const source = createSoftwareSurface({ width: 4, height: 2 });
        destination.fillRect(0, 0, 4, 2, { r: 255, g: 0, b: 0, a: 255 });
        source.fillRect(2, 0, 1, 1, { r: 0, g: 0, b: 255, a: 255 });

        destination.replaceRegionFrom(source, { x: 1, y: 0, width: 2, height: 1 });

        expect(pixel(destination, 0, 0)).toEqual([255, 0, 0, 255]);
        expect(pixel(destination, 1, 0)).toEqual([0, 0, 0, 0]);
        expect(pixel(destination, 2, 0)).toEqual([0, 0, 255, 255]);
    });

    it('clears the portions of an overwritten region outside the source', () => {
        const destination = createSoftwareSurface({ width: 4, height: 3 });
        const source = createSoftwareSurface({ width: 3, height: 2 });
        destination.fillRect(0, 0, 4, 3, 'white');
        source.fillRect(0, 1, 3, 1, 'black');

        destination.replaceRegionFrom(source, { x: 1, y: 1, width: 3, height: 2 });

        expect(pixel(destination, 0, 1)).toEqual([255, 255, 255, 255]);
        expect(pixel(destination, 1, 1)).toEqual([0, 0, 0, 255]);
        expect(pixel(destination, 2, 1)).toEqual([0, 0, 0, 255]);
        expect(pixel(destination, 3, 1)).toEqual([0, 0, 0, 0]);
        expect(pixel(destination, 1, 2)).toEqual([0, 0, 0, 0]);
    });

    it('composes transparent layers without erasing lower pixels', () => {
        const destination = createSoftwareSurface({ width: 3, height: 1 });
        const source = createSoftwareSurface({ width: 3, height: 1 });
        destination.fillRect(0, 0, 3, 1, { r: 255, g: 0, b: 0, a: 255 });
        source.fillRect(1, 0, 1, 1, { r: 0, g: 255, b: 0, a: 255 });

        destination.drawSurface(source);

        expect(pixel(destination, 0, 0)).toEqual([255, 0, 0, 255]);
        expect(pixel(destination, 1, 0)).toEqual([0, 255, 0, 255]);
        expect(destination.fingerprint()).toEqual({
            hash: '91e5b0a3',
            pixels: 3,
            bounds: { x: 0, y: 0, width: 3, height: 1 },
        });
    });
});

describe('TTM drawing opcode surface contract', () => {
    it('records normal and flipped sprite commands without Canvas', () => {
        const surface = createRecordingSurface();
        const image = { width: 10, height: 20, pixels: [], buffer: [] };
        const clip = { x: 1, y: 2, width: 30, height: 40 };
        const state = withPresenter({
            surface,
            res: [{ images: [image] }],
            clip,
            scenesRes: [],
            sceneIdx: 1,
            tagId: 2,
        });

        opcode(0xa500)(state, 50, 60, 0, 0);
        opcode(0xa520)(state, 70, 80, 0, 0);

        expect(surface.commands).toEqual([
            { operation: 'drawSprite', image, x: 50, y: 60, options: { clip, flipX: false } },
            { operation: 'drawSprite', image, x: 70, y: 80, options: { clip, flipX: true } },
        ]);
        expect(state.frameOperations).toMatchObject([
            { type: 'draw-sprite', frame: 0, slot: 0, x: 50, y: 60, flipX: false },
            { type: 'draw-sprite', frame: 0, slot: 0, x: 70, y: 80, flipX: true },
        ]);
    });

    it('routes primitive drawing through the surface', () => {
        const surface = createRecordingSurface();
        const color = { r: 12, g: 34, b: 56 };
        const state = withPresenter({ surface, foregroundColor: color });

        opcode(0xa0a0)(state, 1, 2, 3, 4);
        opcode(0xa100)(state, 5, 6, 7, 8);
        opcode(0xa400)(state, 10, 20, 30, 30);

        expect(surface.commands).toEqual([
            { operation: 'drawLine', x1: 1, y1: 2, x2: 3, y2: 4, color: 'white' },
            { operation: 'fillRect', x: 5, y: 6, width: 7, height: 8, color },
            { operation: 'fillCircle', x: 25, y: 35, radius: 15, color: 'white' },
        ]);
        expect(state.frameOperations!.map((operation) => operation.type)).toEqual([
            'draw-line',
            'fill-rect',
            'fill-circle',
        ]);
    });

    it('keeps draws before DRAW_GETPUT in the same frame (MJFISH sequence 34)', () => {
        const state = withPresenter({ surface: createRecordingSurface(), continue: true });
        const script = [
            { opcode: 0xa100, params: [1, 2, 3, 4] },
            { opcode: 0x0ff0 },
            { opcode: 0xa100, params: [5, 6, 7, 8] },
            { opcode: 0xa600, params: [0] },
            { opcode: 0xa100, params: [9, 6, 7, 8] },
            { opcode: 0x0ff0 },
        ];
        runScript(state, script);
        expect(state.frameOps?.map((op) => op.x)).toEqual([1]);
        state.frameReady = true;
        runScript(state, script);
        expect(state.frameOps?.map((op) => op.x)).toEqual([5, 9]);
    });

    it('SAVE_IMAGE_REGION is a no-op on the raster; BEGIN starts a fresh frame', () => {
        const surface = createRecordingSurface();
        const state = withPresenter({ surface, saveIndex: 0 });
        state.root = state;

        opcode(0x4210)(state, 10, 20, 30, 40);

        expect(surface.commands).toEqual([]);

        opcode(0xa600)(state, 0);

        expect(surface.commands).toEqual([]);
        expect(state.frameOps).toEqual([]);
    });

    it('leaves the raster untouched when GET/PUT has no saved region', () => {
        const surface = createRecordingSurface();
        const state = withPresenter({
            surface,
            layerRevision: 0,
        });
        state.root = state;

        opcode(0xa600)(state, 0);

        expect(surface.commands).toEqual([]);
        expect(state.layerRevision).toBe(1);
    });
});

describe('surface revision counter', () => {
    it('bumps revision on each mutating op (software surface)', () => {
        const s = createSoftwareSurface();
        const r0 = s.revision;
        s.fillRect(0, 0, 4, 4, 'white');
        expect(s.revision).toBe(r0 + 1);
        s.clear();
        expect(s.revision).toBe(r0 + 2);
    });
    it('bumps revision on the recording surface too', () => {
        const s = createRecordingSurface();
        const r0 = s.revision;
        s.drawLine(0, 0, 1, 1, 'white');
        expect(s.revision).toBe(r0 + 1);
    });
});

describe('software surface restoreRegionFrom bounds', () => {
    it('shrinks occupiedBounds and matches fresh empty fingerprint after clearing saved area', () => {
        const empty = createSoftwareSurface();
        const surface = createSoftwareSurface();
        surface.fillRect(10, 10, 4, 4, 'white');
        expect(surface.bounds).toEqual({ x: 10, y: 10, width: 4, height: 4 });

        surface.restoreRegionFrom!(null, { x: 10, y: 10, width: 4, height: 4 });
        expect(surface.bounds).toBeNull();
        expect(surface.fingerprint()).toEqual(empty.fingerprint());
    });
});
