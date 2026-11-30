import './styles/index.ts';
import { createViewportScaler } from './settings/viewport-scaler.ts';
import { createSettingsDialog } from './settings/settings-dialog.ts';
import { buildSettingsSections, type SettingsStoryController } from './settings/settings-sections.ts';
import { diagnostics } from '../../../dgds/hosts/browser-diagnostics.ts';
import type { BrowserAudioManager } from '../../../dgds/hosts/browser-audio-manager.ts';
import type { PreferencesStore } from '../state/preferences-store.ts';
import type { JohnnyUIState } from '../state/ui-events.ts';
import { ownerDoc } from './dom-context.ts';

export const SOUND_SETTING_KEY = 'jc-sound';
export type { SettingsStoryController };

interface SettingsUIHandle {
    open: () => void;
    close: () => void;
    restart: () => void;
    cyclePicturePreset: () => string;
    getPicturePresetName: () => string;
    subscribePicturePreset: (listener: (name: string) => void) => () => void;
    openPicture: () => void;
    refreshLayout: () => void;
    destroy: () => void;
}

interface SetupSettingsUIOptions {
    getAudioManager?: () => BrowserAudioManager | null;
    onRestart?: () => void;
    storyController?: SettingsStoryController | null;
    onOpenDebugPanel?: () => void;
    preferences: PreferencesStore;
    uiState: JohnnyUIState;
    doc?: Document;
}

export function setupSettingsUI({
    getAudioManager = () => null,
    onRestart = () => {},
    storyController = null,
    onOpenDebugPanel,
    preferences,
    uiState,
    doc,
}: SetupSettingsUIOptions): SettingsUIHandle {
    const resolvedDoc = ownerDoc(doc);
    preferences.migrateRetired();
    preferences.seedDefaults();

    const scaler = createViewportScaler({
        getScaleMode: () => preferences.get('jc-scale-mode'),
        uiState,
        doc: resolvedDoc,
    });

    let closeDialog = (): void => {};
    const restart = (): void => {
        diagnostics.record('user-control', { control: 'return-to-title' });
        closeDialog();
        onRestart();
    };

    const dialog = createSettingsDialog({
        uiState,
        onRestart: restart,
        doc: resolvedDoc,
    });
    closeDialog = dialog.close;

    const sections = buildSettingsSections(dialog.modal, {
        getAudioManager,
        storyController,
        preferences,
        uiState,
        onClose: dialog.close,
        onRestart: restart,
        onOpenDebugPanel: onOpenDebugPanel
            ? () => {
                  dialog.close();
                  onOpenDebugPanel();
              }
            : undefined,
        onScaleChange: (mode) => scaler.applyLayout(mode),
        onCrtActiveChange: (active) => {
            scaler.setCrtActive(active);
            scaler.applyLayout();
        },
    });

    dialog.setBeforeOpen(sections.syncOnOpen);
    scaler.setResampleHandler((wanted) => sections.crt.setResample?.(wanted));
    scaler.refreshLayout();

    return {
        open: dialog.open,
        close: dialog.close,
        restart,
        cyclePicturePreset: () => sections.crt.cyclePreset?.() ?? '',
        getPicturePresetName: () => sections.crt.getPresetName?.() ?? '',
        subscribePicturePreset: (listener) => sections.crt.subscribePresetChange?.(listener) ?? (() => {}),
        openPicture: () => {
            dialog.open();
            sections.crt.openPicture?.();
        },
        refreshLayout: scaler.refreshLayout,
        destroy: () => {
            scaler.destroy();
            dialog.destroy();
            sections.destroy();
        },
    };
}
