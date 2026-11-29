/**
 * scene-flow.ts — turns one ADS gag scene's authored bytecode into a
 * human-readable flow model: an ordered list of "when X happens, do Y" steps
 * plus a dependency graph (edges) suitable for a mermaid flowchart.
 *
 * Pure and browser-safe: it does no file IO and does not load ADS/TTM data
 * itself. Callers inject a `label(slot, tag) -> string` resolver; tests can pass any stub.
 *
 * The ADS bytecode this reads from is documented in ads-walker.ts. A
 * branch (one chunk between END_SCENE_BRANCH markers) is either:
 *   - unconditional (no leading IF): guard = 'always'
 *   - guarded by exactly one IF_* condition
 *   - guarded by a chain of IF_* conditions joined by OR / AND (e.g. FISHING.ADS
 *     tag 2's `IF_PLAYED 34 OR 35 OR 30 OR 36 OR 37 -> ADD 39`) — represented
 *     here as a single step whose guard carries all joined conditions plus a
 *     `combinator`.
 * A RANDOM_START..RANDOM_END block inside a branch's body means the engine
 * picks ONE of the ADD_SCENEs inside it at runtime — surfaced as
 * `random: true` on the step.
 */
import type { AdsCommand, AdsResourceRef, AdsTag } from '../resources/ads.ts';
import type { TtmTag } from '../resources/ttm.ts';

interface SceneFlowOpLike {
    opcode: number;
    params?: readonly number[];
    line?: string | null;
}

interface AdsSlot {
    index: number;
    chunkStart: number;
    chunkEnd: number;
}

type SceneFlowGuardKind = 'start' | 'after' | 'while' | 'ifNotRunning';

interface SceneFlowGuardRef {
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

interface SceneFlowStep extends SceneFlowBranchNode {
    arms: SceneFlowBranchNode[];
}

interface SceneFlowNode {
    key: string;
    name: string;
}

export interface SceneFlowModel {
    gag: { tag: number; name: string };
    steps: SceneFlowStep[];
    edges: Array<[string, string]>;
    nodes: SceneFlowNode[];
}

interface SceneFlowOutlineStep {
    guardText: string;
    random: boolean;
    targets: string[];
    fallThrough: boolean;
}

// ---------------------------------------------------------------------------
// Branch grouping for the flow panel.
//
// This is a PRESENTATION heuristic, not the engine's control model: the engine
// (ads-walker.ts, transliterated from FUN_1048_1acb) re-walks every top-level
// block of an active tag on every tick, so no block is an "entry" or a
// "fall-through arm" at run time. The panel still reads better when a ladder of
// IF_RUNNING / IF_NOT_PLAYED arms that follows an IF_PLAYED entry (FISHING tag
// 3's octopus retry ladder) is shown nested under that entry, so the grouping
// rule below is kept for the outline only.
// ---------------------------------------------------------------------------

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

/**
 * Group a tag's script into outline "slots": a segment led by an IF_PLAYED, by an
 * IF_NOT_RUNNING that precedes the tag's first IF_PLAYED/IF_RUNNING, or the tag's
 * opening segment starts a slot; a segment led by a non-first IF_NOT_PLAYED or
 * IF_RUNNING is folded into the preceding slot as an arm. Terminator-only
 * segments (a lone trailing END, the second of a doubled END_SCENE_BRANCH) are
 * dropped.
 */
const buildAdsSlots = (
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

/**
 * Split a scene's flat script into its top-level branches (END_SCENE_BRANCH-
 * delimited chunks), each carrying the opcode index it STARTS at in the raw
 * script. That start index is what lets us line each branch up with the engine's
 * slot boundaries (buildAdsSlots' chunkStart values) so we can tell an ENTRY
 * branch from a FALL-THROUGH arm.
 *
 * A branch made up only of terminators (a lone END_IF, or the empty second half
 * of a doubled END_SCENE_BRANCH) carries no work and is dropped — matching
 * buildAdsSlots' `segmentHasWork`, so the surviving branches align 1:1 with the
 * outline's work-bearing segments.
 */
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

/**
 * Parse one branch into `{ refs, combinator, body }`. The guard is the leading run of
 * IF-family / OR / AND ops; everything after that (minus its closing END_IFs) is the body.
 */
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
    // Body is everything after the guard chain, minus trailing END_IF markers
    // (one per nested guard) and any END_SCENE marker.
    const rest = branch.slice(i).filter((op) => opName(op) !== 'END_IF');
    return { refs, combinator, body: rest };
};

const buildGuard = (refs: SceneFlowGuardRef[], combinator: 'or' | 'and' | null): SceneFlowGuard => {
    if (refs.length === 0) return { kind: 'always' };
    if (refs.length === 1) return { ...refs[0]! };
    return { ...refs[0]!, combinator, refs };
};

/** Extract ADD_SCENE / STOP_SCENE actions from a branch body, and whether it contains a RANDOM block. */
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

/**
 * Build a `label(slot, tag) -> name` resolver from an ADS file's resource TTMs.
 *
 * An ADS's `resources` list names the TTMs it references by resource id; each
 * TTM's own `tags` list maps a sequence tag to a human name (e.g. "2:21" ->
 * "Fishing rod snaps"). `loadEntry(name)` is injected so this stays browser-safe:
 * CLI tools pass a node-fs-backed loader, and the in-app panel passes the loaded
 * archive's `resource.loadEntry`.
 */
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
    // Outline grouping (see buildAdsSlots above): a branch led by an IF_PLAYED, a
    // leading IF_NOT_RUNNING, or the tag's first segment starts a step; a
    // non-first IF_NOT_PLAYED / IF_RUNNING branch is shown as an arm of the
    // preceding step (the octopus retry ladder). This is how the panel reads,
    // not how the engine runs: every top-level branch is re-walked every tick.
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

