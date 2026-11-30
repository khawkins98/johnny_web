/**
 * Browser host for an instance-owned DGDS runtime.
 *
 * Manages a single active browser runtime per tab; explicit `owner` tokens ensure
 * delayed teardown from a superseded mount cannot stop its replacement.
 */
import { browserPlayback } from './browser-playback.ts';
import { createSoftwareSurface } from '../scripting/surface.ts';
import { createTraceRecorder } from '../scripting/trace.ts';
import type { TraceRecorder } from '../scripting/trace.ts';
import { diagnostics } from './browser-diagnostics.ts';
import { browserLogger } from './browser-logger.ts';
import { setLogging } from '../scripting/log.ts';
import { createSessionInfo } from './browser-session-info.ts';
import { createTimingCompatibility } from '../scripting/timing-compatibility.ts';
import { DGDS_TICK_MS } from '../scripting/timing.ts';
import { DgdsRuntime } from '../scripting/runtime.ts';
import type { DgdsRuntimeInitialState, DgdsRuntimeState } from '../scripting/runtime.ts';
import { createBrowserScheduler } from './browser-scheduler.ts';
import { consumeBrowserAudio } from './browser-audio.ts';
import type { BrowserAudioManagerLike } from './browser-audio.ts';
import { createBrowserFramePresenter } from './browser-frame-presenter.ts';
import type { BackgroundDecorator, BrowserFramePresenter } from './browser-frame-presenter.ts';
import { createEntryResourceProvider } from '../resource-provider.ts';
import type { ResourceProvider } from '../resource-provider.ts';
import type { ResourceEntry } from '../resource.ts';
import { createBrowserPresentationPolicy } from './browser-presentation-policy.ts';
import type { BrowserPresentationPolicy } from './browser-presentation-policy.ts';
import { downloadJSONLines, persistTrace } from './browser-trace-export.ts';
import { createPreviewRouteStepper } from './preview-route-stepper.ts';
import type { ChildScenePreviewRoute } from './preview-route-stepper.ts';

let activeRuntime: DgdsRuntime | null = null;
let activeFramePresenter: BrowserFramePresenter | null = null;
let activeStop: ((reason?: string) => boolean) | null = null;
let activeOwner: object | null = null;
let startGeneration = 0;
let diagnosticTrace: TraceRecorder | null = null;
let diagnosticSession = 0;
let diagnosticTraceId: string | null = null;
let diagnosticTraceRevision = 0;
const tracePersistQueues = new Map<string, Promise<void>>();

const runtimeSessionInfo = () => ({
    ...createSessionInfo({
        mode: diagnostics.mode,
        tick: activeRuntime?.state.tick ?? null,
    }),
    engine: activeRuntime?.describe() ?? null,
});

const persistDiagnosticTrace = (): Promise<{ path: string } | null> => {
    const trace = diagnosticTrace;
    const traceId = diagnosticTraceId;
    if (!trace || !import.meta.env?.DEV) return Promise.resolve(null);
    let snapshot: string;
    try {
        snapshot = trace.toJSONLines();
    } catch (error) {
        browserLogger.warn('[DGDS] Flight recorder could not be serialized', error);
        return Promise.resolve(null);
    }
    const queueKey = traceId ?? '__anonymous__';
    const traceSeq = ++diagnosticTraceRevision;
    const previous = tracePersistQueues.get(queueKey) ?? Promise.resolve();
    const upload = previous.then(async () => {
        try {
            const result = await persistTrace(snapshot, '/__dgds_trace', { traceId, traceSeq });
            if (diagnostics.console) browserLogger.log(`[DGDS] Flight recorder saved to ${result.path}`);
            return result;
        } catch (error) {
            browserLogger.warn('[DGDS] Flight recorder could not be persisted', error);
            return null;
        }
    });
    const settled = upload.then(() => undefined);
    tracePersistQueues.set(queueKey, settled);
    void settled.finally(() => {
        if (tracePersistQueues.get(queueKey) === settled) {
            tracePersistQueues.delete(queueKey);
        }
    });
    return upload;
};

const beginDiagnosticTrace = (): TraceRecorder => {
    diagnosticSession++;
    diagnosticTraceId = `dgds-${new Date().toISOString().replaceAll(':', '-')}-${diagnosticSession}`;
    diagnosticTraceRevision = 0;
    diagnosticTrace = createTraceRecorder({ pixelHashes: true });
    diagnosticTrace.startSession({
        ...runtimeSessionInfo(),
        diagnosticSession,
        persistence: import.meta.env?.DEV ? 'vite-localhost' : 'manual-download',
    });
    if (activeRuntime) activeRuntime.state.trace = diagnosticTrace;
    return diagnosticTrace;
};

