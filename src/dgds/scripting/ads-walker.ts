/**
 * ads-walker.ts — the original's per-tick ADS interpreter.
 */
import { isTtmFinished, isTtmRunning } from './ttm-run-state.ts';
import { addSceneNode, findSceneNode, resetSceneNode, stopSceneNode } from './ads-scene-changes.ts';
import { moveSequenceToBack } from './ttm-sequence-order.ts';
import { verboseLog } from './scripting-log.ts';
import type { AdsCommand, LoadedAdsResource } from '../resources/ads.ts';
import type { DgdsRuntimeState } from './runtime.ts';

/** Per-tag flag word (tag record +0x12). */
export const TagFlag = Object.freeze({
    IDLE: 0,
    ACTIVE: 1,
    ENDED: 2,
    START: 3,
    WOKEN: 4,
} as const);

export type TagFlagValue = (typeof TagFlag)[keyof typeof TagFlag];

export interface AdsProgramTag {
    index: number;
    id: number | undefined;
    script: readonly AdsCommand[];
    flag: TagFlagValue;
    resumeIp: number;
    whileCount: number;
}

export interface AdsProgram {
    tags: AdsProgramTag[];
}

interface WalkContext {
    state: DgdsRuntimeState;
    program: AdsProgram;
    tag: AdsProgramTag;
    stop: boolean;
}

const END = 0xffff;
const END_BRANCH = 0x1510;
const END_WHILE = 0x1520;
const ELSE_MARK = 0x1500;
const RANDOM_END = 0x30ff;
const RANDOM_WEIGHT = 0x3020;
const AND = 0x1420;
const OR = 0x1430;

const IF_OPS = new Set([
    0x1310, 0x1320, 0x1330, 0x1340, 0x1350, 0x1360, 0x1370, 0x1380, 0x1390, 0x13a0, 0x13a1, 0x13b0, 0x13b1, 0x13c0,
    0x13c1,
]);
const WHILE_OPS = new Set([0x1010, 0x1020, 0x1030, 0x1040, 0x1050, 0x1060, 0x1070, 0x1080]);

const tagIdOf = (scene: { tagId?: number | { id?: number } | null }): number | undefined =>
    typeof scene.tagId === 'object' ? scene.tagId?.id : (scene.tagId ?? undefined);

export const createAdsProgram = (data: Pick<LoadedAdsResource, 'scenes'> | null | undefined): AdsProgram => ({
    tags: (data?.scenes || []).map((scene, index) => ({
        index,
        id: tagIdOf(scene),
        script: (scene.script || []).filter((op) => op.opcode !== 0xfff0),
        flag: TagFlag.IDLE,
        resumeIp: -1,
        whileCount: 0,
    })),
});

export const resetAdsProgram = (program: AdsProgram, startIndex: number): void => {
    for (const tag of program.tags) {
        tag.flag = TagFlag.IDLE;
        tag.resumeIp = -1;
        tag.whileCount = 0;
    }
    const startTag = program.tags[startIndex];
    if (startTag) startTag.flag = TagFlag.START;
};

export const isAdsTagEnded = (tag: Pick<AdsProgramTag, 'flag'> | null | undefined): boolean =>
    tag != null && tag.flag !== TagFlag.ACTIVE && tag.flag !== TagFlag.WOKEN;

const findTag = (program: AdsProgram, id: number | undefined): AdsProgramTag | undefined =>
    program.tags.find((tag) => tag.id === id);

const weightOf = (op: AdsCommand): number => {
    const params = op.params || [];
    let weight: number | undefined;
    if (op.opcode === 0x2000 || op.opcode === 0x2005) weight = params[3];
    else if (op.opcode === RANDOM_WEIGHT) weight = params[0];
    else weight = params[2];
    return weight !== undefined && Number.isFinite(weight) ? weight : 0;
};

export const drawRandomPick = (state: Pick<DgdsRuntimeState, 'faithfulPick' | 'random'>, total: number): number => {
    if (typeof state.faithfulPick === 'function') return state.faithfulPick(total);
    if (typeof state.random !== 'function') {
        throw new TypeError('ADS runtime requires an injected random source');
    }
    return Math.floor(state.random() * total) + 1;
};

