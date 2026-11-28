import { sequencePaintIndex } from '../scripting/ttm-sequence-order.ts';
import { isTtmFinished } from '../scripting/ttm-run-state.ts';
import type { DgdsRuntimeState } from '../scripting/runtime.ts';

export const getCompositionRevision = (
    state: Pick<DgdsRuntimeState, 'scenes' | 'ttmSequenceOrder' | 'ttmEnvironments' | 'titleState'>,
): string => {
    const ordered = [...(state.scenes || [])].sort(
        (left, right) => sequencePaintIndex(state, left) - sequencePaintIndex(state, right),
    );
    let signature = '';
    for (const scene of ordered) {
        if (isTtmFinished(scene)) {
            if (scene.agedOut !== false) continue;
            signature += `${scene.sceneIdx}:${scene.tagId}:${scene.state?.layerRevision || 0}:f|`;
            continue;
        }
        signature += `${scene.sceneIdx}:${scene.tagId}:${scene.state?.layerRevision || 0}|`;
    }
    let plates = '';
    for (const environment of state.ttmEnvironments?.values?.() || []) {
        const stored = environment?.assets?.saveBkg?.[0];
        if (stored?.canDraw) plates += `${stored.revision || 0},`;
    }
    const offset = state.titleState?.sceneOffset;
    return `${signature}#${plates}@${offset?.x || 0},${offset?.y || 0}`;
};
