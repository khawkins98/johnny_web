/**
 * scene-flow.ts — turns one ADS gag scene's authored bytecode into a
 * human-readable flow model.
 */
import type { AdsCommand, AdsResourceRef, AdsTag } from '../resources/ads.ts';
import type { TtmTag } from '../resources/ttm.ts';

export interface SceneFlowOpLike {
    opcode: number;
    params?: readonly number[];
    line?: string | null;
}

export interface AdsSlot {
    index: number;
    chunkStart: number;
    chunkEnd: number;
}

export type SceneFlowGuardKind = 'start' | 'after' | 'while' | 'ifNotRunning';

export interface SceneFlowGuardRef {
    kind: SceneFlowGuardKind;
    slot: number;
    tag: number;
    name: string;
}

export interface SceneFlowGuard {
    kind: SceneFlowGuardKind | 'always';
    slot?: number;
    tag?: number;
    name?: string;
    combinator?: 'or' | 'and' | null;
    refs?: SceneFlowGuardRef[];
}

export interface SceneFlowActionTarget {
    slot: number;
    tag: number;
    name: string;
}

export interface SceneFlowBranchNode {
    guard: SceneFlowGuard;
    adds: SceneFlowActionTarget[];
    stops: SceneFlowActionTarget[];
    random: boolean;
    fallThrough: boolean;
}

export interface SceneFlowStep extends SceneFlowBranchNode {
    arms: SceneFlowBranchNode[];
}

export interface SceneFlowNode {
    key: string;
    name: string;
}

export interface SceneFlowModel {
    gag: { tag: number; name: string };
    steps: SceneFlowStep[];
    edges: Array<[string, string]>;
    nodes: SceneFlowNode[];
}

export interface SceneFlowOutlineStep {
    guardText: string;
    random: boolean;
    targets: string[];
    fallThrough: boolean;
}

const END_BRANCH = 0x1510;
const TERMINATORS = new Set([END_BRANCH, 0xffff, 0xfff0]);
const GUARD_OPCODES = new Set([0x1330, 0x1350, 0x1360, 0x1370]);
const IF_PLAYED_OP = 0x1350;
const IF_NOT_RUNNING_OP = 0x1360;
const IF_RUNNING_OP = 0x1370;

const segmentHasWork = (script: readonly SceneFlowOpLike[], start: number, end: number): boolean => {
    for (let i = start; i <= end; i++) {
        const op = script[i];
        if (op && !TERMINATORS.has(op.opcode)) return true;
    }
    return false;
};

const leadingGuard = (script: readonly SceneFlowOpLike[], start: number, end: number): number | null => {
    for (let i = start; i <= end; i++) {
        const op = script[i];
        if (op && GUARD_OPCODES.has(op.opcode)) return op.opcode;
    }
    return null;
};

export const buildAdsSlots = (
    script: readonly SceneFlowOpLike[],
): { script: readonly SceneFlowOpLike[]; slots: AdsSlot[] } => {
    const slots: AdsSlot[] = [];
    let start = 0;
    let bookmarking = true;
    let sawFirst = false;
    for (let i = 0; i < script.length; i++) {
        if (script[i]?.opcode !== END_BRANCH) continue;
        if (segmentHasWork(script, start, i)) {
            const guard = leadingGuard(script, start, i);
            const isEntry = !sawFirst || guard === IF_PLAYED_OP || (guard === IF_NOT_RUNNING_OP && bookmarking);
            if (isEntry || slots.length === 0) {
                slots.push({ index: slots.length, chunkStart: start, chunkEnd: i });
            } else {
                const last = slots[slots.length - 1];
                if (last) last.chunkEnd = i;
            }
            sawFirst = true;
            if (guard === IF_PLAYED_OP || guard === IF_RUNNING_OP) bookmarking = false;
        }
        start = i + 1;
    }
    return { script, slots };
};

const GUARD_KIND_BY_OPCODE_NAME: Record<string, SceneFlowGuardKind> = {
    IF_NOT_PLAYED: 'start',
    IF_PLAYED: 'after',
    IF_RUNNING: 'while',
    IF_NOT_RUNNING: 'ifNotRunning',
};

const opName = (op: SceneFlowOpLike): string => op.line?.trim().split(/\s+/)[0] ?? '';