export const skipBlock = (script: readonly AdsCommand[], ip: number): number => {
    let p = ip;
    while (p < script.length) {
        const code = script[p]?.opcode;
        if (code === undefined || code === END) return -1;
        if (code === END_BRANCH || code === ELSE_MARK) return p;
        if (IF_OPS.has(code)) {
            p = skipChain(script, p);
            if (p < 0) return -1;
            const close = skipBlock(script, p);
            if (close < 0) return -1;
            p = close + 1;
            continue;
        }
        p += 1;
    }
    return -1;
};

const skipChain = (script: readonly AdsCommand[], ip: number): number => {
    let p = ip + 1;
    while (p < script.length && (script[p]?.opcode === AND || script[p]?.opcode === OR)) p += 2;
    return p <= script.length ? p : -1;
};

const skipToEndWhile = (script: readonly AdsCommand[], ip: number): number => {
    for (let p = ip; p < script.length; p++) {
        const code = script[p]?.opcode;
        if (code === undefined || code === END) return -1;
        if (code === END_WHILE) return p;
    }
    return -1;
};

const evalCondition = (ctx: WalkContext, op: AdsCommand): boolean => {
    const { state } = ctx;
    const params = op.params || [];
    const slot = params[0] ?? 0;
    const tag = params[1] ?? 0;
    switch (op.opcode) {
        case 0x1330:
            return !state.adsAdded?.has(`${slot}:${tag}`);
        case 0x1340:
            return Boolean(state.adsAdded?.has(`${slot}:${tag}`));
        case 0x1350:
        case 0x1050: {
            const scene = findSceneNode(state, slot, tag);
            return scene !== undefined && isTtmFinished(scene) && scene.playedPulse === true;
        }
        case 0x1360:
        case 0x1060: {
            const scene = findSceneNode(state, slot, tag);
            return scene === undefined || !isTtmRunning(scene);
        }
        case 0x1370:
        case 0x1070: {
            const scene = findSceneNode(state, slot, tag);
            return scene !== undefined && isTtmRunning(scene);
        }
        case 0x1310:
        case 0x1010:
            return false;
        case 0x1320:
        case 0x1020:
            return true;
        case 0x1080:
            return ctx.tag.whileCount <= slot;
        default:
            verboseLog(`ADS: unmodelled condition 0x${op.opcode.toString(16)} evaluates false`);
            return false;
    }
};

export const evalChain = (ctx: WalkContext, ip: number): { value: boolean; next: number } => {
    const { script } = ctx.tag;
    let result = false;
    let sticky = false;
    let p = ip;
    for (;;) {
        const op = script[p];
        if (!op) return { value: false, next: -1 };
        result = evalCondition(ctx, op);
        p += 1;
        let evaluateNext = false;
        while (!evaluateNext) {
            const token = script[p]?.opcode;
            if (token === undefined) return { value: false, next: -1 };
            if (token !== AND && token !== OR) return { value: result || sticky, next: p };
            if (result) {
                if (token === OR) {
                    sticky = true;
                    p += 2;
                } else {
                    result = false;
                    p += 1;
                    evaluateNext = true;
                }
            } else if (token === OR) {
                p += 1;
                evaluateNext = true;
            } else {
                p += 2;
            }
        }
    }
};

const execRandom = (ctx: WalkContext, ip: number): number => {
    const { script } = ctx.tag;
    let total = 0;
    let q = ip;
    while (q < script.length && script[q]?.opcode !== RANDOM_END) {
        total += weightOf(script[q]!);
        q += 1;
    }
    if (q >= script.length) return -1;
    const end = q + 1;
    if (total <= 0) return end;
    let roll = drawRandomPick(ctx.state, total);
    let pick = ip;
    for (;;) {
        const op = script[pick];
        if (!op) break;
        roll -= weightOf(op);
        if (roll < 1 || pick + 1 >= q) break;
        pick += 1;
    }
    if (script[pick]?.opcode !== RANDOM_WEIGHT) exec(ctx, pick);
    return end;
};

