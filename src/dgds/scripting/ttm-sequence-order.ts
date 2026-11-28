export const sequenceKey = (sceneIdx: number, tagId: number): string => `${sceneIdx}:${tagId}`;

/** Match DGDS table mutation: remove the definition and append it. */
export const moveSequenceToBack = (order: string[], sceneIdx: number, tagId: number): boolean => {
    const key = sequenceKey(sceneIdx, tagId);
    const index = order.indexOf(key);
    if (index === -1) return false;
    order.splice(index, 1);
    order.push(key);
    return true;
};

export const sequencePaintIndex = (
    state: { ttmSequenceOrder?: readonly string[] },
    scene: { sequenceKey: string },
): number => {
    const index = state.ttmSequenceOrder?.indexOf(scene.sequenceKey);
    return index == null || index < 0 ? Number.MAX_SAFE_INTEGER : index;
};