        // ENTRY branches start a new slot; everything else is a fall-through arm
        // of the most recent entry's branch ladder (the octopus retry ladder).
        // The very first branch is always an entry (the tag's opening segment).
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

        // Dependency edges: an IF_PLAYED/IF_RUNNING guard tag "unlocks" whatever
        // this branch adds. IF_NOT_PLAYED (start) and no-guard branches don't
        // depend on another gag scene, so they contribute no edges. Arms edge the
        // same way entries do — the ladder graph is unchanged.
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

// Fall-through arms of a slot's branch ladder read as "otherwise…" rungs, NOT as
// a second "at the start": the engine only reaches them after the preceding
// entry's guard didn't take, so they are the ladder's escalation/retry steps.
const FALLTHROUGH_PHRASE: Record<string, (name?: string) => string> = {
    start: () => 'otherwise (first time)',
    after: (name) => `otherwise, after "${name ?? ''}"`,
    while: (name) => `otherwise, while "${name ?? ''}" is on screen`,
    ifNotRunning: (name) => `otherwise, if "${name ?? ''}" isn't on screen`,
    always: () => 'otherwise',
};

/**
 * Render a step's guard as a readable phrase, e.g. `at the start`,
 * `after "Johnny waves"`, or a joined chain `after "A" or "B"`. Shared by the
 * committed-doc generator and the in-app timeline panel so wording never drifts.
 *
 * Pass `{ fallThrough: true }` for a branch that the slot model classifies as a
 * fall-through arm (see extractSceneFlow): it renders as an "otherwise…" ladder
 * rung so a gag never shows two "at the start" steps.
 */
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

/**
 * Turn a flow's `steps` into a flat outline: one entry per step that actually
 * does something (adds/stops a scene), with the guard already rendered to
 * text and its targets as plain strings ready to join or wrap in markup.
 * Steps with no adds/stops (guard-only no-ops) are skipped.
 *
 * A step's fall-through arms (the rungs of a slot's branch ladder — see
 * extractSceneFlow) are flattened right after their entry, each flagged
 * `fallThrough: true` and rendered with an "otherwise…" guard so the ladder
 * reads as one escalation/retry rather than disconnected top-level steps.
 */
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
