import '@fontsource/vt323';
// Both weights: 700 for headings, 400 for the island map's handwritten diary. With only the
// bold loaded, regular-weight text was drawn in bold too.
import '@fontsource/caveat/400.css';
import '@fontsource/caveat/700.css';
import { showDataError } from './bottle/data-error-overlay.ts';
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
    try {
        const overlay = document.getElementById('data-error');
        const filePicker = document.getElementById('file-picker');
        // Resolve the overlay independently in case the presentation mount targets failed.
        showDataError({
            game: johnnyCastaway,
            mountTargets: {
                dataErrorOverlay: overlay,
                dataErrorCard: document.getElementById('data-error-card'),
                dataErrorDetail: overlay?.querySelector<HTMLElement>('.detail') ?? null,
                dataErrorInstruction: overlay?.querySelector<HTMLElement>('.instruction') ?? null,
                uploadInstruction: document.getElementById('upload-instruction'),
                filePicker: filePicker instanceof HTMLInputElement ? filePicker : null,
            },
            missing: [],
            detail: `Could not run Johnny Castaway: ${err instanceof Error ? err.message : String(err)}`,
            onOverlayChange: uiState.setOverlay,
            allowImport: false,
        });
    } catch {
        // Preserve the original failure if the error overlay itself fails.
    }
    // Re-throw so fatal boot/runtime errors still surface to global unhandledrejection listeners.
    throw err;
});
