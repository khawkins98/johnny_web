import '@fontsource/vt323';
// Both weights: 700 for headings, 400 for the island map's handwritten diary. With only the
// bold loaded, regular-weight text was drawn in bold too.
import '@fontsource/caveat/400.css';
import '@fontsource/caveat/700.css';
import { browserLogger } from './dgds/hosts/browser-logger.ts';
import { runJohnnyCastaway } from './games/johnny/browser-app.ts';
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
    uiState.setOverlay('data-error');
    const overlay = document.getElementById('data-error');
    const detail = overlay?.querySelector<HTMLElement>('.detail');
    if (detail) {
        detail.textContent = `Could not run Johnny Castaway: ${err instanceof Error ? err.message : String(err)}`;
    }
    const uploadInstruction = document.getElementById('upload-instruction');
    if (uploadInstruction) uploadInstruction.hidden = true;
    const filePicker = document.getElementById('file-picker');
    if (filePicker instanceof HTMLInputElement) filePicker.disabled = true;
    overlay?.classList.add('visible');
    // Re-throw so fatal boot/runtime errors still surface to global unhandledrejection listeners.
    throw err;
});