const ensureDiagnosticTrace = (): TraceRecorder | null => {
    if (!diagnostics.trace) return null;
    return diagnosticTrace?.active ? diagnosticTrace : beginDiagnosticTrace();
};

diagnostics.subscribeEvents((type, data) => {
    ensureDiagnosticTrace()?.record(type, { recordedAt: new Date().toISOString(), ...data });
});

diagnostics.subscribe((current, previous) => {
    const state = activeRuntime?.state;
    if (current.trace && !previous.trace) {
        beginDiagnosticTrace();
    } else if (!current.trace && previous.trace) {
        diagnosticTrace?.stopSession({
            disabledAt: new Date().toISOString(),
            tick: state?.tick ?? null,
            droppedEvents: diagnosticTrace?.dropped ?? 0,
        });
        void persistDiagnosticTrace();
    } else if (current.trace && previous.trace && current.mode !== previous.mode) {
        diagnosticTrace?.record('diagnostics-mode', {
            tick: state?.tick ?? null,
            previousMode: previous.mode,
            mode: current.mode,
        });
    }

    if (current.enabled && !previous.enabled) {
        browserLogger.log('[DGDS] Diagnostics enabled', runtimeSessionInfo());
    } else if (!current.enabled && previous.enabled) {
        browserLogger.log('[DGDS] Diagnostics disabled');
    } else if (current.mode !== previous.mode) {
        browserLogger.log(`[DGDS] Diagnostics mode changed: ${previous.mode} → ${current.mode}`);
    }

    setLogging({ console: diagnostics.console, verbose: diagnostics.verbose });
});

setLogging({
    console: diagnostics.console,
    verbose: diagnostics.verbose,
    sink: (entry) => browserLogger.emitDgds(entry),
});

interface StartProcessOptions extends Partial<DgdsRuntimeInitialState> {
    owner?: object;
    audioManager?: BrowserAudioManagerLike | null;
    onComplete?: (result: { reason: string }) => void;
    context: CanvasRenderingContext2D;
    mainContext: CanvasRenderingContext2D;
    entries?: readonly ResourceEntry[];
    resourceProvider?: ResourceProvider;
    presentationPolicy?: BrowserPresentationPolicy;
    backgroundDecorator?: BackgroundDecorator | null;
    previewRoute?: ChildScenePreviewRoute | null;
}

export const stopProcess = (reason = 'stopped', owner?: object): boolean => {
    if (owner !== undefined && activeOwner !== owner) return false;
    if (activeStop) return activeStop(reason);
    if (activeRuntime !== null || activeFramePresenter !== null) {
        if (reason !== 'detach') activeFramePresenter?.clear();
        activeRuntime = null;
        activeFramePresenter = null;
        activeOwner = null;
        return true;
    }
    return false;
};

