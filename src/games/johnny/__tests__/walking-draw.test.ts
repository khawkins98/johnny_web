import { expect, it, vi } from 'vitest';
import { cacheSpriteCanvas } from '../../../dgds/hosts/canvas-graphics.ts';
import { runJohnnyPose } from '../walking.ts';
const pose = async (word: number, x: number, y: number) => {
    const archiveBuffer = new ArrayBuffer(0x188ea + 488 * 6);
    const view = new DataView(archiveBuffer, 0x188ea + 103 * 6); // spot 0, heading 3
    [word, x, y].forEach((v, i) => view.setUint16(i * 2, v, true));
    const sprite = (name: string, width: number, height: number) => {
        const image = { width, height, pixels: Array(width * height).fill({ r: 1, g: 1, b: 1, a: 255 }) };
        cacheSpriteCanvas(image, { name } as unknown as HTMLCanvasElement);
        return image;
    };
    const calls: unknown[][] = [];
    const context = Object.fromEntries(
        ['clearRect', 'save', 'restore', 'translate', 'scale', 'drawImage'].map((n) => [
            n,
            vi.fn((...a: unknown[]) => void calls.push([n, ...a])),
        ]),
    );
    const johnny = sprite('johnny', 20, 40);
    const background = Array.from({ length: 20 }, () => sprite('trunk', 1, 1));
    await runJohnnyPose({
        pose: { spot: 0, heading: 3 },
        titleState: { x: 5, y: 6 },
        archiveBuffer,
        resourceProvider: {
            resolve: (n: string) => ({ images: n === 'JOHNWALK.BMP' ? [johnny] : background }),
        } as never,
        context: context as never,
        wait: async () => true,
    });
    return calls;
};
it('mirrors a flipped Johnny inside his own sprite box', async () => {
    expect(await pose(0x8001, 100, 200)).toContainEqual(['translate', 125, 206]);
});
it('draws the palm trunk over Johnny when he stands behind it', async () => {
    expect((await pose(1, 450, 200)).filter(([n]) => n === 'drawImage')).toEqual([
        ['drawImage', { name: 'johnny' }, 455, 206],
        ['drawImage', { name: 'trunk' }, 448, 154],
    ]);
});
