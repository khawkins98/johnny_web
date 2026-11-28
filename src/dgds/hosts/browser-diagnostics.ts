import { createDiagnosticsController, parseDiagnostics } from '../scripting/diagnostics.ts';

export { createDiagnosticsController, parseDiagnostics } from '../scripting/diagnostics.ts';
export type {
    DiagnosticsChangeListener,
    DiagnosticsController,
    DiagnosticsEventListener,
    DiagnosticsMode,
    DiagnosticsSnapshot,
} from '../scripting/diagnostics.ts';

const initialDiagnostics = (() => {
    try {
        return parseDiagnostics(window.location.search);
    } catch {
        return parseDiagnostics();
    }
})();

export const diagnostics = createDiagnosticsController(initialDiagnostics);