const isGuardOp = (op: SceneFlowOpLike): boolean => opName(op) in GUARD_KIND_BY_OPCODE_NAME;
const isJoinOp = (op: SceneFlowOpLike): boolean => opName(op) === 'OR' || opName(op) === 'AND';

const guardRef = (op: SceneFlowOpLike, label: (slot: number, tag: number) => string): SceneFlowGuardRef => {
    const slot = op.params?.[0] ?? 0;
    const tag = op.params?.[1] ?? 0;
    const kind = GUARD_KIND_BY_OPCODE_NAME[opName(op)] ?? 'start';
    return { kind, slot, tag, name: label(slot, tag) };
};

const splitBranches = (script: readonly SceneFlowOpLike[]): Array<{ ops: SceneFlowOpLike[]; start: number }> => {
    const branches: Array<{ ops: SceneFlowOpLike[]; start: number }> = [];
    let current: SceneFlowOpLike[] = [];
    let start = -1;
    const flush = () => {
        if (current.some((op) => opName(op) !== 'END_IF')) branches.push({ ops: current, start });
        current = [];
        start = -1;
    };
    for (let i = 0; i < script.length; i++) {
        const op = script[i];
        if (!op) continue;
        if (opName(op) === 'END_SCENE_BRANCH') {
            flush();
        } else if (opName(op) === 'END') {
            // sentinel end-of-script marker, not part of any branch
        } else {
            if (start === -1) start = i;
            current.push(op);
        }
    }
    flush();
    return branches;
};

const parseGuardChain = (branch: readonly SceneFlowOpLike[], label: (slot: number, tag: number) => string) => {
    const refs: SceneFlowGuardRef[] = [];
    let combinator: 'or' | 'and' | null = null;
    let i = 0;
    while (i < branch.length) {
        const op = branch[i];
        if (!op || (!isGuardOp(op) && !isJoinOp(op))) break;
        if (isGuardOp(op)) {
            refs.push(guardRef(op, label));
        } else {
            combinator = opName(op) === 'OR' ? 'or' : 'and';
        }
        i++;
    }
    const rest = branch.slice(i).filter((op) => opName(op) !== 'END_IF');
    return { refs, combinator, body: rest };
};

const buildGuard = (refs: SceneFlowGuardRef[], combinator: 'or' | 'and' | null): SceneFlowGuard => {
    if (refs.length === 0) return { kind: 'always' };
    if (refs.length === 1) return { ...refs[0]! };
    return { ...refs[0]!, combinator, refs };
};

const parseBody = (body: readonly SceneFlowOpLike[], label: (slot: number, tag: number) => string) => {
    const adds: SceneFlowActionTarget[] = [];
    const stops: SceneFlowActionTarget[] = [];
    let random = false;
    for (const op of body) {
        const name = opName(op);
        if (name === 'RANDOM_START') random = true;
        else if (name === 'ADD_SCENE') {
            const slot = op.params?.[0] ?? 0;
            const tag = op.params?.[1] ?? 0;
            adds.push({ slot, tag, name: label(slot, tag) });
        } else if (name === 'STOP_SCENE') {
            const slot = op.params?.[0] ?? 0;
            const tag = op.params?.[1] ?? 0;
            stops.push({ slot, tag, name: label(slot, tag) });
        }
    }
    return { adds, stops, random };
};

export const buildSceneFlowLabelResolver = (
    ads: { resources?: readonly AdsResourceRef[] },
    loadEntry: (name: string) => { tags?: readonly TtmTag[] } | null | undefined,
    cache = new Map<string, readonly TtmTag[]>(),
): ((slot: number, tag: number) => string) => {
    const names = new Map<string, string>();
    for (const res of ads.resources || []) {
        if (!cache.has(res.name)) {
            let tags: readonly TtmTag[] = [];
            try {
                tags = loadEntry(res.name)?.tags || [];
            } catch {
                tags = [];
            }
            cache.set(res.name, tags);
        }
        for (const t of cache.get(res.name) ?? []) {
            names.set(`${res.id}:${t.id}`, (t.description || '').trim());
        }
    }
    return (slot, tag) => names.get(`${slot}:${tag}`) || `${slot}:${tag}`;
};

