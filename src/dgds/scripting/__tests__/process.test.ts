import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TTMDispatch } from '../script-dispatch.ts';
import { runScript } from '../script-runner.ts';
import { ExecutionStatus } from '../execution-outcome.ts';
import { ADSCommandType } from '../../data/scripting.ts';
import type { TtmOpcodeState } from '../ttm-opcodes.ts';

describe('opcode dispatch tables', () => {
    it('is a non-empty array', () => {
        expect(TTMDispatch.length).toBeGreaterThan(0);
    });

    it('every entry has an opcode (number) and a callback (function)', () => {
        for (const entry of TTMDispatch) {
            expect(typeof entry.opcode).toBe('number');
            expect(typeof entry.callback).toBe('function');
        }
    });

    it('TTMDispatch: opcode 0x2010 resolves to SET_FRAME1', () => {
        const entry = TTMDispatch.find((e) => e.opcode === 0x2010);
        expect(entry).toBeDefined();
        expect(entry!.callback.name).toBe('SET_FRAME1');
    });

    it('TTMDispatch: opcode 0xF010 resolves to LOAD_SCREEN', () => {
        const entry = TTMDispatch.find((e) => e.opcode === 0xf010);
        expect(entry).toBeDefined();
        expect(entry!.callback.name).toBe('LOAD_SCREEN');
    });

    it('GOTO entry exists at opcode 0x1200 in TTMDispatch with a valid callback', () => {
        const entry = TTMDispatch.find((e) => e.opcode === 0x1200);
        expect(entry).toBeDefined();
        expect(typeof entry!.callback).toBe('function');
    });

    it('GOTO callback is named GOTO', () => {
        const entry = TTMDispatch.find((e) => e.opcode === 0x1200);
        expect(entry!.callback.name).toBe('GOTO');
    });
});

describe('opcode parameter decoding (TTM 16-bit encoding rule)', () => {
    it('lower 4 bits encode the parameter count', () => {
        const rawOpcode = 0x1021;
        expect(rawOpcode & 0x000f).toBe(1);
    });

    it('upper 12 bits (& 0xfff0) encode the canonical opcode', () => {
        const rawOpcode = 0x1021;
        expect(rawOpcode & 0xfff0).toBe(0x1020);
    });

    it('zero-param opcode: UPDATE (0x0ff0) has paramCount 0', () => {
        const rawOpcode = 0x0ff0;
        expect(rawOpcode & 0x000f).toBe(0);
        expect(rawOpcode & 0xfff0).toBe(0x0ff0);
    });

    it('four-param opcode: SET_CLIP_REGION raw 0x4004 → opcode 0x4000, paramCount 4', () => {
        const rawOpcode = 0x4004;
        expect(rawOpcode & 0x000f).toBe(4);
        expect(rawOpcode & 0xfff0).toBe(0x4000);
    });

    it('string-param sentinel: size === 15 (0xf) signals a null-terminated string follows', () => {
        const rawOpcode = 0xf01f;
        expect(rawOpcode & 0x000f).toBe(15);
        expect(rawOpcode & 0xfff0).toBe(0xf010);
    });
});

describe('GOTO handler', () => {
    it('sets gotoRestart=true so runScript restarts from 0 on the next call', () => {
        const gotoEntry = TTMDispatch.find((e) => e.opcode === 0x1200)!;
        const mockState: TtmOpcodeState = { reentry: 42, gotoRestart: false, continue: true, runs: 0 };
        gotoEntry.callback(mockState, 7);
        expect(mockState.gotoRestart).toBe(true);
        expect(mockState.reentry).toBe(42);
    });

    it('sets continue=false so execution pauses until the next frame', () => {
        const gotoEntry = TTMDispatch.find((e) => e.opcode === 0x1200)!;
        const mockState: TtmOpcodeState = { reentry: 0, gotoRestart: false, continue: true, runs: 0 };
        gotoEntry.callback(mockState, 5);
        expect(mockState.continue).toBe(false);
    });

    it('leaves loop accounting to the interpreter outcome', () => {
        const gotoEntry = TTMDispatch.find((e) => e.opcode === 0x1200)!;
        const mockState: TtmOpcodeState = { reentry: 0, gotoRestart: false, continue: true, runs: 0 };
        gotoEntry.callback(mockState, 99);
        expect(mockState.runs).toBe(0);
        expect(mockState.gotoRestart).toBe(true);
    });

    it('runScript: clears gotoRestart and resets reentry to 0 at the top of the next call', () => {
        const mockState: TtmOpcodeState = {
            reentry: 2,
            reentryNow: 2,
            jumpTo: undefined,
            gotoRestart: true,
            continue: false,
            lastCommand: false,
            runs: 1,
            played: false,
            type: 'TTM',
        };
        const script = [
            { opcode: 0x0110, params: [], line: 'PURGE' },
            { opcode: 0x9999, params: [], line: 'UNK' },
            { opcode: 0x0110, params: [], line: 'PURGE' },
        ];
        runScript(mockState, script);
        expect(mockState.gotoRestart).toBe(false);
        expect(mockState.played).toBe(true);
    });

    it('runScript: GOTO as last command does not trigger end-of-script on the same frame', () => {
        const mockState: TtmOpcodeState = {
            reentry: 0,
            reentryNow: 0,
            jumpTo: undefined,
            gotoRestart: false,
            continue: true,
            lastCommand: false,
            runs: 0,
            played: false,
            type: 'TTM',
        };
        const script = [
            { opcode: 0x0110, params: [], line: 'PURGE' },
            { opcode: 0x1200, params: [7], line: 'GOTO 7' },
        ];
        const outcome = runScript(mockState, script);
        expect(mockState.played).toBe(false);
        expect(mockState.gotoRestart).toBe(true);
        expect(mockState.runs).toBe(1);
        expect(outcome.status).toBe(ExecutionStatus.LOOPED);
    });
});

