import { describe, expect, it, vi } from 'vitest';
import { createAudioManager, type AudioBufferSourceLike, type AudioContextLike } from '../browser-audio-manager.ts';

const buildTwoSampleArchive = (): ArrayBuffer => {
    const buf = new ArrayBuffer(64);
    const view = new DataView(buf);
    // Sample 0 at offset 0: chunkSize = 8 (total 16 bytes)
    view.setInt32(4, 8, true);
    // Sample 1 at offset 32: chunkSize = 8 (total 16 bytes)
    view.setInt32(36, 8, true);
    return buf;
};

describe('createAudioManager concurrent load safety', () => {
    it('sets the effects volume at once rather than a second into playback', () => {
        const setValueAtTime = vi.fn();
        const context = {
            currentTime: 10,
            state: 'running',
            destination: {},
            createGain: () => ({ gain: { setValueAtTime }, connect: vi.fn() }),
            createBiquadFilter: () => ({ type: 'allpass', connect: vi.fn() }),
        } as unknown as AudioContextLike;
        const sfx = createAudioManager({
            sampleCatalog: { archive: 'SCRANTIC.SCR', sampleOffsets: [] },
            context,
        }).getSoundFxSource();
        sfx.connect(null);
        expect(setValueAtTime).toHaveBeenLastCalledWith(sfx.volume, 10);
    });

    it('ignores stale async decodeAudioData completion when a newer load() replaced source.bufferSource', () => {
        type MockedSource = AudioBufferSourceLike & {
            connect: ReturnType<typeof vi.fn<(destination: unknown) => void>>;
        };
        const createdSources: MockedSource[] = [];
        const pendingDecodes: Array<(decoded: AudioBuffer) => void> = [];

        const context: AudioContextLike = {
            currentTime: 0,
            state: 'running',
            destination: {},
            createGain: () => ({
                gain: { setValueAtTime: vi.fn() },
                connect: vi.fn(),
            }),
            createBiquadFilter: () => ({
                type: 'allpass',
                connect: vi.fn(),
            }),
            createBufferSource: () => {
                const node: MockedSource = {
                    buffer: null,
                    onended: null,
                    start: vi.fn(),
                    stop: vi.fn(),
                    connect: vi.fn<(destination: unknown) => void>(),
                };
                createdSources.push(node);
                return node;
            },
            decodeAudioData: (_data, onSuccess) => {
                pendingDecodes.push(onSuccess);
                return Promise.resolve({} as AudioBuffer);
            },
        };

        const manager = createAudioManager({
            sampleCatalog: { archive: 'SCRANTIC.SCR', sampleOffsets: [0, 32] },
            archiveBuffer: buildTwoSampleArchive(),
            context,
        });
        const sfx = manager.getSoundFxSource();

        const cb1 = vi.fn(() => sfx.play());
        const cb2 = vi.fn(() => sfx.play());
        sfx.load(0, cb1);
        sfx.load(1, cb2);

        expect(createdSources).toHaveLength(2);
        expect(pendingDecodes).toHaveLength(2);

        // Resolve load(0) AFTER load(1) has replaced source.bufferSource -> must NOT connect/play bufferSource #2
        const buf0 = { duration: 1 } as AudioBuffer;
        pendingDecodes[0]!(buf0);
        expect(cb1).not.toHaveBeenCalled();
        expect(createdSources[1]!.connect).not.toHaveBeenCalled();
        expect(createdSources[1]!.start).not.toHaveBeenCalled();

        // Resolve load(1) -> connects bufferSource #2 and invokes cb2
        const buf1 = { duration: 2 } as AudioBuffer;
        pendingDecodes[1]!(buf1);
        expect(createdSources[1]!.buffer).toBe(buf1);
        expect(createdSources[1]!.connect).toHaveBeenCalledOnce();
        expect(cb2).toHaveBeenCalledOnce();
        expect(createdSources[1]!.start).toHaveBeenCalledOnce();

        // Subsequent load(0) uses cached buf0 synchronously
        const cb3 = vi.fn();
        sfx.load(0, cb3);
        expect(createdSources[2]!.buffer).toBe(buf0);
        expect(createdSources[2]!.connect).toHaveBeenCalledOnce();
        expect(cb3).toHaveBeenCalledOnce();
    });

    it('sets buffer and plays when concurrent load() targets the same sample index', () => {
        const createdSources: AudioBufferSourceLike[] = [];
        const pendingDecodes: Array<(decoded: AudioBuffer) => void> = [];

        const context: AudioContextLike = {
            currentTime: 0,
            state: 'running',
            destination: {},
            createGain: () => ({ gain: { setValueAtTime: vi.fn() }, connect: vi.fn() }),
            createBiquadFilter: () => ({ type: 'allpass', connect: vi.fn() }),
            createBufferSource: () => {
                const node: AudioBufferSourceLike = {
                    buffer: null,
                    onended: null,
                    start: vi.fn(),
                    stop: vi.fn(),
                    connect: vi.fn(),
                };
                createdSources.push(node);
                return node;
            },
            decodeAudioData: (_data, onSuccess) => {
                pendingDecodes.push(onSuccess);
                return Promise.resolve({} as AudioBuffer);
            },
        };

        const manager = createAudioManager({
            sampleCatalog: { archive: 'SCRANTIC.SCR', sampleOffsets: [0] },
            archiveBuffer: buildTwoSampleArchive(),
            context,
        });
        const sfx = manager.getSoundFxSource();

        const cb1 = vi.fn();
        const cb2 = vi.fn();
        sfx.load(0, cb1);
        sfx.load(0, cb2);

        const decoded = { duration: 1.5 } as AudioBuffer;
        pendingDecodes[0]!(decoded);
        expect(cb1).not.toHaveBeenCalled();

        pendingDecodes[1]!(decoded);
        expect(createdSources[1]!.buffer).toBe(decoded);
        expect(cb2).toHaveBeenCalledOnce();
    });

    it('drops in-flight audio decode after stopAll() without starting playback later', () => {
        type MockedSource = AudioBufferSourceLike & {
            connect: ReturnType<typeof vi.fn<(destination: unknown) => void>>;
        };
        const createdSources: MockedSource[] = [];
        const pendingDecodes: Array<(decoded: AudioBuffer) => void> = [];

        const context: AudioContextLike = {
            currentTime: 0,
            state: 'running',
            destination: {},
            createGain: () => ({ gain: { setValueAtTime: vi.fn() }, connect: vi.fn() }),
            createBiquadFilter: () => ({ type: 'allpass', connect: vi.fn() }),
            createBufferSource: () => {
                const node: MockedSource = {
                    buffer: null,
                    onended: null,
                    start: vi.fn(),
                    stop: vi.fn(),
                    connect: vi.fn<(destination: unknown) => void>(),
                };
                createdSources.push(node);
                return node;
            },
            decodeAudioData: (_data, onSuccess) => {
                pendingDecodes.push(onSuccess);
                return Promise.resolve({} as AudioBuffer);
            },
        };

        const manager = createAudioManager({
            sampleCatalog: { archive: 'SCRANTIC.SCR', sampleOffsets: [0] },
            archiveBuffer: buildTwoSampleArchive(),
            context,
        });
        const sfx = manager.getSoundFxSource();

        const cb1 = vi.fn(() => sfx.play());
        sfx.load(0, cb1);
        manager.stopAll();
        expect(sfx.isPlaying).toBe(false);

        const decoded = { duration: 1.5 } as AudioBuffer;
        pendingDecodes[0]!(decoded);
        expect(cb1).not.toHaveBeenCalled();
        expect(createdSources[0]!.connect).not.toHaveBeenCalled();
        expect(createdSources[0]!.start).not.toHaveBeenCalled();
        expect(sfx.isPlaying).toBe(false);

        // An explicit later load reuses the decoded cache entry cleanly.
        const cb2 = vi.fn(() => sfx.play());
        sfx.load(0, cb2);
        expect(cb2).toHaveBeenCalledOnce();
        expect(createdSources[1]!.connect).toHaveBeenCalledOnce();
        expect(createdSources[1]!.start).toHaveBeenCalledOnce();
    });

    it('dispose() cancels in-flight decodes, ignores later loads, and closes only an owned AudioContext', async () => {
        const pendingDecodes: Array<(decoded: AudioBuffer) => void> = [];
        const injectedClose = vi.fn(async () => {});
        const injectedContext: AudioContextLike = {
            currentTime: 0,
            state: 'running',
            destination: {},
            createGain: () => ({ gain: { setValueAtTime: vi.fn() }, connect: vi.fn() }),
            createBiquadFilter: () => ({ type: 'allpass', connect: vi.fn() }),
            createBufferSource: () => ({
                buffer: null,
                onended: null,
                start: vi.fn(),
                stop: vi.fn(),
                connect: vi.fn(),
            }),
            decodeAudioData: (_data, onSuccess) => {
                pendingDecodes.push(onSuccess);
                return Promise.resolve({} as AudioBuffer);
            },
            close: injectedClose,
        };

        const injectedManager = createAudioManager({
            sampleCatalog: { archive: 'SCRANTIC.SCR', sampleOffsets: [0] },
            archiveBuffer: buildTwoSampleArchive(),
            context: injectedContext,
        });
        const injectedSfx = injectedManager.getSoundFxSource();
        const lateCb = vi.fn();
        injectedSfx.load(0, lateCb);
        await injectedManager.dispose?.();
        expect(injectedClose).not.toHaveBeenCalled();

        pendingDecodes[0]!({ duration: 1 } as AudioBuffer);
        expect(lateCb).not.toHaveBeenCalled();
        injectedSfx.load(0, lateCb);
        expect(lateCb).not.toHaveBeenCalled();

        // Owned context constructed via window.AudioContext MUST be closed once on dispose()
        const ownedClose = vi.fn(async () => {});
        class FakeOwnedAudioContext {
            currentTime = 0;
            state = 'running';
            destination = {};
            createGain = () => ({ gain: { setValueAtTime: vi.fn() }, connect: vi.fn() });
            createBiquadFilter = () => ({ type: 'allpass', connect: vi.fn() });
            close = ownedClose;
        }
        vi.stubGlobal('window', { AudioContext: FakeOwnedAudioContext });
        try {
            const ownedManager = createAudioManager({
                sampleCatalog: { archive: 'SCRANTIC.SCR', sampleOffsets: [-1] },
            });
            await ownedManager.dispose?.();
            await ownedManager.dispose?.();
            expect(ownedClose).toHaveBeenCalledOnce();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
