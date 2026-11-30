/**
 * Per-presentation session: the next selection override and runtime stop hook.
 */
import type { SequenceSelection } from './sequence-contract.ts';

export interface BottleSessionController<TSelection = SequenceSelection> {
    setNextSelectionOverride: (selection: TSelection | null) => void;
    takeNextSelectionOverride: () => TSelection | null;
    stopRuntime: (reason?: string) => boolean;
    destroy: () => void;
}

export const createBottleSessionController = <TSelection = SequenceSelection>({
    stopRuntime = () => false,
}: {
    stopRuntime?: (reason?: string) => boolean;
} = {}): BottleSessionController<TSelection> => {
    let nextSelectionOverride: TSelection | null = null;
    let destroyed = false;

    return {
        setNextSelectionOverride(selection) {
            if (destroyed) return;
            nextSelectionOverride = selection;
        },
        takeNextSelectionOverride() {
            const selection = nextSelectionOverride;
            nextSelectionOverride = null;
            return selection;
        },
        stopRuntime(reason) {
            if (destroyed) return false;
            return stopRuntime(reason);
        },
        destroy() {
            destroyed = true;
            nextSelectionOverride = null;
        },
    };
};