describe('runScript scene transition', () => {
    let consoleSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        consoleSpy.mockRestore();
    });

    it("does not increment currentScene on end-of-script (advancing currentScene is the runtime controller's job)", () => {
        const mockState = {
            reentry: 0,
            reentryNow: 0,
            jumpTo: undefined,
            continue: true,
            lastCommand: false,
            runs: 0,
            played: false,
            type: 'TTM',
            currentScene: 0,
        };
        const script = [{ opcode: 0x0110, params: [], line: 'PURGE' }];
        runScript(mockState, script);
        expect(mockState.currentScene).toBe(0);
        expect(mockState.played).toBe(true);
    });

    it('increments state.runs on each completed script pass', () => {
        const mockState = {
            reentry: 0,
            reentryNow: 0,
            jumpTo: undefined,
            continue: true,
            lastCommand: false,
            runs: 0,
            played: false,
            type: 'ADS',
            currentScene: 0,
        };
        const script = [{ opcode: 0x0110, params: [], line: 'PURGE' }];
        runScript(mockState, script);
        expect(mockState.runs).toBe(1);
    });

    it('returns a completed outcome immediately when script is undefined', () => {
        const mockState: TtmOpcodeState = { reentry: 0, continue: true };
        expect(runScript(mockState, undefined)).toMatchObject({
            status: ExecutionStatus.COMPLETED,
            reason: 'no-script',
        });
    });

    it('returns a completed outcome immediately when state.reentry is -1', () => {
        const mockState: TtmOpcodeState = { reentry: -1, continue: true };
        const script = [{ opcode: 0x0110, params: [], line: 'PURGE' }];
        expect(runScript(mockState, script)).toMatchObject({
            status: ExecutionStatus.COMPLETED,
            reason: 'no-script',
        });
    });

    it('completed scene (played=true) does not re-run after end-of-script fires', () => {
        const mockState: TtmOpcodeState = {
            reentry: 0,
            reentryNow: 0,
            jumpTo: undefined,
            gotoRestart: false,
            continue: true,
            lastCommand: false,
            runs: 1,
            played: true,
            type: 'TTM',
        };
        const script = [{ opcode: 0x0110, params: [], line: 'PURGE' }];
        runScript(mockState, script);
        expect(mockState.runs).toBe(2);
    });
});

