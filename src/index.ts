import '@fontsource/vt323';
// Both weights: 700 for headings, 400 for the island map's handwritten diary. With only the
// bold loaded, regular-weight text was drawn in bold too.
import '@fontsource/caveat/400.css';
import '@fontsource/caveat/700.css';
import { showDataError } from './bottle/data-error-overlay.ts';
import type { BottleMountTargets } from './bottle/game-package.ts';
import { browserLogger } from './dgds/hosts/browser-logger.ts';
import { runJohnnyCastaway } from './games/johnny/browser-app.ts';
import { johnnyCastaway } from './games/johnny/manifest.ts';
import { getSharedPreferencesStore } from './games/johnny/state/preferences-store.ts';
import { createJohnnyUIState } from './games/johnny/state/ui-events.ts';
import { createUrlSyncService } from './games/johnny/state/url-sync.ts';
import { runLoadingScreen } from './games/johnny/ui/loading-screen.ts';

const uiState = createJohnnyUIState();
const urlSync = createUrlSyncService();
const preferences = getSharedPreferencesStore();

// Before the app starts, so it sees the title screen (or the missing-data card) appear.
runLoadingScreen({ uiState });
void runJohnnyCastaway({ uiState, urlSync, preferences }).catch((err) => {
    browserLogger.error('[johnny_web] Fatal runtime error:', err);
    const overlay = document.getElementById('data-error');
    const filePicker = document.getElementById('file-picker');
    // Mount targets may be what failed, so resolve only the data-error card here.
    // showDataError reads nothing else; the canvases are never touched.
    const dataErrorTargets = {
        dataErrorOverlay: overlay,
        dataErrorCard: document.getElementById('data-error-card'),
        dataErrorDetail: overlay?.querySelector<HTMLElement>('.detail') ?? null,
        dataErrorInstruction: overlay?.querySelector<HTMLElement>('.instruction') ?? null,
        uploadInstruction: document.getElementById('upload-instruction'),
        filePicker: filePicker instanceof HTMLInputElement ? filePicker : null,
    } satisfies Partial<BottleMountTargets>;
    showDataError({
        game: johnnyCastaway,
        mountTargets: dataErrorTargets as BottleMountTargets,
        missing: [],
        detail: `Could not run Johnny Castaway: ${err instanceof Error ? err.message : String(err)}`,
        onOverlayChange: uiState.setOverlay,
        allowImport: false,
    });
    // Re-throw so fatal boot/runtime errors still surface to global unhandledrejection listeners.
    throw err;
});