const execFadeOut = (ctx: WalkContext, ip: number): number => {
    const { program, tag, state } = ctx;
    const arg = tag.script[ip]?.params?.[0];
    const target = arg === -1 || arg === undefined ? tag : findTag(program, arg);
    if (target) target.flag = TagFlag.ENDED;
    if (!state.hostManagedTransitions && !state.fadingOut) {
        state.fadingOut = true;
        state.fadeOpacity = 0;
    }
    return target === tag ? -1 : ip + 1;
};

const exec = (ctx: WalkContext, ip: number): number => {
    const { state, program, tag } = ctx;
    const { script } = tag;
    const op = script[ip];
    if (!op) return -1;
    const code = op.opcode;
    const params = op.params || [];

    if (IF_OPS.has(code)) {
        const { value, next } = evalChain(ctx, ip);
        if (next < 0) return -1;
        const close = value ? walk(ctx, next) : skipBlock(script, next);
        return close < 0 ? -1 : close + 1;
    }
    if (WHILE_OPS.has(code)) {
        const { value, next } = evalChain(ctx, ip);
        if (next < 0) return -1;
        if (value) {
            tag.whileCount += 1;
            tag.resumeIp = ip;
            walk(ctx, next);
            return -1;
        }
        tag.whileCount = 0;
        tag.resumeIp = -1;
        const close = skipToEndWhile(script, next);
        return close < 0 ? -1 : close + 1;
    }

    switch (code) {
        case 0x0001:
        case 0x0005:
            return ip + 1;
        case AND:
        case OR:
        case RANDOM_WEIGHT:
            return -1;
        case ELSE_MARK: {
            const close = skipBlock(script, ip + 1);
            ctx.stop = true;
            return close;
        }
        case END_BRANCH:
            ctx.stop = true;
            return ip;
        case END_WHILE:
            ctx.stop = true;
            return -1;
        case 0x2000:
            addSceneNode(state, params[0] ?? 0, params[1] ?? 0, params[2] ?? 0, params[3] ?? 1, { restart: true });
            return ip + 1;
        case 0x2005:
            addSceneNode(state, params[0] ?? 0, params[1] ?? 0, params[2] ?? 0, params[3] ?? 1);
            return ip + 1;
        case 0x2010:
            stopSceneNode(state, params[0] ?? 0, params[1] ?? 0);
            return ip + 1;
        case 0x2015:
            verboseLog(`ADS: 0x2015 (hold) ${params[0]}:${params[1]} is not modelled`);
            return ip + 1;
        case 0x2020:
            resetSceneNode(state, params[0] ?? 0, params[1] ?? 0);
            return ip + 1;
        case 0x3010:
            return execRandom(ctx, ip + 1);
        case 0x4000:
            moveSequenceToBack(state.ttmSequenceOrder, params[0] ?? 0, params[1] ?? 0);
            return ip + 1;
        case 0x4010:
            return ip + 1;
        case 0xf000:
            tag.flag = TagFlag.ENDED;
            return -1;
        case 0xf010:
            return execFadeOut(ctx, ip);
        case 0xf200: {
            const target = findTag(program, params[0]);
            if (target) target.flag = TagFlag.WOKEN;
            return ip + 1;
        }
        case 0xf210: {
            const target = findTag(program, params[0]);
            if (target) target.flag = TagFlag.START;
            return ip + 1;
        }
        case END:
            return -1;
        default:
            verboseLog(`ADS: unknown opcode 0x${code.toString(16)} aborts the walk`);
            return -1;
    }
};

const walk = (ctx: WalkContext, ip: number): number => {
    const { script } = ctx.tag;
    for (;;) {
        if (ip < 0 || ip >= script.length || script[ip]?.opcode === END) return -1;
        ip = exec(ctx, ip);
        if (ctx.stop) {
            ctx.stop = false;
            return ip;
        }
        if (ip < 0) return -1;
    }
};

export const stepAdsProgram = (state: DgdsRuntimeState, program: AdsProgram): void => {
    for (const tag of program.tags) {
        if (tag.flag === TagFlag.START || tag.flag === TagFlag.WOKEN) tag.flag = TagFlag.ACTIVE;
        if (tag.flag !== TagFlag.ACTIVE) continue;
        const ctx: WalkContext = { state, program, tag, stop: false };
        walk(ctx, tag.resumeIp >= 0 ? tag.resumeIp : 0);
    }
};