describe('TTM frame timing', () => {
    const update = TTMDispatch.find((e) => e.opcode === 0x0ff0)!;
    const setDelay = TTMDispatch.find((e) => e.opcode === 0x1020)!;

    it('keeps SET_DELAY in logical DGDS ticks', () => {
        const state: TtmOpcodeState = { delay: 0 };
        setDelay.callback(state, 7);
        expect(state.delay).toBe(7);
    });

    it('emits the persistent authored delay at each UPDATE boundary', () => {
        const state: TtmOpcodeState = { continue: true, delay: 3, frameReady: false };

        update.callback(state);
        expect(state.continue).toBe(false);
        expect(state.frameBoundary).toMatchObject({
            type: 'dgds-frame-boundary',
            delayTicks: 3,
        });

        state.frameReady = true;
        update.callback(state);
        expect(state).toMatchObject({ continue: true, delay: 3, frameReady: false });

        update.callback(state);
        expect(state.frameBoundary!.delayTicks).toBe(3);
    });

    it('keeps zero-delay UPDATE faithful and leaves the browser floor to compatibility', () => {
        const state: TtmOpcodeState = { continue: true, delay: 0, frameReady: false };
        update.callback(state);
        expect(state.continue).toBe(false);
        expect(state.frameBoundary!.delayTicks).toBe(0);

        state.frameReady = true;
        update.callback(state);
        expect(state).toMatchObject({ continue: true, frameReady: false });
    });

    it('returns the authored frame boundary as a structured execution outcome', () => {
        const state: TtmOpcodeState = {
            type: 'TTM',
            sceneIdx: 5,
            tagId: 3,
            reentry: 0,
            continue: true,
            delay: 9,
            frameReady: false,
            gotoRestart: false,
            lastCommand: false,
            runs: 0,
            played: false,
        };
        const script = [{ opcode: 0x0ff0, params: [] }];

        expect(runScript(state, script)).toMatchObject({
            status: 'yielded',
            reason: 'frame-boundary',
            frameBoundary: {
                type: 'dgds-frame-boundary',
                delayTicks: 9,
            },
        });

        state.frameReady = true;
        expect(runScript(state, script)).toMatchObject({ status: 'completed' });
    });

    it('PURGE ends the sequence at its frame boundary: later ops never run', () => {
        const state: TtmOpcodeState = {
            type: 'TTM',
            reentry: 0,
            continue: true,
            delay: 4,
            frameReady: false,
            gotoRestart: false,
            lastCommand: false,
            runs: 0,
            played: false,
        };
        const script = [
            { opcode: 0x0110, params: [] },
            { opcode: 0x0ff0, params: [] },
            { opcode: 0x1020, params: [99] },
            { opcode: 0x0ff0, params: [] },
        ];
        expect(runScript(state, script)).toMatchObject({ status: 'yielded', frameBoundary: { delayTicks: 4 } });
        state.frameReady = true;
        expect(runScript(state, script)).toMatchObject({ status: 'completed', reason: 'purge' });
        expect(state).toMatchObject({
            delay: 4,
            played: true,
            runs: 1,
            reentry: 0,
            continue: true,
            endOfSequence: false,
        });
    });

    it('does not consult the browser wall clock', () => {
        const dateSpy = vi.spyOn(Date, 'now');
        const state: TtmOpcodeState = { continue: true, delay: 1, frameReady: false };
        update.callback(state);
        update.callback(state);
        expect(dateSpy).not.toHaveBeenCalled();
        dateSpy.mockRestore();
    });
});

describe('PLAY_SAMPLE tracing', () => {
    const playSample = TTMDispatch.find((e) => e.opcode === 0xc050)!;

    it('emits a logical operation without changing script scheduling state', () => {
        const record = vi.fn();
        const audioOperations: NonNullable<TtmOpcodeState['audioOperations']> = [];
        const state: TtmOpcodeState = {
            tick: 824,
            sceneIdx: 5,
            tagId: 19,
            continue: true,
            delay: 120,
            trace: { record },
            audioOperations,
        };

        playSample.callback(state, 6);

        expect(audioOperations).toEqual([
            {
                type: 'play-sample',
                tick: 824,
                sceneIdx: 5,
                tagId: 19,
                sample: 6,
            },
        ]);
        expect(record).toHaveBeenCalledWith(
            'audio-sample',
            expect.objectContaining({
                action: 'requested',
                sample: 6,
            }),
        );
        expect(state).toMatchObject({ continue: true, delay: 120 });
    });

    it('treats an omitted operation collector as non-blocking', () => {
        const state: TtmOpcodeState = {
            tick: 10,
            sceneIdx: 5,
            tagId: 19,
            continue: true,
            delay: 7,
        };

        expect(() => playSample.callback(state, 6)).not.toThrow();
        expect(state).toMatchObject({ continue: true, delay: 7 });
    });
});

describe('named resource provider opcodes', () => {
    it('LOAD_IMAGE resolves a game alias through the injected provider', () => {
        const loadImage = TTMDispatch.find((entry) => entry.opcode === 0xf020)!;
        const decoded = { name: 'FIRE1.BMP', images: [] };
        const resolve = vi.fn(() => decoded as never);
        const state: TtmOpcodeState = {
            slot: 2,
            res: [],
            game: {
                resources: {
                    aliases: { 'FLAME.BMP': 'FIRE1.BMP' },
                },
            },
            resourceProvider: { resolve },
        };

        loadImage.callback(state, 'FLAME.BMP');

        expect(resolve).toHaveBeenCalledWith('FIRE1.BMP');
        expect(state.res![2]).toBe(decoded);
    });

    it('LOAD_IMAGE leaves the current slot intact when a name is unavailable', () => {
        const loadImage = TTMDispatch.find((entry) => entry.opcode === 0xf020)!;
        const existing = { name: 'EXISTING.BMP' };
        const state: TtmOpcodeState = {
            slot: 0,
            res: [existing as never],
            resourceProvider: { resolve: () => undefined },
        };

        loadImage.callback(state, 'MISSING.BMP');

        expect(state.res![0]).toBe(existing);
    });
});