export const startProcess = (initialState: StartProcessOptions): DgdsRuntimeState => {
    // Newest startProcess invocation wins; a re-entrant start inside activeStop/setup supersedes this call.
    const generation = ++startGeneration;
    activeStop?.('replaced');

    const {
        owner,
        audioManager = null,
        onComplete,
        context,
        mainContext,
        entries,
        resourceProvider: suppliedResourceProvider,
        presentationPolicy: suppliedPresentationPolicy,
        backgroundDecorator = null,
        previewRoute = null,
        ...runtimeInitialState
    } = initialState;

    const random = runtimeInitialState.random || Math.random;
    const timingCompatibility = runtimeInitialState.timingCompatibility || createTimingCompatibility();
    const surfaceFactory = runtimeInitialState.surfaceFactory || createSoftwareSurface;
    const resourceProvider = suppliedResourceProvider || createEntryResourceProvider(entries ?? []);
    const presentationPolicy = suppliedPresentationPolicy || createBrowserPresentationPolicy({ random });

    const stepperController = previewRoute ? createPreviewRouteStepper(previewRoute) : null;
    const runtime = new DgdsRuntime({
        ...runtimeInitialState,
        ...(stepperController ? { previewRouteStepper: stepperController.step } : {}),
        random,
        timingCompatibility,
        surfaceFactory,
        resourceProvider,
    });
    if (generation !== startGeneration) {
        onComplete?.({ reason: 'replaced' });
        return runtime.state;
    }
    if (stepperController && stepperController.routeLength > 1) {
        for (let ticks = 0; stepperController.index() < stepperController.routeLength - 1 && ticks < 12000; ticks++) {
            if (runtime.tick(DGDS_TICK_MS).completed) break;
        }
    }
    runtime.setPlaybackRate(browserPlayback.rate);
    const framePresenter = createBrowserFramePresenter({
        context,
        mainContext,
        presentationPolicy,
        backgroundDecorator,
        preserveInitialForeground: Boolean(runtimeInitialState.hostManagedTransitions),
    });

    const scheduler = createBrowserScheduler({ isPaused: () => browserPlayback.paused });
    let finished = false;
    const finish = (reason = 'stopped'): boolean => {
        if (finished) return false;
        finished = true;
        scheduler.stop();
        if (activeStop === finish) {
            activeStop = null;
        }
        if (reason !== 'completed' && activeRuntime === runtime) {
            framePresenter.clear();
            activeRuntime = null;
            activeFramePresenter = null;
            activeOwner = null;
        }
        if (diagnosticTrace && runtime.state.trace === diagnosticTrace) {
            try {
                diagnosticTrace.record('runtime-stop', {
                    recordedAt: new Date().toISOString(),
                    reason,
                    tick: runtime.state.tick,
                    droppedEvents: diagnosticTrace.dropped,
                });
                void persistDiagnosticTrace();
            } catch (error) {
                browserLogger.warn('[DGDS] Flight recorder could not finalize runtime-stop', error);
            }
        }
        onComplete?.({ reason });
        return true;
    };

    if (generation !== startGeneration) {
        onComplete?.({ reason: 'replaced' });
        return runtime.state;
    }

    // Publish all active runtime slot bindings together after construction succeeds.
    activeRuntime = runtime;
    activeFramePresenter = framePresenter;
    activeStop = finish;
    activeOwner = owner ?? null;

    if (!runtimeInitialState.trace) {
        const activeTrace = ensureDiagnosticTrace();
        if (activeTrace) {
            runtime.state.trace = activeTrace;
            activeTrace.record('runtime-start', {
                recordedAt: new Date().toISOString(),
                engine: runtime.describe(),
            });
        }
    }
    if (diagnostics.console) {
        browserLogger.log('[DGDS] Diagnostics session', runtimeSessionInfo());
    }
    scheduler.start((baseTicks) => {
        const state = runtime.state;
        state.speedRemainder += baseTicks * state.playbackRate;
        const ticks = Math.floor(state.speedRemainder);
        state.speedRemainder -= ticks;

        try {
            for (let tick = 0; tick < ticks; tick++) {
                const result = runtime.tick(DGDS_TICK_MS);
                framePresenter.present(state, result.presentation);
                consumeBrowserAudio(result.audioOperations, {
                    audioManager,
                    trace: state.trace,
                });
                if (result.completed) {
                    finish('completed');
                    break;
                }
            }
        } catch (error) {
            browserLogger.error('[DGDS] Runtime tick failed:', error);
            finish('error');
        }
    });

    return runtime.state;
};

export const __DEBUG__ = {
    jumpToScene: (tagId: number) => {
        const jumped = activeRuntime?.jumpToScene(tagId, { single: false });
        if (jumped) activeFramePresenter?.clear();
        return jumped;
    },
    setNightMode: (isNight: boolean) => {
        activeRuntime?.setNightMode(isNight);
        if (activeRuntime) activeFramePresenter?.presentBackground(activeRuntime.state);
    },
    refreshBackground: () => {
        if (activeRuntime) activeFramePresenter?.presentBackground(activeRuntime.state);
    },
    stepScene: (direction: number) => activeRuntime?.stepScene(direction),
    setPlaybackRate: (rate: number) => {
        browserPlayback.setRate(rate);
        activeRuntime?.setPlaybackRate(browserPlayback.rate);
    },
    setPaused: (paused: boolean) => browserPlayback.setPaused(paused),
    getPresentation: () => ({
        ...(activeRuntime?.getPresentation() ?? { scene: null, name: '' }),
        playbackRate: browserPlayback.rate,
        paused: browserPlayback.paused,
    }),
    getState: () => activeRuntime?.state ?? null,
    getTrace: () => diagnosticTrace?.snapshot() || [],
    saveTrace: () => {
        const trace = diagnosticTrace ?? ensureDiagnosticTrace();
        if (!trace) throw new Error('Diagnostics are disabled; enable them in Settings first');
        return downloadJSONLines(trace.toJSONLines());
    },
    persistTrace: () => {
        const trace = diagnosticTrace ?? ensureDiagnosticTrace();
        if (!trace) throw new Error('Diagnostics are disabled; enable them in Settings first');
        return persistTrace(trace);
    },
};
