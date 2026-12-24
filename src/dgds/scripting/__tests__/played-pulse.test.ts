import { expect, it } from 'vitest';
import { DgdsRuntime } from '../runtime.ts';
import { createSoftwareSurface } from '../surface.ts';
import { createTimingCompatibility } from '../timing-compatibility.ts';
import { DGDS_TICK_MS } from '../timing.ts';
const op = (opcode: number, ...params: number[]) => ({ opcode, params });
it('IF_PLAYED fires its successor once, not on every tick', () => {
    const ttm = {
        name: 'T.TTM',
        tags: [],
        scenes: [
            { tagId: 0, script: [] },
            { tagId: 42, script: [op(0x0110), op(0x0ff0)] },
            { tagId: 43, script: [op(0xc050, 7), op(0x0110), op(0x0ff0)] },
        ],
    };
    const script = [
        op(0x1330, 1, 42),
        op(0x2005, 1, 42, 0, 1),
        op(0x1510),
        op(0x1350, 1, 42),
        op(0x2005, 1, 43, 0, 1),
        op(0x1510),
        op(0xffff),
    ];
    const runtime = new DgdsRuntime({
        type: 'ADS',
        adsSceneTag: 1,
        singleAdsScene: true,
        backgroundId: 0,
        random: () => 0,
        wmTimerMs: DGDS_TICK_MS,
        timingCompatibility: createTimingCompatibility(),
        surfaceFactory: createSoftwareSurface,
        resourceProvider: { resolve: () => ttm },
        data: { name: 't', resources: [{ id: 1, name: 'T.TTM' }], scenes: [{ tagId: { id: 1 }, script }] },
    } as never);
    let samples = 0;
    for (let i = 0; i < 30; i++) samples += runtime.tick(DGDS_TICK_MS).audioOperations.length;
    expect(samples).toBe(1);
});
