import './styles/index.ts';
import { getSharedPreferencesStore, type PreferencesStore } from '../state/preferences-store.ts';
import { createJohnnyUIState, type JohnnyUIState } from '../state/ui-events.ts';
import {
    createTimelineDialog,
    type SceneFlowPanelHandle,
    type SceneFlowSequenceTools,
} from './timeline/timeline-dialog.ts';

export type { SceneFlowPanelHandle, SceneFlowSequenceTools };

export interface SetupSceneFlowPanelOptions {
    resolveEntry?: (name: string) => unknown;
    sequenceTools?: SceneFlowSequenceTools | null;
    preferences?: PreferencesStore;
    uiState?: JohnnyUIState;
}

/**
 * Set up the in-app Story Timeline dialog, floating compass button, and
 * temporary visit clock notice.
 */
export function setupSceneFlowPanel({
    resolveEntry = () => null,
    sequenceTools = null,
    preferences = getSharedPreferencesStore(),
    uiState = createJohnnyUIState(),
}: SetupSceneFlowPanelOptions = {}): SceneFlowPanelHandle {
    return createTimelineDialog({
        resolveEntry,
        sequenceTools,
        preferences,
        uiState,
    });
}