describe('SET_TIMER handler', () => {
    const entry = TTMDispatch.find((e) => e.opcode === 0x2020)!;

    it('selects a deterministic tick count with an exclusive upper bound', () => {
        const state: TtmOpcodeState = { delay: 0, random: () => 0.5 };
        entry.callback(state, 3, 5);
        expect(state.delay).toBe(4);
    });

    it('accepts reversed bounds', () => {
        const state: TtmOpcodeState = { delay: 0, random: () => 0 };
        entry.callback(state, 5, 3);
        expect(state.delay).toBe(3);
    });

    it('maps the traced raw word with one faithful modulo draw', () => {
        const calls: Array<{ range: number; site?: string }> = [];
        const state: TtmOpcodeState = {
            delay: 0,
            random: () => {
                throw new Error('fallback random used');
            },
            storyRandom: {
                modulo: (range, site) => {
                    calls.push({ range, site });
                    return 0x1f2f % range;
                },
            },
        };
        entry.callback(state, 60, 180);
        expect(state.delay).toBe(123);
        expect(calls).toEqual([{ range: 120, site: 'ttm-random-delay' }]);
    });

    it('does not draw for a zero-width defensive range', () => {
        const state: TtmOpcodeState = {
            delay: 0,
            random: () => {
                throw new Error('fallback random used');
            },
            storyRandom: {
                modulo: () => {
                    throw new Error('equal bounds consumed RNG');
                },
            },
        };
        entry.callback(state, 7, 7);
        expect(state.delay).toBe(7);
    });
});

describe('runScript — TTM script completion', () => {
    let consoleSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => {
        consoleSpy.mockRestore();
    });

    it('sets played=true and runs=1 after completing a single-command TTM script', () => {
        const mockState = {
            reentry: 0,
            reentryNow: 0,
            jumpTo: undefined,
            continue: true,
            lastCommand: false,
            runs: 0,
            played: false,
            type: 'TTM',
            currentScene: 0,
        };
        const script = [{ opcode: 0x0110, params: [], line: 'PURGE' }];
        runScript(mockState, script);
        expect(mockState.played).toBe(true);
        expect(mockState.runs).toBe(1);
    });

    it('completes scripts ending with a no-op opcode', () => {
        const mockState: TtmOpcodeState = {
            reentry: 0,
            reentryNow: 0,
            jumpTo: undefined,
            continue: true,
            lastCommand: false,
            runs: 0,
            played: false,
            type: 'TTM',
        };
        const outcome = runScript(mockState, [
            { opcode: 0x1020, params: [3] },
            { opcode: 0x4110, params: [] }, // FADE_OUT no-op
        ]);
        expect(outcome.status).toBe(ExecutionStatus.COMPLETED);
        expect(mockState.played).toBe(true);
    });

    it('emits matching draw-sprite operations with flipX=false and flipX=true', () => {
        const drawSprite = TTMDispatch.find((e) => e.opcode === 0xa500)!.callback;
        const drawSpriteFlip = TTMDispatch.find((e) => e.opcode === 0xa520)!.callback;
        const state: TtmOpcodeState = {
            res: [
                {
                    name: 'A.BMP',
                    type: 'BMP',
                    width: 10,
                    height: 8,
                    numImages: 1,
                    images: [{ width: 10, height: 8, pixels: [], buffer: new Uint8Array(0), palette: [] }],
                },
            ],
            frameOperations: [],
            layerRevision: 0,
        };
        drawSprite(state, 12, 34, 0, 0);
        drawSpriteFlip(state, 56, 78, 0, 0);
        expect(state.layerRevision).toBe(2);
        expect(state.frameOperations).toMatchObject([
            { type: 'draw-sprite', x: 12, y: 34, frame: 0, slot: 0, flipX: false },
            { type: 'draw-sprite', x: 56, y: 78, frame: 0, slot: 0, flipX: true },
        ]);
    });
});

describe('ADS WHILE boundaries', () => {
    it('decodes 0x1520 independently from the following ADD_SCENE opcode', () => {
        expect(ADSCommandType.find((entry) => entry.opcode === 0x1520)).toMatchObject({
            command: 'END_WHILE',
            paramSize: 0,
        });
        expect(ADSCommandType.find((entry) => entry.opcode === 0x2005)).toMatchObject({
            command: 'ADD_SCENE',
            paramSize: 4,
        });
        expect(ADSCommandType.find((entry) => entry.opcode === 0xf010)).toMatchObject({
            command: 'FADE_OUT',
            paramSize: 1,
        });
    });
});
