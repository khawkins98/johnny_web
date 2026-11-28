import { isolateDialog } from './dialog-background.ts';
/**
 * scene-flow-panel.ts — the in-app "How it works" panel.
 *
 * Keeps story days, the current visit, and a selected gag's authored ADS steps
 * visible in one timeline matrix. The local and full-script graphs use Three.js;
 * HTML buttons expose every scene to pointer and keyboard navigation. The
 * original outline remains below the map. Both use the extractor that builds
 * docs/scene-flows/*.md (src/dgds/scripting/scene-flow.ts).
 *
 * Dependencies are injected rather than imported directly so this stays
 * decoupled from how the host loads game data or tracks the running gag:
 *   - `resolveEntry(name)` decodes one named resource from the loaded archive
 *     (an ADS or TTM entry) -- see createEntryResourceProvider in
 *     src/dgds/resource-provider.ts, or resource.loadEntry from loadResources.
 *   - `sequenceTools.status()` / `subscribeStatus(listener)` report the running
 *     gag as `{ active: { script, tagId } }` -- see story-controller.ts.
 */
import {
    buildSceneFlowLabelResolver,
    describeSceneFlowGuard,
    extractSceneFlow,
    type SceneFlowModel,
} from '../../../dgds/scripting/scene-flow.ts';
import type { AdsScene, LoadedAdsResource } from '../../../dgds/resources/ads.ts';
import type { TtmTag } from '../../../dgds/resources/ttm.ts';
import type { DgdsTitleState, PreviewRouteStep } from '../../../dgds/scripting/runtime.ts';
import {
    bandById,
    bandForGag,
    bandForPhase,
    gagFacts,
    visitSequence,
    type DescribedGag,
    type GagFactsResult,
    type GagRef,
    type VisitGagInput,
} from '../story-steps.ts';

interface DebugSequenceStatus {
    readonly storyDay: number;
    readonly band?: string | null;
    readonly lowTide?: boolean;
    readonly night?: boolean;
    readonly preview?: boolean;
    readonly island?: boolean;
    readonly forceNight?: boolean;
    readonly forceHighTide?: boolean;
    readonly tidePhase?: number;
    readonly startTime?: number;
    readonly active?: { readonly script: string; readonly tagId: number } | null;
    readonly current?: number;
    readonly total?: number;
}

interface DebugRunRequest {
    mode: 'live' | 'preview' | 'preview-child' | 'sequence';
    script?: string;
    tagId?: number;
    storyDay?: number;
    band?: string | null;
    slot?: number;
    childTag?: number;
    route?: readonly PreviewRouteStep[];
}
import { placeForGag } from '../island-places.ts';
import { DEFAULT_START_TIME } from '../start-time.ts';
import { getSharedPreferencesStore, type PreferencesStore } from '../state/preferences-store.ts';
import { STEPPER_STYLE, renderStoryStepper, type StepperState } from './story-stepper.ts';
import { playStepEntrance, stepDirection } from './story-step-motion.ts';
import { createCardFaceQueue, type CardFaceQueue } from './story-card-faces.ts';
import { buildSceneFlowMap } from './scene-flow-graph.ts';
import { iconTooltipCss, labelIconShortcut } from './icon-tooltip.ts';

const REPO_URL = 'https://github.com/khawkins98/johnny_web';
// The git ref the "see the source / docs" links point at. `main` is correct once
// this branch is merged; kept as a single named constant so it's a one-line
// change if we ever need to pin these deep links to a tag/commit instead.
const DOCS_REF = 'main';
const DOCS_BASE = `${REPO_URL}/blob/${DOCS_REF}/docs/scene-flows`;
const EXTRACTOR_URL = `${REPO_URL}/blob/${DOCS_REF}/src/dgds/scripting/scene-flow.ts`;
const METHODOLOGY_URL = `${REPO_URL}/blob/${DOCS_REF}/tools/faithfulness-oracle/METHODOLOGY.md`;

export interface SceneFlowSequenceTools {
    status?: () => DebugSequenceStatus | null;
    subscribeStatus?: (listener: (status: DebugSequenceStatus | null) => void) => (() => void) | void;
    startRun?: (request: DebugRunRequest) => unknown;
    preview?: (
        script: string,
        tagId: number,
        options?: { storyDay?: number; band?: string | null },
    ) => { titleState?: DgdsTitleState | Record<string, unknown> | null } | null;
    keepVisit?: (visit?: { storyDay?: number; band?: string | null; preview?: boolean }) => void;
    getStoryDay?: () => number;
    getStartTime?: () => number | null;
    snapshot?: () => readonly VisitGagInput[];
}

export interface SceneFlowPanelHandle {
    open: () => void;
    close: () => void;
    destroy: () => void;
}

type PanelStepState = StepperState & {
    followLive?: boolean;
    gag: (DescribedGag & { index?: number }) | null;
};

interface MapResumeState {
    filter: string | null;
    place: string | null;
    mapDay: number | null;
}

