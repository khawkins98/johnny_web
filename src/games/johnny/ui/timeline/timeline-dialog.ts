import type { DgdsTitleState } from '../../../../dgds/scripting/runtime.ts';
import { isTextInput } from '../../../../dgds/hosts/dom-input.ts';
import {
    bandForGag,
    bandForPhase,
    gagFacts,
    visitSequence,
    type DescribedGag,
    type GagFactsResult,
    type GagRef,
    type VisitGagInput,
} from '../../story-steps.ts';
import { placeForGag } from '../../island-places.ts';
import { DEFAULT_START_TIME } from '../../start-time.ts';
import type { PreferencesStore } from '../../state/preferences-store.ts';
import type { JohnnyUIState } from '../../state/ui-events.ts';
import { isolateDialog } from '../dialog-background.ts';
import { labelIconShortcut } from '../icon-tooltip.ts';
import { renderStoryStepper, type StepperState } from '../story-stepper.ts';
import { playStepEntrance, stepDirection } from '../story-step-motion.ts';
import { createCardFaceQueue, type CardFaceQueue } from '../story-card-faces.ts';
import {
    createClockNotice,
    describeClockConditions,
    type TimelineRunRequest,
    type TimelineStatus,
} from './clock-notice.ts';
import { createSceneOutline, describeGagName, renderSourceLinks } from './scene-outline.ts';

export interface SceneFlowSequenceTools {
    status?: () => TimelineStatus | null;
    subscribeStatus?: (listener: (status: TimelineStatus | null) => void) => (() => void) | void;
    startRun?: (request: TimelineRunRequest) => unknown;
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

export interface CreateTimelineDialogOptions {
    resolveEntry?: (name: string) => unknown;
    sequenceTools?: SceneFlowSequenceTools | null;
    preferences: PreferencesStore;
    uiState: JohnnyUIState;
}

type PanelStepState = StepperState & {
    followLive?: boolean;
    gag: (DescribedGag & { index?: number }) | null;
};

/**
 * Story Timeline dialog shell, floating compass button, map/stepper orchestration,
 * and `uiState.activeDialog` coordination.
 */
export function createTimelineDialog({
    resolveEntry = () => null,
    sequenceTools = null,
    preferences,
    uiState,
}: CreateTimelineDialogOptions): SceneFlowPanelHandle {
    const overlay = document.createElement('div');
    overlay.id = 'scene-flow-overlay';
    overlay.style.display = 'none';
    overlay.setAttribute('aria-hidden', 'true');

    const modal = document.createElement('div');
    modal.id = 'scene-flow-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'scene-flow-title');

    const closeBtn = document.createElement('button');
    closeBtn.className = 'scene-flow-close';
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Close story timeline');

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

    const title = document.createElement('h2');
    title.id = 'scene-flow-title';
    header.appendChild(title);
    modal.appendChild(header);

    const subtitle = document.createElement('div');
    subtitle.id = 'scene-flow-subtitle';
    modal.appendChild(subtitle);

    const body = document.createElement('div');
    modal.appendChild(body);

    const links = document.createElement('div');
    links.className = 'scene-flow-links';
    modal.appendChild(links);

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    // Floating reveal button, matching the settings cog's mousemove reveal.
    const cog = document.createElement('button');
    cog.id = 'scene-flow-cog';
    cog.type = 'button';
    cog.textContent = '🧭';
    cog.tabIndex = -1;
    labelIconShortcut(cog, 'Story Timeline', 'T');
    cog.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cog);

    let previousFocus: HTMLElement | null = null;
    let releaseBackground: (() => void) | null = null;
    let isOpen = false;
    let destroyed = false;
    let cogTimer: number | null = null;
    let seenGags: Array<GagRef & { index?: number }> = [];
    // `step` is where the viewer is: the island map ('home') or one scene ('detail'), with the
    // chosen time of day. While `followLive` holds it tracks Johnny.
    let step: PanelStepState | null = null;
    // Where the map screen was scrolled to, so coming back from a scene returns there.
    let homeScroll = 0;
    let stepperRoot: HTMLElement | null = null;
    let faceQueue: CardFaceQueue | null = null;
    const activeObservers = new Set<{ disconnect: () => void }>();

