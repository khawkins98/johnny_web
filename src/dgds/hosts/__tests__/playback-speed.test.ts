import { afterEach, expect, it, vi } from 'vitest';
import { DGDS_TICK_MS } from '../../scripting/timing.ts';
import { browserPlayback } from '../browser-playback.ts';
import { startProcess, stopProcess } from '../browser-process.ts';
afterEach(() => {
    stopProcess();
    browserPlayback.reset();
    vi.unstubAllGlobals();
});
const ticksAtRate = (rate: number, frames: number) => {
    let frame!: (time: number) => void;
    vi.stubGlobal('requestAnimationFrame', (cb: typeof frame) => ((frame = cb), 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const context = () => ({ clearRect: vi.fn(), drawImage: vi.fn(), fillRect: vi.fn() }) as never;
    browserPlayback.setRate(rate);
    const state = startProcess({
        type: 'ADS',
        context: context(),
        mainContext: context(),
        backgroundId: 0,
        random: () => 0,
        adsSceneTag: 1,
        singleAdsScene: true,
        entries: [],
        data: {
            name: 't',
            resources: [],
            scenes: [{ tagId: { id: 1, description: '' }, script: [{ opcode: 0xffff, params: [] }] }],
        } as never,
    });
    for (let i = 0; i < frames; i++) frame(i * DGDS_TICK_MS);
    return state.tick;
};
it('starts the next gag at the chosen speed, and slow speeds still advance', () => {
    expect(ticksAtRate(2, 20)).toBe(40);
    expect(ticksAtRate(0.5, 20)).toBe(10);
});
