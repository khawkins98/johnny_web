import {
    FREE_SHAPE,
    PURGE,
    UPDATE,
    SET_DELAY,
    SLOT_IMAGE,
    SET_BACKGROUND,
    GOTO,
    SET_COLORS,
    SET_FRAME1,
    SET_TIMER,
    SET_CLIP_REGION,
    STORE_AREA,
    SAVE_IMAGE_REGION,
    GET_REGION,
    PUT_REGION,
    DRAW_LINE,
    DRAW_RECT,
    DRAW_BUBBLE,
    DRAW_SPRITE,
    DRAW_SPRITE_FLIP,
    DRAW_GETPUT,
    PLAY_SAMPLE,
    LOAD_SCREEN,
    LOAD_IMAGE,
} from './ttm-opcodes.ts';
import type { TtmOpcodeState } from './ttm-opcodes.ts';

type TtmOpcodeCallback = (state: TtmOpcodeState, ...params: Array<number | string>) => void;

interface TtmDispatchEntry {
    readonly opcode: number;
    readonly callback: TtmOpcodeCallback;
}

const noop: TtmOpcodeCallback = () => {};

const entry = <TArgs extends Array<number | string>>(
    opcode: number,
    callback: (state: TtmOpcodeState, ...args: TArgs) => void,
): TtmDispatchEntry => ({
    opcode,
    callback: callback as TtmOpcodeCallback,
});

export const TTMDispatch: readonly TtmDispatchEntry[] = [
    entry(0x0020, noop), // SAVE_BACKGROUND
    entry(0x0080, FREE_SHAPE),
    entry(0x0110, PURGE),
    entry(0x0ff0, UPDATE),
    entry(0x1020, SET_DELAY),
    entry(0x1050, SLOT_IMAGE),
    entry(0x1060, noop), // SLOT_PALETTE
    entry(0x1100, noop), // TTM_UNKNOWN_0
    entry(0x1110, noop), // SET_SCENE
    entry(0x1120, SET_BACKGROUND),
    entry(0x1200, GOTO),
    entry(0x2000, SET_COLORS),
    entry(0x2010, SET_FRAME1),
    entry(0x2020, SET_TIMER),
    entry(0x4000, SET_CLIP_REGION),
    entry(0x4110, noop), // FADE_OUT
    entry(0x4120, noop), // FADE_IN
    entry(0x4200, STORE_AREA),
    entry(0x4210, SAVE_IMAGE_REGION),
    entry(0xa000, noop), // TTM_UNKNOWN_4
    entry(0xa050, GET_REGION),
    entry(0xa060, PUT_REGION),
    entry(0xa0a0, DRAW_LINE),
    entry(0xa100, DRAW_RECT),
    entry(0xa400, DRAW_BUBBLE),
    entry(0xa500, DRAW_SPRITE),
    entry(0xa510, noop), // DRAW_SPRITE1
    entry(0xa520, DRAW_SPRITE_FLIP),
    entry(0xa530, noop), // DRAW_SPRITE3
    entry(0xa600, DRAW_GETPUT),
    entry(0xb600, noop), // DRAW_SCREEN
    entry(0xc020, noop), // LOAD_SAMPLE
    entry(0xc030, noop), // SELECT_SAMPLE
    entry(0xc040, noop), // DESELECT_SAMPLE
    entry(0xc050, PLAY_SAMPLE),
    entry(0xc060, noop), // STOP_SAMPLE
    entry(0xf010, LOAD_SCREEN),
    entry(0xf020, LOAD_IMAGE),
    entry(0xf050, noop), // LOAD_PALETTE
];