    const disconnectObservers = (): void => {
        for (const observer of activeObservers) {
            observer.disconnect();
        }
        activeObservers.clear();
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

    const clockNotice = createClockNotice({
        preferences,
        getStatus: () => sequenceTools?.status?.() ?? null,
        startRun: (request) => sequenceTools?.startRun?.(request),
        keepVisit: () => sequenceTools?.keepVisit?.(),
        onReturnToMap: (resume) => {
            open();
            if (!isOpen || !step || !resume) return;
            Object.assign(step, resume);
            renderCurrent();
            focusKey(step.place ? `place:${step.place}` : step.mapDay ? `day:${step.mapDay}` : null);
        },
    });

    const close = (): void => {
        if (!isOpen) {
            if (uiState.getState().activeDialog === 'timeline') {
                uiState.setActiveDialog('none');
            }
            return;
        }
        isOpen = false;
        about.open = false;
        disconnectObservers();
        sceneOutline.cancelPreview();
        overlay.style.display = 'none';
        overlay.setAttribute('aria-hidden', 'true');
        releaseBackground?.();
        releaseBackground = null;
        const focusTarget = previousFocus;
        previousFocus = null;
        const activeDialog = uiState.getState().activeDialog;
        if (!destroyed && (activeDialog === 'timeline' || activeDialog === 'none')) {
            focusTarget?.focus?.();
        }
        if (activeDialog === 'timeline') {
            uiState.setActiveDialog('none');
        }
    };

    const sceneOutline = createSceneOutline({
        resolveEntry,
        sequenceTools,
        isPanelOpen: () => isOpen,
        onAfterPlayChild: () => {
            clockNotice.markChildVisit();
            close();
        },
    });

    const hideCog = (): void => {
        if (cogTimer !== null) window.clearTimeout(cogTimer);
        cogTimer = null;
        cog.classList.remove('is-visible');
        cog.tabIndex = -1;
        cog.setAttribute('aria-hidden', 'true');
    };

    const scheduleCogHide = (): void => {
        if (cogTimer !== null) window.clearTimeout(cogTimer);
        cogTimer = null;
        if (destroyed) return;
        cogTimer = window.setTimeout(() => {
            if (destroyed) return;
            if (document.activeElement === cog || cog.matches(':hover')) scheduleCogHide();
            else hideCog();
        }, 2400);
    };

    const showCog = (): void => {
        if (destroyed || isOpen) return;
        cog.classList.add('is-visible');
        cog.tabIndex = 0;
        cog.setAttribute('aria-hidden', 'false');
        scheduleCogHide();
    };

    const liveSpot = (status: TimelineStatus) => ({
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
    const followLive = (status: TimelineStatus, level: 'home' | 'detail' = step?.level ?? 'home'): void => {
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
            clockNotice.markVisit(
                step?.level === 'home'
                    ? { filter: step.filter ?? null, place: step.place ?? null, mapDay: step.mapDay ?? null }
                    : null,
            );
            close();
            return true;
        } catch {
            return false;
        }
    };

    const gagName = (gag: GagRef | undefined): string => describeGagName(resolveEntry, gag);

    // On the map those links live in the "About this map" box, with a few lines on how it works.
    const renderAbout = (adsName: string | undefined): void => {
        aboutBody.replaceChildren();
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
        aboutBody.append(...renderSourceLinks(adsName));
    };

    const renderEmpty = (message: string): void => {
        disconnectObservers();
        sceneOutline.resetSelection();
        title.textContent = 'How it works';
        modal.classList.remove('is-map-home');
        subtitle.textContent = '';
        body.replaceChildren();
        links.replaceChildren();
        const p = document.createElement('div');
        p.className = 'scene-flow-empty';
        p.textContent = message;
        body.appendChild(p);
    };

    const renderStoryTimeline = (status: TimelineStatus): HTMLElement | null => {
        const live = liveSpot(status);
        if (!step || step.followLive) followLive(status);
        const currentStep = step!;
        title.textContent = 'Story timeline';
        const clockText = describeClockConditions(status, preferences);
        subtitle.textContent = clockText;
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
            conditions: clockText.replace(/^Playing day \d+ · /, '').replace(/^./, (c) => c.toUpperCase()),
            gagName,
            faces: faceQueue,
            onObserver: (observer) => activeObservers.add(observer),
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

    const renderBody = (): void => {
        const status = sequenceTools?.status?.() ?? null;
        const active = status?.active ?? null;
        if (!status || !active) {
            renderEmpty("Johnny hasn't started a gag yet -- check back once he's up to something.");
            return;
        }
        const oldScrollTop = modal.scrollTop;
        disconnectObservers();
        sceneOutline.cancelPreview();
        body.replaceChildren();
        links.replaceChildren();
        const detail = renderStoryTimeline(status);
        if (!detail) {
            sceneOutline.clearRenderedGag();
            // The list is rebuilt on every live update; keep the viewer's place in it.
            modal.scrollTop = oldScrollTop;
            return;
        }
        const target = step!.gag!;
        const outcome = sceneOutline.renderDetail({
            detail,
            linksHost: links,
            target,
            day: step?.day,
            band: step?.band,
        });
        if (outcome !== 'missing') {
            modal.scrollTop = oldScrollTop;
        }
    };

    function renderCurrent(): void {
        const held = modal.contains(document.activeElement)
            ? ((document.activeElement as HTMLElement | null)?.dataset?.focus ?? null)
            : null;
        renderBody();
        if (held && !modal.contains(document.activeElement)) focusKey(held);
    }

    function open(): void {
        if (destroyed || isOpen || uiState.getState().activeDialog !== 'none') return;
        previousFocus = document.activeElement === cog ? null : (document.activeElement as HTMLElement | null);
        isOpen = true;
        step = null;
        // Opened afresh: what an earlier pick left on the map is no longer wanted.
        clockNotice.clearResume();
        sceneOutline.resetSelection();
        uiState.setActiveDialog('timeline');
        releaseBackground = isolateDialog(overlay);
        overlay.style.display = 'flex';
        overlay.setAttribute('aria-hidden', 'false');
        renderCurrent();
        hideCog();
        closeBtn.focus();
    }

    const onOverlayClick = (event: MouseEvent): void => {
        // A click anywhere else puts the About box away.
        if (about.open && event.target instanceof Node && !about.contains(event.target)) about.open = false;
        if (event.target === overlay) close();
    };

    // Named so destroy() can remove it (window listeners outlive the modal DOM).
    const onKeydown = (e: KeyboardEvent): void => {
        if (destroyed) return;
        if (e.key === 'Escape' && isOpen) {
            // Esc closes the About box first, and the Timeline only when it is already closed.
            if (about.open) {
                about.open = false;
                aboutSummary.focus();
                return;
            }
            close();
            return;
        }
        if (e.key !== 't' && e.key !== 'T') return;
        if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
        if (isTextInput(e.target)) return;
        const activeDialog = uiState.getState().activeDialog;
        if (activeDialog !== 'none' && activeDialog !== 'timeline') return;
        e.preventDefault();
        if (isOpen) close();
        else open();
    };

    closeBtn.addEventListener('click', close);
    cog.addEventListener('click', open);
    cog.addEventListener('focus', showCog);
    cog.addEventListener('blur', scheduleCogHide);
    window.addEventListener('mousemove', showCog, { passive: true });
    overlay.addEventListener('click', onOverlayClick);
    window.addEventListener('keydown', onKeydown);

    const unsubscribeActiveDialog = uiState.on('activeDialog', (dialog) => {
        if (isOpen && dialog !== 'timeline') {
            close();
        }
    });

    // Live update: re-render whenever the running gag changes, but only while
    // the panel is actually open (no point building DOM nobody can see). Capture
    // the unsubscribe handle (if the controller returns one) so destroy() can
    // detach it.
    const unsubscribeStatus = sequenceTools?.subscribeStatus?.((status) => {
        clockNotice.update(status);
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
    // and the DOM nodes appended to <body>.
    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        close();
        disconnectObservers();
        hideCog();
        unsubscribeActiveDialog();
        if (typeof unsubscribeStatus === 'function') unsubscribeStatus();
        faceQueue?.destroy();
        faceQueue = null;
        sceneOutline.destroy();
        clockNotice.destroy();
        closeBtn.removeEventListener('click', close);
        cog.removeEventListener('click', open);
        cog.removeEventListener('focus', showCog);
        cog.removeEventListener('blur', scheduleCogHide);
        window.removeEventListener('mousemove', showCog);
        overlay.removeEventListener('click', onOverlayClick);
        window.removeEventListener('keydown', onKeydown);
        overlay.remove();
        cog.remove();
    };

    return { open, close, destroy };
}
