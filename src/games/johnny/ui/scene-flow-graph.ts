import {
    describeSceneFlowGuard,
    type SceneFlowActionTarget,
    type SceneFlowBranchNode,
    type SceneFlowGuard,
    type SceneFlowModel,
} from '../../../dgds/scripting/scene-flow.ts';

const START = '__gag__';

export interface SceneFlowMapNode {
    key: string;
    name: string;
    kind: 'start' | 'scene' | 'stop';
}

export interface SceneFlowMapEdge {
    from: string;
    to: string;
    guard: string;
    random: boolean;
    action: 'add' | 'stop';
}

export interface SceneFlowMap {
    nodes: SceneFlowMapNode[];
    edges: SceneFlowMapEdge[];
    start: string;
}

/** Adapt the ADS extractor's guarded actions to a navigable graph. */
export function buildSceneFlowMap(flow: SceneFlowModel): SceneFlowMap {
    const nodes = new Map<string, SceneFlowMapNode>([
        [START, { key: START, name: flow.gag.name || `Gag ${flow.gag.tag}`, kind: 'start' }],
    ]);
    const edges: SceneFlowMapEdge[] = [];
    const addNode = (
        item: Pick<SceneFlowActionTarget, 'slot' | 'tag' | 'name'>,
        kind: 'scene' | 'stop' = 'scene',
    ): string => {
        const key = `${item.slot}:${item.tag}`;
        if (!nodes.has(key)) nodes.set(key, { key, name: item.name, kind });
        return key;
    };
    for (const step of flow.steps) {
        const branches: readonly SceneFlowBranchNode[] = [step, ...(step.arms || [])];
        for (const branch of branches) {
            const actions: Array<{ item: SceneFlowActionTarget; action: 'add' | 'stop' }> = [
                ...branch.adds.map((item) => ({ item, action: 'add' as const })),
                ...branch.stops.map((item) => ({ item, action: 'stop' as const })),
            ];
            if (!actions.length) continue;
            const refs: readonly Partial<Pick<SceneFlowGuard, 'slot' | 'tag' | 'name'>>[] =
                branch.guard.refs || (branch.guard.kind === 'always' ? [] : [branch.guard]);
            const sources =
                !refs.length || branch.guard.kind === 'start' || branch.guard.kind === 'ifNotRunning'
                    ? [START]
                    : refs.map((item) => addNode({ slot: item.slot ?? 0, tag: item.tag ?? 0, name: item.name ?? '' }));
            const guard = describeSceneFlowGuard(branch.guard, { fallThrough: branch.fallThrough });
            for (const from of sources) {
                for (const { item, action } of actions) {
                    edges.push({
                        from,
                        to: addNode(item, action === 'stop' ? 'stop' : 'scene'),
                        guard,
                        random: Boolean(branch.random),
                        action,
                    });
                }
            }
        }
    }
    return { nodes: [...nodes.values()], edges, start: START };
}