export const extractSceneFlow = (
    scene: { tagId: AdsTag; script: readonly (AdsCommand | SceneFlowOpLike)[] },
    { label }: { label: (slot: number, tag: number) => string },
): SceneFlowModel => {
    const branches = splitBranches(scene.script);
    const { slots } = buildAdsSlots(scene.script);
    const slotStarts = new Set(slots.map((s) => s.chunkStart));

    const steps: SceneFlowStep[] = [];
    const edges: Array<[string, string]> = [];
    const nodeMap = new Map<string, SceneFlowNode>();
    const addNode = (slot: number, tag: number) => {
        const key = `${slot}:${tag}`;
        if (!nodeMap.has(key)) nodeMap.set(key, { key, name: label(slot, tag) });
        return key;
    };

    for (const branch of branches) {
        const { refs, combinator, body } = parseGuardChain(branch.ops, label);
        const { adds, stops, random } = parseBody(body, label);
        if (refs.length === 0 && adds.length === 0 && stops.length === 0) continue;

        const isEntry = slotStarts.has(branch.start) || steps.length === 0;
        const node: SceneFlowBranchNode = {
            guard: buildGuard(refs, combinator),
            adds,
            stops,
            random,
            fallThrough: !isEntry,
        };
        if (isEntry) {
            steps.push({ ...node, arms: [] });
        } else {
            steps[steps.length - 1]?.arms.push(node);
        }

        const edgeSources = refs.filter((r) => r.kind === 'after' || r.kind === 'while');
        if (edgeSources.length && adds.length) {
            for (const src of edgeSources) {
                const fromKey = addNode(src.slot, src.tag);
                for (const add of adds) {
                    const toKey = addNode(add.slot, add.tag);
                    edges.push([fromKey, toKey]);
                }
            }
        }
    }

    return {
        gag: { tag: scene.tagId.id, name: scene.tagId.description },
        steps,
        edges,
        nodes: [...nodeMap.values()],
    };
};

const GUARD_PHRASE: Record<string, (name?: string) => string> = {
    start: () => 'at the start',
    after: (name) => `after "${name ?? ''}"`,
    while: (name) => `while "${name ?? ''}" is on screen`,
    ifNotRunning: (name) => `if "${name ?? ''}" isn't on screen`,
    always: () => 'always',
};

const FALLTHROUGH_PHRASE: Record<string, (name?: string) => string> = {
    start: () => 'otherwise (first time)',
    after: (name) => `otherwise, after "${name ?? ''}"`,
    while: (name) => `otherwise, while "${name ?? ''}" is on screen`,
    ifNotRunning: (name) => `otherwise, if "${name ?? ''}" isn't on screen`,
    always: () => 'otherwise',
};

export const describeSceneFlowGuard = (
    guard: SceneFlowGuard,
    { fallThrough = false }: { fallThrough?: boolean } = {},
): string => {
    const phrases = fallThrough ? FALLTHROUGH_PHRASE : GUARD_PHRASE;
    const phrase = phrases[guard.kind] ?? ((name?: string) => `${guard.kind}${name ? ` "${name}"` : ''}`);
    if (guard.kind === 'always') return phrase();
    if (!guard.refs) return phrase(guard.name);
    const joiner = guard.combinator === 'and' ? '" and "' : '" or "';
    const names = guard.refs.map((r) => r.name);
    return phrase(names[0]).replace(`"${names[0] ?? ''}"`, `"${names.join(joiner)}"`);
};

export const outlineSceneFlowSteps = (flow: Pick<SceneFlowModel, 'steps'>): SceneFlowOutlineStep[] => {
    const outline: SceneFlowOutlineStep[] = [];
    const push = (node: SceneFlowBranchNode) => {
        const targets = [...node.adds.map((a) => `"${a.name}"`), ...node.stops.map((s) => `stop "${s.name}"`)];
        if (!targets.length) return;
        const fallThrough = Boolean(node.fallThrough);
        outline.push({
            guardText: describeSceneFlowGuard(node.guard, { fallThrough }),
            random: Boolean(node.random),
            targets,
            fallThrough,
        });
    };
    for (const step of flow.steps) {
        push(step);
        for (const arm of step.arms || []) push(arm);
    }
    return outline;
};