export function setupSceneFlowPanel({
    resolveEntry = () => null,
    sequenceTools = null,
    preferences = getSharedPreferencesStore(),
}: {
    resolveEntry?: (name: string) => unknown;
    sequenceTools?: SceneFlowSequenceTools | null;
    preferences?: PreferencesStore;
} = {}): SceneFlowPanelHandle {
    const style = document.createElement('style');
    style.innerHTML = `
        #scene-flow-overlay {
            display: none;
            position: fixed;
            inset: 0;
            z-index: 2000;
            background: rgba(0, 6, 12, 0.48);
            backdrop-filter: blur(1px);
            justify-content: center;
            align-items: center;
        }

        #scene-flow-modal {
            background: #fff9dc;
            border: 3px solid #53736a;
            border-radius: 2px;
            box-shadow: 0 18px 44px rgba(0,0,0,0.52), 0 3px 8px rgba(0,0,0,0.32), inset 2px 2px 0 #f0dfbc;
            width: calc(100vw - 24px);
            max-width: none;
            max-height: calc(100vh - 24px);
            box-sizing: border-box;
            overflow-y: auto;
            overflow-x: hidden;
            padding: 12px 14px 14px;
            font-family: 'Trebuchet MS', Arial, sans-serif;
            color: #234e52;
            position: relative;
        }

        #scene-flow-title {
            font-size: 34px;
            margin: 0 0 2px 0;
            text-align: center;
            text-shadow: 1px 1px 0px rgba(255,255,255,0.5);
            text-wrap: balance;
        }

        #scene-flow-subtitle {
            text-align: center;
            font-family: 'Trebuchet MS', Arial, sans-serif;
            font-size: 13px;
            margin: 0 0 7px 0;
            padding-bottom: 3px;
        }

        .scene-flow-inspector h3 { margin: 10px 0 0; font: 26px/1 'Caveat', cursive; }
        .scene-flow-inspector p { margin: 5px 0; line-height: 1.45; }
        .scene-flow-inspector .scene-flow-inspector-kicker { color: #53736a; text-transform: uppercase; font-size: 12px; }
        .scene-flow-preview-stage { position: relative; width: 100%; aspect-ratio: 4 / 3; margin: 8px 0 4px; overflow: hidden; background: #071998; border: 2px solid #53736a; box-sizing: border-box; }
        /* Shown smaller than 640x480: smooth downscaling averages the game's dithering instead of breaking it into moire. */
        .scene-flow-preview-stage canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
        .scene-flow-preview-caption { display: block; color: #53736a; font-size: 12px; line-height: 1.4; }
        .scene-flow-play-button { width: 100%; min-height: 42px; margin-top: 8px; padding: 5px 8px; border: 2px solid #22553b; background: #f2cc91; color: #234e52; font: 700 14px/1.35 'Trebuchet MS', Arial, sans-serif; cursor: pointer; }
        .scene-flow-play-button:hover { background: #f6e2ae; }
        .scene-flow-play-button:active { scale: .96; }
        .scene-flow-preview-note { display: block; color: #53736a; font-size: 12px; line-height: 1.4; }
        .scene-flow-story-shell { padding: 16px; border-radius: 9px 5px; background: #c7e4df; box-shadow: inset 0 0 0 2px #a9c9b7; color: #234e52; font: 14px/1.45 'Trebuchet MS', Arial, sans-serif; }
        .scene-flow-possibility-note { margin: 0 0 10px; color: #234e52; font-size: 13px; }
        .scene-flow-matrix-detail { margin-top: 9px; border-top: 1px dashed #8bb9a8; padding-top: 9px; }
        .scene-flow-matrix-detail-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; color: #53736a; font-size: 13px; letter-spacing: .04em; }
        .scene-flow-matrix-detail-heading strong { color: #22553b; font-weight: normal; font-size: 20px; }
        .scene-flow-outline { margin-top: 8px; }
        @media (max-width: 730px) {
            #scene-flow-modal { padding: 14px 12px; }
            .scene-flow-story-shell { padding: 14px 12px; }
        }

        .scene-flow-close {
            position: absolute;
            top: 12px;
            right: 14px;
            background: rgba(244, 228, 200, 0.72);
            color: #234e52;
            border: 2px solid #53736a;
            border-radius: 50%;
            width: 40px;
            height: 40px;
            font-size: 20px;
            font-weight: bold;
            cursor: pointer;
            font-family: 'Trebuchet MS', Arial, sans-serif;
            display: flex;
            justify-content: center;
            align-items: center;
            box-shadow: 0 3px 7px rgba(0,0,0,0.22), inset 0 1px rgba(255,255,255,0.5);
        }

        .scene-flow-close:hover {
            background: #fff4dc;
        }

        .scene-flow-empty {
            font-family: 'Trebuchet MS', Arial, sans-serif;
            font-size: 18px;
            text-align: center;
            padding: 18px 6px;
        }

        .scene-flow-outline { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; counter-reset: step; }
        .scene-flow-step { border-radius: 6px 4px; display: grid; grid-template-columns: minmax(150px, 260px) 1fr; gap: 4px 14px; align-items: baseline;
            padding: 8px 12px 8px 40px; position: relative; background: #fff9dc; border: 2px solid #53736a; counter-increment: step; }
        .scene-flow-step::before { content: counter(step); position: absolute; left: 10px; top: 8px; font: 700 14px/1.35 'Trebuchet MS', Arial, sans-serif; color: #53736a; }
        .scene-flow-guard { font: 13px/1.45 'Trebuchet MS', Arial, sans-serif; color: #53736a; }
        .scene-flow-guard strong { font-weight: normal; color: #234e52; }
        .scene-flow-targets { display: flex; flex-wrap: wrap; gap: 4px 14px; font: 14px/1.4 'Trebuchet MS', Arial, sans-serif; color: #234e52; }
        .scene-flow-target strong, .scene-flow-pick strong { font-weight: normal; }
        .scene-flow-target::before { content: '→ '; color: #53736a; }
        .scene-flow-target.is-stop { color: #9a3412; }
        .scene-flow-target.is-stop::before { content: '■ '; }
        .scene-flow-pick-lead { flex-basis: 100%; color: #53736a; font-size: 18px; }
        .scene-flow-pick::before { content: '◆ '; color: #c2410c; }
        @media (max-width: 640px) { .scene-flow-step { grid-template-columns: 1fr; } }

        .scene-flow-links {
            margin-top: 18px;
            padding-top: 14px;
            border-top: 2px dashed rgba(139, 90, 43, 0.72);
            display: flex;
            flex-direction: column;
            gap: 6px;
        }

        .scene-flow-link {
            font-size: 14px;
            color: #22553b;
            text-decoration: underline;
            text-decoration-style: wavy;
        }

        #scene-flow-about { display: none; }
        #scene-flow-modal.is-map-home #scene-flow-about { display: block; position: absolute; top: 10px; right: 62px; z-index: 6; }
        #scene-flow-about summary { display: grid; place-items: center; width: 40px; height: 40px; box-sizing: border-box; list-style: none; cursor: pointer;
            border: 2px solid #22553b; border-radius: 50%; background: #f2e2b8; color: #234e52; font: 700 20px/1 Georgia, serif; box-shadow: 0 2px 4px #5a431f55; }
        #scene-flow-about summary::-webkit-details-marker { display: none; }
        #scene-flow-about summary:focus-visible { outline: 3px solid #e99a32; outline-offset: 2px; }
        .scene-flow-about-body { position: absolute; top: 48px; right: -50px; width: min(360px, calc(100vw - 48px)); box-sizing: border-box; padding: 12px 14px;
            display: flex; flex-direction: column; gap: 7px; border: 2px solid #22553b; border-radius: 9px 5px; background: #fff9dc; color: #234e52;
            box-shadow: 4px 6px #234e5244; font: 14px/1.45 'Trebuchet MS', Arial, sans-serif; }
        .scene-flow-about-body p { margin: 0; }
        .scene-flow-about-body p:last-of-type { padding-bottom: 8px; border-bottom: 2px dashed #a9c9b7; }

        .scene-flow-link:hover {
            color: #234e52;
        }

        #scene-flow-cog {
            position: fixed;
            top: 14px;
            left: 66px;
            z-index: 1800;
            width: 44px;
            height: 44px;
            padding: 0;
            border: 0;
            border-radius: 50%;
            background: #fff9dc;
            color: #234e52;
            box-shadow:
                0 0 0 2px rgba(139, 90, 43, 0.72),
                0 5px 14px rgba(0, 0, 0, 0.34),
                inset 0 1px rgba(255, 255, 255, 0.48);
            cursor: pointer;
            font-family: sans-serif;
            font-size: 20px;
            line-height: 44px;
            opacity: 0;
            scale: 0.25;
            filter: blur(4px);
            pointer-events: none;
            transition-property: opacity, scale, filter, background-color;
            transition-duration: 180ms;
            transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
        }

        #scene-flow-cog.is-visible {
            opacity: 1;
            scale: 1;
            filter: blur(0);
            pointer-events: auto;
        }

        #scene-flow-cog:hover {
            background: #fff9dc;
        }
        #scene-flow-cog.is-visible:active { scale: .96; }
        #scene-flow-cog:focus-visible { outline: 3px solid rgba(244, 228, 200, 0.86); outline-offset: 3px; }
        .scene-flow-day-strip { margin: 6px 0 4px; }
        .scene-flow-day-buttons { display: grid; grid-template-columns: repeat(11, minmax(0, 1fr)); border: 2px solid #8bb9a8; }
        .scene-flow-day-buttons button { min-height: 52px; padding: 5px 4px; border: 0; border-right: 1px solid #8bb9a8; background: #c7e4df; color: #234e52; cursor: pointer; text-align: center; overflow: hidden; }
        .scene-flow-day-buttons button:last-child { border-right: 0; }
        .scene-flow-day-buttons button strong { display: block; font: 700 18px/1.2 Georgia, serif; font-variant-numeric: tabular-nums; }
        .scene-flow-day-buttons button small { display: block; margin-top: 2px; font: 12px/1.3 'Trebuchet MS', Arial, sans-serif; color: #53736a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .scene-flow-day-buttons button[aria-current="date"] { background: #f2cc91; color: #234e52; }
        .scene-flow-day-buttons button[aria-current="date"] small { color: #234e52; }
        .scene-flow-day-buttons button[aria-pressed="true"] { box-shadow: inset 0 0 0 3px #fffbe2; }
        .scene-flow-day-buttons button:hover { background: #b4d9ce; }
        .scene-flow-day-buttons button[aria-current="date"]:hover { background: #f6e2ae; }
        .scene-flow-day-buttons button:focus-visible { outline: 3px solid #f2cc91; outline-offset: -3px; }
        .scene-flow-day-pick { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 8px 10px; border: 2px solid #8bb9a8; border-top: 0; background: #c7e4df; color: #234e52; }
        .scene-flow-day-pick[hidden] { display: none; }
        .scene-flow-day-pick button { min-height: 40px; padding: 4px 14px; border: 2px solid #22553b; background: #f2cc91; color: #234e52; font: 700 14px/1.35 'Trebuchet MS', Arial, sans-serif; cursor: pointer; }
        .scene-flow-day-pick button:disabled { opacity: .5; cursor: default; }
        @media (max-width: 720px) {
            .scene-flow-day-buttons { grid-template-columns: repeat(6, minmax(0, 1fr)); }
            .scene-flow-day-buttons button small { display: none; }
        }
        .scene-flow-gag { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 12px; align-items: start; margin-top: 8px; }
        .scene-flow-gag-aside { border-radius: 7px 4px; position: sticky; top: 0; padding: 10px 12px; color: #234e52; background: #fff9dc;
            box-shadow: inset 0 0 0 2px #53736a; font: 14px/1.45 'Trebuchet MS', Arial, sans-serif; }
        .scene-flow-targets button { min-height: 40px; padding: 5px 8px; border-radius: 5px; border: 1px solid transparent; background: none; color: inherit;
            font: inherit; text-align: left; cursor: pointer; text-decoration: underline dotted #53736a; text-underline-offset: 3px; }
        .scene-flow-targets button:hover { background: #f6e2ae; border-color: #53736a; }
        .scene-flow-targets button:focus-visible { outline: 3px solid #e99a32; outline-offset: 1px; }
        .scene-flow-targets button.is-route { background: #f6e2ae; }
        .scene-flow-targets button[aria-pressed="true"] { background: #f2cc91; border-color: #22553b; text-decoration: none; }
        .scene-flow-step.is-route { border-color: #8bb9a8; }
        .scene-flow-step.is-selected { border-color: #22553b; box-shadow: 0 0 0 2px #e99a32; }
        @media (max-width: 760px) {
            .scene-flow-gag { grid-template-columns: 1fr; }
            .scene-flow-gag-aside { border-radius: 7px 4px; position: static; }
        }
        /* Paper actions retain a consistent ink outline and a distinct keyboard ring. */
        #scene-flow-modal button:focus-visible { outline: 3px solid #e99a32; outline-offset: 2px; }
        .scene-flow-play-button, .scene-flow-day-pick button { border-radius: 7px 4px; }
        .scene-flow-matrix-detail-heading { flex-wrap: wrap; }
        .scene-flow-matrix-detail-heading strong { font: 700 16px/1.4 Georgia, serif; color: #22553b; }
        #scene-flow-modal .scene-flow-inspector-kicker { letter-spacing: .07em; }
        @media (prefers-reduced-motion: reduce) {
            #scene-flow-modal button { transition: none; }
        }
        ${iconTooltipCss}
    `;
    document.head.appendChild(style);

    const overlay = document.createElement('div');
    overlay.id = 'scene-flow-overlay';

    const modal = document.createElement('div');
    modal.id = 'scene-flow-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'scene-flow-title');

    const closeBtn = document.createElement('button');
    closeBtn.className = 'scene-flow-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Close story timeline');
    let previousFocus: HTMLElement | null = null;
    let releaseBackground: (() => void) | null = null;
    let isOpen = false;
    const close = (): void => {
        isOpen = false;
        about.open = false;
        previewGeneration++;
        mountedPreview?.destroy();
        mountedPreview = null;
        overlay.style.display = 'none';
        overlay.setAttribute('aria-hidden', 'true');
        releaseBackground?.();
        releaseBackground = null;
        previousFocus?.focus?.();
    };
    closeBtn.onclick = close;
    const header = document.createElement('header');
    header.className = 'scene-flow-header';
    header.appendChild(closeBtn);
    // Shown on the map screen only: a small "About this map" box beside the close button.
    const about = document.createElement('details');
    about.id = 'scene-flow-about';
    const aboutSummary = document.createElement('summary');
    aboutSummary.textContent = '?';
    aboutSummary.title = 'About this map';
    aboutSummary.setAttribute('aria-label', 'About this map');
    const aboutBody = document.createElement('div');
    aboutBody.className = 'scene-flow-about-body';
    about.append(aboutSummary, aboutBody);
    header.appendChild(about);
    modal.appendChild(header);

    const title = document.createElement('h2');
    title.id = 'scene-flow-title';
    header.appendChild(title);

    const subtitle = document.createElement('div');
    subtitle.id = 'scene-flow-subtitle';
    modal.appendChild(subtitle);

    const body = document.createElement('div');
    modal.appendChild(body);
    let selectedKey: string | null = null;
    let seenGags: Array<GagRef & { index?: number }> = [];
    let mountedPreview: { destroy: () => void } | null = null;
    let previewGeneration = 0;
    let renderedGagId: string | null = null;
    // `step` is where the viewer is: the island map ('home') or one scene ('detail'), with the
    // chosen time of day. While `followLive` holds it tracks Johnny.
    let step: PanelStepState | null = null;
    // Where the map screen was scrolled to, so coming back from a scene returns there.
    let homeScroll = 0;
    let stepperRoot: HTMLElement | null = null;
    let faceQueue: CardFaceQueue | null = null;
    const stepperStyle = document.createElement('style');
    stepperStyle.textContent = STEPPER_STYLE;
    document.head.appendChild(stepperStyle);
    const clockNotice = document.createElement('aside');
    clockNotice.id = 'timeline-clock-notice';
    clockNotice.style.cssText =
        'position:fixed;bottom:16px;left:16px;z-index:1001;max-width:min(560px,calc(100vw - 32px));padding:10px;background:#102d8f;color:#fffbdc;border:2px solid #ffe02d;font:20px/1.2 VT323,monospace';
    clockNotice.hidden = true;
    const clockMessage = document.createElement('span');
    clockMessage.setAttribute('role', 'status');
    clockMessage.style.display = 'block';
    const returnLive = document.createElement('button');
    returnLive.type = 'button';
    returnLive.className = 'story-steps-play';
    returnLive.id = 'timeline-go-back';
    returnLive.textContent = 'Go back';
    returnLive.title = 'Return now to the day and gag you left. Nothing from this visit is saved.';
    // A visit started from the map: Go back then returns to the map as well as to the gag that
    // was interrupted. A visit started elsewhere (the Log) leaves the Timeline closed.
    let visitFromTimeline = false;
    // What the map was showing when the pick was made, so coming back does not lose it.
    let mapToResume: MapResumeState | null = null;
    // Go back was pressed before the interrupted gag is running again: open once it is.
    let reopenWhenPlaying = false;
    const reopenMap = (): void => {
        reopenWhenPlaying = false;
        const resume = mapToResume;
        open();
        if (!isOpen || !step || !resume) return;
        Object.assign(step, resume);
        renderCurrent();
        focusKey(step.place ? `place:${step.place}` : step.mapDay ? `day:${step.mapDay}` : null);
    };
    returnLive.onclick = () => {
        // Only a single gag picked in the Timeline: a whole visit comes from the Log.
        const reopen = visitFromTimeline && Boolean(temporaryStatus?.preview);
        visitFromTimeline = false;
        sequenceTools?.startRun?.({ mode: 'live' });
        if (!reopen) return;
        if (sequenceTools?.status?.()?.active) reopenMap();
        else reopenWhenPlaying = true;
    };
    let temporaryStatus: DebugSequenceStatus | null = null;
    const saveClock = document.createElement('button');
    saveClock.type = 'button';
    saveClock.id = 'timeline-save-clock';
    saveClock.className = 'story-steps-play';
    saveClock.textContent = 'Stay here';
    saveClock.title = 'Carry on from here: this day and time of day become your saved place in the story.';
    saveClock.onclick = () => {
        if (!bandById(temporaryStatus?.band)) return;
        // The story clock now stands at this time of day, so the sky follows it.
        preferences.set('jc-time', 'original');
        sequenceTools?.keepVisit?.();
    };
    clockNotice.append(clockMessage, returnLive, saveClock);
    document.body.appendChild(clockNotice);
    const clockDescription = (status: DebugSequenceStatus): string => {
        const local = preferences.get('jc-time') === 'local';
        const night =
            status?.forceNight || status?.band
                ? Boolean(status?.night)
                : local
                  ? new Date().getHours() < 6 || new Date().getHours() >= 18
                  : Boolean(status?.night);
        const sky = status?.island === false ? 'off-island scene (no island sky)' : `${night ? 'night' : 'day'} sky`;
        const exception =
            (status?.forceNight && status?.band !== 'night' ? ' · Scene requires night' : '') +
            (status?.forceHighTide ? ' · Scene requires high tide' : '');
        return `Playing day ${status?.storyDay ?? 1} · ${sky}${exception} · Beach: ${status?.lowTide ? 'low' : 'high'} tide${status?.island === false ? ' (when on island)' : ''}`;
    };
    const liveSpot = (status: DebugSequenceStatus) => ({
        day: status?.storyDay || sequenceTools?.getStoryDay?.() || 1,
        band: bandForPhase(status?.tidePhase as number | null | undefined)?.id ?? null,
        gag: status?.active
            ? (gagFacts({ ...status.active, index: status.current }) as DescribedGag & { index?: number })
            : null,
        // The Start Time the live batch counted its phase from (so the NOW band and
        // the bands' clock times agree), else the stored setting, else 09:00.
        startTime: (status?.startTime as number | undefined) ?? sequenceTools?.getStartTime?.() ?? DEFAULT_START_TIME,
    });
    // Keep the open screen on where Johnny is: the map tracks the day and time, and the
    // scene screen (when it is showing the running gag) follows on to the next gag.
    const followLive = (status: DebugSequenceStatus, level: 'home' | 'detail' = step?.level ?? 'home'): void => {
        const live = liveSpot(status);
        step = {
            level: level === 'detail' && live.gag ? 'detail' : 'home',
            day: live.day,
            // Always a time the gag can play at: the outline's Play button and preview use it too.
            band: live.gag ? bandForGag(live.gag, live.band, live.band) : (live.band ?? 'early'),
            gag: live.gag,
            filter: step?.filter ?? null,
            place: step?.place ?? null,
            mapDay: step?.mapDay ?? null,
            followLive: true,
        };
    };
    const playGag = (gag: GagFactsResult<GagRef>, day: number, band: string): boolean => {
        if (typeof sequenceTools?.startRun !== 'function') return false;
        try {
            // 'preview' plays exactly this gag now, then the story carries on.
            // ('sequence' would plan a whole visit around it: a gag that ends a
            // visit would then play last, after other gags.)
            const keyDay = 'keyDay' in gag ? gag.keyDay : null;
            sequenceTools.startRun({
                mode: 'preview',
                script: gag.script,
                tagId: gag.tagId,
                storyDay: keyDay || day,
                band,
            });
            visitFromTimeline = true;
            mapToResume =
                step?.level === 'home'
                    ? { filter: step.filter ?? null, place: step.place ?? null, mapDay: step.mapDay ?? null }
                    : null;
            close();
            return true;
        } catch {
            return false;
        }
    };

    const playScriptScene = ({
        script,
        gagTag,
        day,
        key,
        route,
        onError,
    }: {
        script: string;
        gagTag: number;
        day: number;
        key: string;
        route: readonly PreviewRouteStep[];
        onError?: () => void;
    }): void => {
        const [slot, childTag] = key.split(':').map(Number);
        if (
            typeof sequenceTools?.startRun !== 'function' ||
            slot === undefined ||
            childTag === undefined ||
            !Number.isInteger(slot) ||
            !Number.isInteger(childTag)
        ) {
            onError?.();
            return;
        }
        try {
            sequenceTools.startRun({
                mode: 'preview-child',
                script,
                tagId: gagTag,
                storyDay: day,
                band: step?.band,
                slot,
                childTag,
                route,
            });
            visitFromTimeline = true;
            close();
        } catch {
            onError?.();
        }
    };

    const links = document.createElement('div');
    links.className = 'scene-flow-links';
    modal.appendChild(links);

    overlay.appendChild(modal);
    overlay.setAttribute('aria-hidden', 'true');
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (event) => {
        // A click anywhere else puts the About box away.
        if (about.open && event.target instanceof Node && !about.contains(event.target)) about.open = false;
        if (event.target === overlay) close();
    });
    // Named so destroy() can remove it (window listeners outlive the modal DOM).
    const onKeydown = (e: KeyboardEvent): void => {
        if (e.key === 'Escape' && overlay.style.display === 'flex') {
            // Esc closes the About box first, and the Timeline only when it is already closed.
            if (about.open) {
                about.open = false;
                aboutSummary.focus();
                return;
            }
            close();
        }
        if (e.key !== 't' && e.key !== 'T') return;
        if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.target instanceof Element && e.target.matches?.('input, select, textarea, [contenteditable="true"]')) {
            return;
        }
        if (document.getElementById('settings-overlay')?.getAttribute('aria-hidden') === 'false') return;
        e.preventDefault();
        if (isOpen) close();
        else open();
    };
    window.addEventListener('keydown', onKeydown);

    // Floating reveal button, matching the settings cog's mousemove reveal.
    const cog = document.createElement('button');
    cog.id = 'scene-flow-cog';
    cog.type = 'button';
    cog.textContent = '🧭';
    cog.tabIndex = -1;
    labelIconShortcut(cog, 'Story Timeline', 'T');
    cog.setAttribute('aria-hidden', 'true');
    let cogTimer: number | null = null;
    const hideCog = (): void => {
        if (cogTimer !== null) window.clearTimeout(cogTimer);
        cogTimer = null;
        cog.classList.remove('is-visible');
        cog.tabIndex = -1;
        cog.setAttribute('aria-hidden', 'true');
    };
    const scheduleCogHide = (): void => {
        if (cogTimer !== null) window.clearTimeout(cogTimer);
        cogTimer = window.setTimeout(() => {
            if (document.activeElement === cog || cog.matches(':hover')) scheduleCogHide();
            else hideCog();
        }, 2400);
    };
    const showCog = (): void => {
        if (overlay.getAttribute('aria-hidden') === 'false') return;
        cog.classList.add('is-visible');
        cog.tabIndex = 0;
        cog.setAttribute('aria-hidden', 'false');
        scheduleCogHide();
    };
    cog.addEventListener('click', open);
    cog.addEventListener('focus', showCog);
    cog.addEventListener('blur', scheduleCogHide);
    window.addEventListener('mousemove', showCog, { passive: true });
    document.body.appendChild(cog);

    // Label lookups are cached per resource name across renders/gags, since
    // the same sub-scene TTMs get referenced repeatedly.
    const labelCache = new Map<string, readonly TtmTag[]>();

    const clear = (el: HTMLElement): void => {
        while (el.firstChild) el.removeChild(el.firstChild);
    };

    const renderEmpty = (message: string): void => {
        previewGeneration++;
        renderedGagId = null;
        selectedKey = null;
        mountedPreview?.destroy();
        mountedPreview = null;
        title.textContent = 'How it works';
        modal.classList.remove('is-map-home');
        subtitle.textContent = '';
        clear(body);
        clear(links);
        const p = document.createElement('div');
        p.className = 'scene-flow-empty';
        p.textContent = message;
        body.appendChild(p);
    };

    const findScene = (ads: LoadedAdsResource | null | undefined, tagId: number): AdsScene | undefined =>
        (ads?.scenes || []).find((s) => s.tagId?.id === tagId);
    const gagName = (gag: GagRef | undefined): string => {
        if (!gag) return '';
        if (gag.script === 'POSE') return 'Johnny pauses';
        try {
            const ads = resolveEntry(gag.script) as LoadedAdsResource | null | undefined;
            return findScene(ads, gag.tagId)?.tagId?.description || `${gag.script} #${gag.tagId}`;
        } catch {
            return `${gag.script} #${gag.tagId}`;
        }
    };

    const renderStoryTimeline = (status: DebugSequenceStatus): HTMLElement | null => {
        const live = liveSpot(status);
        if (!step || step.followLive) followLive(status);
        const currentStep = step!;
        title.textContent = 'Story timeline';
        subtitle.textContent = clockDescription(status);
        // The map is its own screen: a slim header, and the sky and tide go in the diary.
        modal.classList.toggle('is-map-home', currentStep.level !== 'detail' || !currentStep.gag);
        const shell = document.createElement('div');
        shell.className = 'scene-flow-story-shell';
        faceQueue ??= createCardFaceQueue({ resolveEntry, sequenceTools });
        stepperRoot = renderStoryStepper(shell, {
            step: currentStep,
            live,
            visit: visitSequence({
                seen: seenGags,
                active: status.active,
                current: status.current,
                planned: status.preview ? [] : sequenceTools?.snapshot?.() || [],
            }),
            visiting: status?.band ? { day: status.storyDay ?? 1, band: status.band } : null,
            // While visiting, "today" is still the saved day, and the real time of day is not the visit's.
            today: status?.band ? (sequenceTools?.getStoryDay?.() ?? live.day) : live.day,
            nowBand: status?.band ? null : live.band,
            onGoBack:
                typeof sequenceTools?.startRun === 'function' ? () => sequenceTools.startRun!({ mode: 'live' }) : null,
            conditions: clockDescription(status)
                .replace(/^Playing day \d+ · /, '')
                .replace(/^./, (c) => c.toUpperCase()),
            gagName,
            faces: faceQueue,
            onStep: (patch, from = null) => {
                const before = currentStep.level;
                const nextLevel = (patch.level as 'home' | 'detail' | undefined) ?? before;
                const direction = stepDirection(before, nextLevel);
                const leaving = currentStep.gag;
                const lastPlace = currentStep.place;
                const lastDay = currentStep.mapDay;
                if (before === 'home') homeScroll = modal.scrollTop;
                // The map always tracks where Johnny is; a picked scene stays put.
                step = { ...currentStep, ...patch, followLive: nextLevel === 'home' };
                if (patch.gag) step.gag = gagFacts(patch.gag as GagRef) as DescribedGag & { index?: number };
                // One resolved time of day for the Play button, the outline's Play and the preview.
                if (step.level === 'detail' && step.gag) step.band = bandForGag(step.gag, step.band, live.band);
                renderCurrent();
                if (('place' in patch && patch.place) || ('mapDay' in patch && patch.mapDay)) {
                    // Opening a place moves on to its list: the panel may be below the map or a
                    // long way on in reading order.
                    focusKey('place-panel');
                    // Only where the diary is stacked under the map: beside it, scrolling would push the chips off the top.
                    if (!window.matchMedia?.('(min-width: 1180px)')?.matches) {
                        modal.querySelector('.island-map-panel')?.scrollIntoView?.({ block: 'nearest' });
                    }
                } else if ('mapDay' in patch) focusKey(`day:${lastDay ?? ''}`);
                else if ('place' in patch) focusKey(`place:${lastPlace ?? ''}`);
                if (step.level !== before) {
                    // A new screen: the scene starts at its top; the map returns to where it was,
                    // with focus on the card that was open.
                    modal.scrollTop = step.level === 'home' ? homeScroll : 0;
                    if (step.level === 'home' && leaving) {
                        focusKey(
                            `card:${leaving.script}:${leaving.tagId}`,
                            leaving.keyDay ? `day:${leaving.keyDay}` : `place:${placeForGag(leaving)?.id ?? ''}`,
                        );
                    } else focusKey('back');
                }
                playStepEntrance(stepperRoot, { direction, from });
            },
            onLive: () => {
                const before = currentStep.level;
                if (before === 'home') homeScroll = modal.scrollTop;
                followLive(sequenceTools?.status?.() ?? status, 'detail');
                renderCurrent();
                if (before === 'home') modal.scrollTop = 0;
                focusKey('back');
                playStepEntrance(stepperRoot, { direction: stepDirection(before, step!.level) });
            },
            onPlayGag: typeof sequenceTools?.startRun === 'function' ? playGag : null,
        });
        body.appendChild(shell);
        if (step!.level !== 'detail' || !step!.gag) {
            renderAbout(live.gag?.script);
            return null;
        }

        const detail = document.createElement('section');
        detail.className = 'scene-flow-matrix-detail';
        const detailHeading = document.createElement('div');
        detailHeading.className = 'scene-flow-matrix-detail-heading';
        const detailLabel = document.createElement('span');
        detailLabel.textContent = 'HOW THIS GAG UNFOLDS';
        const isLive = live.gag && step!.gag.script === live.gag.script && step!.gag.tagId === live.gag.tagId;
        const detailName = document.createElement('strong');
        const detailRole = isLive
            ? 'LIVE GAG'
            : step!.gag.index
              ? `GAG ${step!.gag.index} OF ${status.total}`
              : 'POSSIBLE GAG';
        detailName.textContent = `${gagName(step!.gag)} · ${detailRole}`;
        detailHeading.append(detailLabel, detailName);
        detail.appendChild(detailHeading);
        shell.appendChild(detail);
        return detail;
    };

    const linkTo = (href: string, text: string): HTMLAnchorElement => {
        const link = document.createElement('a');
        link.className = 'scene-flow-link';
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = text;
        return link;
    };
    // The way into the reverse-engineering behind what is on screen. `adsName` is the script the
    // diagram link is for; fillers such as a pause have none.
    const sourceLinks = (adsName: string | undefined): HTMLAnchorElement[] => [
        ...(/\.ADS$/.test(adsName ?? '')
            ? [linkTo(`${DOCS_BASE}/${adsName}.md`, `See every gag's full flow for ${adsName} (diagram)`)]
            : []),
        linkTo(EXTRACTOR_URL, 'See the code that reads this straight from the original data'),
        linkTo(METHODOLOGY_URL, 'How our reverse-engineering works'),
    ];
    const renderLinks = (adsName: string): void => {
        clear(links);
        links.append(...sourceLinks(adsName));
    };
    // On the map those links live in the "About this map" box, with a few lines on how it works.
    const renderAbout = (adsName: string | undefined): void => {
        clear(aboutBody);
        const textLines = [
            'Pick a place on the island to see what happens there, or a flag for one of the eleven story days.',
            'Picking a gag plays it straight away as a short visit. Nothing is saved unless you then choose Stay here.',
            'The chips choose the time of day it plays at, and dim what cannot play then.',
            'Shift-click a gag to see how it unfolds, scene by scene, instead of playing it.',
        ];
        for (const line of textLines) {
            const p = document.createElement('p');
            p.textContent = line;
            aboutBody.appendChild(p);
        }
        aboutBody.append(...sourceLinks(adsName));
    };

    // The gag view: one numbered step per condition ("after walk to bottle"),
    // each listing the scenes it starts or stops. Scenes are buttons; the side
    // panel previews the selected one and can play it. Built from the same
    // extractor as docs/scene-flows, with display tidy-ups only.
    const isLoaderName = (name: string | undefined): boolean => /^load\b/i.test(name || '');
    interface GagOutlineStep {
        guardText: string;
        random: boolean;
        adds: Array<{ key: string; name: string }>;
        stops: Array<{ key: string; name: string }>;
    }
    const gagSteps = (flow: SceneFlowModel): GagOutlineStep[] => {
        const steps: GagOutlineStep[] = [];
        for (const flowStep of flow.steps) {
            for (const branch of [flowStep, ...(flowStep.arms || [])]) {
                // Resource loaders ("LOAD MESSAGE") are setup, not something Johnny does.
                const adds = branch.adds
                    .filter((item) => !isLoaderName(item.name))
                    .map((item) => ({ key: `${item.slot}:${item.tag}`, name: item.name }));
                const stops = branch.stops
                    .filter((item) => !isLoaderName(item.name))
                    .map((item) => ({ key: `${item.slot}:${item.tag}`, name: item.name }));
                if (!adds.length && !stops.length) continue;
                const guardText = describeSceneFlowGuard(branch.guard, { fallThrough: Boolean(branch.fallThrough) });
                const random = Boolean(branch.random);
                const previous = steps.at(-1);
                // Steps that wait on the same thing read as one.
                if (previous && !previous.random && !random && previous.guardText === guardText) {
                    previous.adds.push(...adds);
                    previous.stops.push(...stops);
                    continue;
                }
                steps.push({ guardText, random, adds, stops });
            }
        }
        return steps;
    };
    // Quoted scene names become bold text; ALL-CAPS names are lowered to match the rest.
    const plainName = (name: string): string => (/[a-z]/.test(name) ? name : name.toLowerCase());
    const appendNames = (element: HTMLElement, text: string): void => {
        text.split(/"([^"]*)"/).forEach((part, index) => {
            if (index % 2) {
                const name = document.createElement('strong');
                name.textContent = plainName(part);
                element.appendChild(name);
            } else if (part) {
                element.appendChild(document.createTextNode(part));
            }
        });
    };
    const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

    const renderFlow = (
        adsName: string,
        ads: LoadedAdsResource,
        scene: AdsScene,
        host: HTMLElement,
        restoreKey: string | null = null,
    ): void => {
        const label = buildSceneFlowLabelResolver(ads, resolveEntry as never, labelCache);
        const flow = extractSceneFlow(scene, { label });
        const graph = buildSceneFlowMap(flow);
        const steps = gagSteps(flow);
        previewGeneration++;
        mountedPreview?.destroy();
        mountedPreview = null;
        const storyDay = step?.day ?? sequenceTools?.status?.()?.storyDay ?? sequenceTools?.getStoryDay?.();

        const routeTo = (key: string): string[] => {
            const parents = new Map<string, string | null>([[graph.start, null]]);
            const queue = [graph.start];
            while (queue.length && !parents.has(key)) {
                const from = queue.shift()!;
                for (const edge of graph.edges) {
                    if (edge.from === from && !parents.has(edge.to)) {
                        parents.set(edge.to, from);
                        queue.push(edge.to);
                    }
                }
            }
            if (!parents.has(key)) return [key];
            const path: string[] = [];
            for (let at: string | null | undefined = key; at != null; at = parents.get(at)) path.unshift(at);
            return path;
        };
        const previewRouteTo = (key: string): PreviewRouteStep[] => {
            // Some ADS gags start a resource loader alongside their first
            // animated child. It is a sibling in the graph, so a shortest
            // path to a later scene alone would omit its image setup.
            const loaders = graph.edges
                .filter(
                    (edge) =>
                        edge.from === graph.start &&
                        /^load\b/i.test(graph.nodes.find((node) => node.key === edge.to)?.name || ''),
                )
                .map((edge) => edge.to);
            const route = [...new Set([...loaders, ...routeTo(key).filter((item) => item !== graph.start)])];
            return route.map((item) => {
                const [slot = 0, tag = 0] = item.split(':').map(Number);
                return { slot, tag };
            });
        };

        const sceneKeys = steps.flatMap((item) => item.adds.map((add) => add.key));
        const firstAnimated = sceneKeys.find(
            (key) =>
                !/\b(init|setup|clear|copy|quarky watch)\b/i.test(
                    graph.nodes.find((node) => node.key === key)?.name || '',
                ),
        );
        selectedKey =
            restoreKey && sceneKeys.includes(restoreKey) ? restoreKey : (firstAnimated ?? sceneKeys[0] ?? null);

        const layout = document.createElement('div');
        layout.className = 'scene-flow-gag';
        const list = document.createElement('ol');
        list.className = 'scene-flow-outline';
        list.setAttribute('aria-label', 'This gag as a script');
        const aside = document.createElement('aside');
        aside.className = 'scene-flow-gag-aside';
        const inspector = document.createElement('div');
        inspector.className = 'scene-flow-inspector';
        aside.appendChild(inspector);
        layout.append(list, aside);
        host.appendChild(layout);

        const sceneButtons: Array<{ button: HTMLButtonElement; row: HTMLLIElement; key: string }> = [];
        if (!steps.length) {
            const empty = document.createElement('li');
            empty.className = 'scene-flow-empty';
            empty.textContent = '(no scripted steps for this gag)';
            list.appendChild(empty);
        }
        steps.forEach((item) => {
            const row = document.createElement('li');
            row.className = 'scene-flow-step';
            const guard = document.createElement('div');
            guard.className = 'scene-flow-guard';
            appendNames(guard, sentence(item.guardText));
            const targets = document.createElement('div');
            targets.className = 'scene-flow-targets';
            if (item.random) {
                const lead = document.createElement('span');
                lead.className = 'scene-flow-pick-lead';
                lead.textContent = 'picks one at random:';
                targets.appendChild(lead);
            }
            for (const add of item.adds) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = item.random ? 'scene-flow-pick' : 'scene-flow-target';
                button.dataset.key = add.key;
                button.textContent = plainName(add.name);
                button.addEventListener('click', () => select(add.key));
                targets.appendChild(button);
                sceneButtons.push({ button, row, key: add.key });
            }
            for (const stop of item.stops) {
                const span = document.createElement('span');
                span.className = 'scene-flow-target is-stop';
                span.textContent = `stop ${plainName(stop.name)}`;
                targets.appendChild(span);
            }
            row.append(guard, targets);
            list.appendChild(row);
        });

        function select(key: string | null): void {
            if (!key) return;
            selectedKey = key;
            const route = new Set(routeTo(key));
            for (const { button, row } of sceneButtons) {
                row.classList.remove('is-route', 'is-selected');
                button.classList.remove('is-route');
                button.setAttribute('aria-pressed', 'false');
            }
            for (const { button, row, key: buttonKey } of sceneButtons) {
                if (buttonKey === key) {
                    button.setAttribute('aria-pressed', 'true');
                    row.classList.add('is-selected');
                } else if (route.has(buttonKey)) {
                    button.classList.add('is-route');
                    row.classList.add('is-route');
                }
            }
            const previewRequest = ++previewGeneration;
            mountedPreview?.destroy();
            mountedPreview = null;
            const node = graph.nodes.find((item) => item.key === key);
            const incoming = graph.edges.filter((edge) => edge.to === key && edge.action !== 'stop');
            inspector.replaceChildren();
            const kicker = document.createElement('div');
            kicker.className = 'scene-flow-inspector-kicker';
            kicker.textContent = 'A scene from this gag';
            const name = document.createElement('h3');
            name.textContent = plainName(node?.name || key);
            inspector.append(kicker, name);
            if (incoming.length) {
                const when = document.createElement('p');
                appendNames(when, sentence([...new Set(incoming.map((edge) => edge.guard))].join(' / ')));
                inspector.appendChild(when);
            }
            const [slot = 0, childTag = 0] = key.split(':').map(Number);
            const previewRoute = previewRouteTo(key);
            const stage = document.createElement('div');
            stage.className = 'scene-flow-preview-stage';
            stage.setAttribute('aria-label', `Preview of ${node?.name || key}`);
            const caption = document.createElement('small');
            caption.className = 'scene-flow-preview-caption';
            caption.textContent = 'Preparing an original game animation…';
            inspector.append(stage, caption);
            import('./scene-flow-preview.ts')
                .then(({ mountSceneFlowPreview }) => {
                    if (previewRequest !== previewGeneration || !isOpen || !stage.isConnected) return;
                    mountedPreview = mountSceneFlowPreview({
                        host: stage,
                        resolveEntry,
                        sequenceTools,
                        script: adsName,
                        gagTag: flow.gag.tag,
                        slot,
                        tag: childTag,
                        route: previewRoute,
                        storyDay: storyDay || 1,
                        band: step?.band,
                        onError: () => {
                            caption.textContent = 'Preview unavailable for this scene.';
                        },
                    });
                    caption.textContent = 'Silent preview from the original game';
                })
                .catch(() => {
                    if (previewRequest === previewGeneration)
                        caption.textContent = 'Preview unavailable for this scene.';
                });
            if (typeof sequenceTools?.startRun === 'function') {
                const play = document.createElement('button');
                play.type = 'button';
                play.className = 'scene-flow-play-button';
                play.textContent = '▶ Play this scene now';
                const note = document.createElement('small');
                note.className = 'scene-flow-preview-note';
                note.textContent = 'Runs this gag from here, then the visit carries on.';
                play.addEventListener('click', () => {
                    playScriptScene({
                        script: adsName,
                        gagTag: flow.gag.tag,
                        day: storyDay || 1,
                        key,
                        route: previewRoute,
                        onError: () => {
                            note.textContent = 'This scene could not be started. Try another one.';
                        },
                    });
                });
                inspector.append(play, note);
            }
        }
        select(selectedKey);
        renderLinks(adsName);
    };

    // Controls carry a data-focus key so focus survives the redraws that live updates cause.
    const focusKey = (...keys: Array<string | null | undefined>): void => {
        // The first key that is on screen wins: a card in the list is a place or a day on the map.
        for (const key of keys) {
            const node =
                key &&
                Array.from(modal.querySelectorAll<HTMLElement>('[data-focus]')).find(
                    (item) => item.dataset.focus === key && !(item as HTMLButtonElement).disabled,
                );
            if (node) {
                node.focus({ preventScroll: true });
                return;
            }
        }
    };
    const renderCurrent = (): void => {
        const held = modal.contains(document.activeElement)
            ? ((document.activeElement as HTMLElement | null)?.dataset?.focus ?? null)
            : null;
        renderBody();
        if (held && !modal.contains(document.activeElement)) focusKey(held);
    };
    const renderBody = (): void => {
        const status = sequenceTools?.status?.() ?? null;
        const active = status?.active ?? null;
        if (!status || !active) {
            renderEmpty("Johnny hasn't started a gag yet -- check back once he's up to something.");
            return;
        }
        const oldScrollTop = modal.scrollTop;
        const previousGagId = renderedGagId;
        const previousSceneKey = selectedKey;
        previewGeneration++;
        mountedPreview?.destroy();
        mountedPreview = null;
        clear(body);
        clear(links);
        const detail = renderStoryTimeline(status);
        if (!detail) {
            renderedGagId = null;
            // The list is rebuilt on every live update; keep the viewer's place in it.
            modal.scrollTop = oldScrollTop;
            return;
        }
        const target = step!.gag!;
        renderedGagId = `${target.script}:${target.tagId}`;
        if (target.script === 'POSE') {
            const pause = document.createElement('p');
            pause.className = 'scene-flow-possibility-note';
            pause.textContent = 'Johnny pauses here between gags. Pick a gag above to see its scenes.';
            detail.appendChild(pause);
            modal.scrollTop = oldScrollTop;
            return;
        }

        let ads: LoadedAdsResource | null | undefined;
        try {
            ads = resolveEntry(target.script) as LoadedAdsResource | null | undefined;
        } catch {
            ads = null;
        }
        if (!ads || !Array.isArray(ads.scenes)) {
            const missing = document.createElement('p');
            missing.className = 'scene-flow-possibility-note';
            missing.textContent = "The island's data isn't loaded yet, so this gag cannot be inspected.";
            detail.appendChild(missing);
            return;
        }

        const scene = findScene(ads, target.tagId);
        if (!scene) {
            const missing = document.createElement('p');
            missing.className = 'scene-flow-possibility-note';
            missing.textContent = `Couldn't find gag ${target.tagId} in ${target.script}.`;
            detail.appendChild(missing);
            return;
        }

        renderFlow(target.script, ads, scene, detail, previousGagId === renderedGagId ? previousSceneKey : null);
        modal.scrollTop = oldScrollTop;
    };

    function open(): void {
        if (isOpen || document.querySelector('#settings-overlay[aria-hidden="false"]')) return;
        isOpen = true;
        step = null;
        // Opened afresh: what an earlier pick left on the map is no longer wanted.
        mapToResume = null;
        renderedGagId = null;
        previousFocus = document.activeElement === cog ? null : (document.activeElement as HTMLElement | null);
        releaseBackground = isolateDialog(overlay);
        overlay.style.display = 'flex';
        overlay.setAttribute('aria-hidden', 'false');
        renderCurrent();
        hideCog();
        closeBtn.focus();
    }

    // Live update: re-render whenever the running gag changes, but only while
    // the panel is actually open (no point building DOM nobody can see). Capture
    // the unsubscribe handle (if the controller returns one) so destroy() can
    // detach it.
    const unsubscribeStatus = sequenceTools?.subscribeStatus?.((status) => {
        // The visit is over (it ran out, or was kept with Stay here): nothing to come back from.
        if (temporaryStatus?.band && !status?.band) visitFromTimeline = false;
        // A whole visit is running: that came from the Log, whatever was picked before it.
        if (status?.band && !status.preview) visitFromTimeline = false;
        if (reopenWhenPlaying && status?.active && !status.band) queueMicrotask(reopenMap);
        temporaryStatus = status;
        clockNotice.hidden = !status?.band;
        const band = bandById(status?.band);
        // Three short lines: where you are, how long for, and (only when it contradicts the
        // choice) why the sky differs. Tide is not something the viewer picks, so it is left
        // to the Timeline's own status line.
        clockMessage.replaceChildren();
        if (band) {
            const where = document.createElement('strong');
            where.textContent = `Visiting Day ${status?.storyDay ?? 1} · ${band.label}`;
            const textLines = [
                status?.preview
                    ? 'Just this gag, then back to where you were.'
                    : 'Just this visit, then back to where you were.',
            ];
            if (status?.forceNight && status.band !== 'night') textLines.push('This scene always plays at night.');
            clockMessage.append(
                where,
                ...textLines.map((text) => Object.assign(document.createElement('span'), { textContent: text })),
            );
            for (const line of clockMessage.children) (line as HTMLElement).style.display = 'block';
        }
        if (status?.current === 0 && !status.active) seenGags = [];
        // The visit's own gags only: a single-gag preview is not part of it, and going back to
        // an earlier gag replaces what was recorded from there on.
        if (status?.active && !status.preview) {
            seenGags = seenGags.filter(
                (gag) => gag.index != null && status.current != null && gag.index < status.current,
            );
            seenGags.push({ ...status.active, index: status.current });
        }
        if (isOpen) renderCurrent();
    });

    // Tear down every global hook this panel installed: the window listeners
    // (keydown/mousemove), the status subscription, the pending cog-hide timer,
    // and the DOM nodes appended to <head>/<body>. It's a singleton today, so
    // this is hygiene — but it keeps the panel safe to re-create (e.g. in tests
    // or a future multi-instance host) without leaking listeners.
    const destroy = (): void => {
        releaseBackground?.();
        releaseBackground = null;
        faceQueue?.destroy();
        faceQueue = null;
        stepperStyle.remove();
        previewGeneration++;
        mountedPreview?.destroy();
        mountedPreview = null;
        window.removeEventListener('keydown', onKeydown);
        window.removeEventListener('mousemove', showCog);
        if (cogTimer !== null) window.clearTimeout(cogTimer);
        cogTimer = null;
        if (typeof unsubscribeStatus === 'function') unsubscribeStatus();
        style.remove();
        overlay.remove();
        cog.remove();
        clockNotice.remove();
    };

    return { open, close, destroy };
}
