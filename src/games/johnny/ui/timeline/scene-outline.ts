import {
    buildSceneFlowLabelResolver,
    describeSceneFlowGuard,
    extractSceneFlow,
    type SceneFlowModel,
} from '../../../../dgds/scripting/scene-flow.ts';
import type { AdsScene, LoadedAdsResource } from '../../../../dgds/resources/ads.ts';
import type { TtmTag } from '../../../../dgds/resources/ttm.ts';
import type { PreviewRouteStep } from '../../../../dgds/scripting/runtime.ts';
import type { GagRef } from '../../story-steps.ts';
import { ownerDoc } from '../dom-context.ts';
import { buildSceneFlowMap } from '../scene-flow-graph.ts';
import type { PreviewTitleStateProvider } from '../preview-runtime.ts';
import type { PreferencesStore } from '../../state/preferences-store.ts';

export interface ChildSceneRunRequest {
    mode: 'preview-child';
    script: string;
    tagId: number;
    storyDay: number;
    band?: string | null;
    slot: number;
    childTag: number;
    route?: readonly PreviewRouteStep[];
}

export interface SceneOutlineSequenceTools extends PreviewTitleStateProvider {
    status?: () => { readonly storyDay?: number } | null;
    getStoryDay?: () => number;
    startRun?: (request: ChildSceneRunRequest) => unknown;
}

const REPO_URL = 'https://github.com/khawkins98/johnny_web';
// The git ref the "see the source / docs" links point at. `main` is correct once
// this branch is merged; kept as a single named constant so it's a one-line
// change if we ever need to pin these deep links to a tag/commit instead.
const DOCS_REF = 'main';
const DOCS_BASE = `${REPO_URL}/blob/${DOCS_REF}/docs/scene-flows`;
const EXTRACTOR_URL = `${REPO_URL}/blob/${DOCS_REF}/src/dgds/scripting/scene-flow.ts`;
const METHODOLOGY_URL = `${REPO_URL}/blob/${DOCS_REF}/tools/faithfulness-oracle/METHODOLOGY.md`;

interface GagOutlineStep {
    guardText: string;
    random: boolean;
    adds: Array<{ key: string; name: string }>;
    stops: Array<{ key: string; name: string }>;
}

interface SceneOutlineOptions {
    resolveEntry: (name: string) => unknown;
    sequenceTools?: SceneOutlineSequenceTools | null;
    preferences: PreferencesStore;
    isPanelOpen: () => boolean;
    onAfterPlayChild?: () => void;
}

interface SceneOutlineRenderParams {
    detail: HTMLElement;
    linksHost: HTMLElement;
    target: GagRef;
    day?: number;
    band?: string | null;
}

interface SceneOutlineHandle {
    renderDetail: (params: SceneOutlineRenderParams) => 'rendered' | 'pose' | 'missing';
    cancelPreview: () => void;
    resetSelection: () => void;
    clearRenderedGag: () => void;
    destroy: () => void;
}

export const isLoaderName = (name: string | undefined): boolean => /^load\b/i.test(name || '');

function findAdsScene(ads: LoadedAdsResource | null | undefined, tagId: number): AdsScene | undefined {
    return (ads?.scenes || []).find((s) => s.tagId?.id === tagId);
}

export function describeGagName(resolveEntry: (name: string) => unknown, gag: GagRef | undefined): string {
    if (!gag) return '';
    if (gag.script === 'POSE') return 'Johnny pauses';
    try {
        const ads = resolveEntry(gag.script) as LoadedAdsResource | null | undefined;
        return findAdsScene(ads, gag.tagId)?.tagId?.description || `${gag.script} #${gag.tagId}`;
    } catch {
        return `${gag.script} #${gag.tagId}`;
    }
}

const linkTo = (href: string, text: string, doc: Document): HTMLAnchorElement => {
    const link = doc.createElement('a');
    link.className = 'scene-flow-link';
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = text;
    return link;
};

/** Build external diagram, extractor source, and methodology links for an ADS gag. */
export function renderSourceLinks(adsName: string | undefined, doc?: Document | null): HTMLAnchorElement[] {
    const resolvedDoc = ownerDoc(doc);
    return [
        ...(/\.ADS$/.test(adsName ?? '') && adsName
            ? [
                  linkTo(
                      `${DOCS_BASE}/${encodeURIComponent(adsName)}.md`,
                      `See every gag's full flow for ${adsName} (diagram)`,
                      resolvedDoc,
                  ),
              ]
            : []),
        linkTo(EXTRACTOR_URL, 'See the code that reads this straight from the original data', resolvedDoc),
        linkTo(METHODOLOGY_URL, 'How our reverse-engineering works', resolvedDoc),
    ];
}

/** Extract user-visible outline steps from an ADS scene flow, hiding loaders and merging equal guards. */
export function extractGagOutlineSteps(flow: SceneFlowModel): GagOutlineStep[] {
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
}

// Quoted scene names become bold text; ALL-CAPS names are lowered to match the rest.
export const plainName = (name: string): string => (/[a-z]/.test(name) ? name : name.toLowerCase());

export function appendNames(element: HTMLElement, text: string): void {
    const doc = ownerDoc(element);
    text.split(/"([^"]*)"/).forEach((part, index) => {
        if (index % 2) {
            const name = doc.createElement('strong');
            name.textContent = plainName(part);
            element.appendChild(name);
        } else if (part) {
            element.appendChild(doc.createTextNode(part));
        }
    });
}

export const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Renders a gag's ADS script outline, BFS route highlighting, live child-scene
 * preview (loaded dynamically), and "Play this scene now" action.
 */
export function createSceneOutline({
    resolveEntry,
    sequenceTools = null,
    preferences,
    isPanelOpen,
    onAfterPlayChild,
}: SceneOutlineOptions): SceneOutlineHandle {
    // Label lookups are cached per resource name across renders/gags, since
    // the same sub-scene TTMs get referenced repeatedly.
    const labelCache = new Map<string, readonly TtmTag[]>();
    let selectedKey: string | null = null;
    let renderedGagId: string | null = null;
    let mountedPreview: { destroy: () => void } | null = null;
    let previewGeneration = 0;
    let destroyed = false;

    const cancelPreview = (): void => {
        previewGeneration++;
        mountedPreview?.destroy();
        mountedPreview = null;
    };

    const resetSelection = (): void => {
        renderedGagId = null;
        selectedKey = null;
        cancelPreview();
    };

    const clearRenderedGag = (): void => {
        renderedGagId = null;
        cancelPreview();
    };

    const renderFlow = (
        adsName: string,
        ads: LoadedAdsResource,
        scene: AdsScene,
        host: HTMLElement,
        linksHost: HTMLElement,
        day: number | undefined,
        band: string | null | undefined,
        restoreKey: string | null = null,
    ): void => {
        const label = buildSceneFlowLabelResolver(
            ads,
            (name) => {
                const entry = resolveEntry(name);
                return entry && typeof entry === 'object' && 'tags' in entry
                    ? (entry as { tags?: readonly TtmTag[] })
                    : null;
            },
            labelCache,
        );
        const flow = extractSceneFlow(scene, { label });
        const graph = buildSceneFlowMap(flow);
        const steps = extractGagOutlineSteps(flow);
        cancelPreview();
        const storyDay = day ?? sequenceTools?.status?.()?.storyDay ?? sequenceTools?.getStoryDay?.();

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

        const doc = ownerDoc(host);
        const layout = doc.createElement('div');
        layout.className = 'scene-flow-gag';
        const list = doc.createElement('ol');
        list.className = 'scene-flow-outline';
        list.setAttribute('aria-label', 'This gag as a script');
        const aside = doc.createElement('aside');
        aside.className = 'scene-flow-gag-aside';
        const inspector = doc.createElement('div');
        inspector.className = 'scene-flow-inspector';
        aside.appendChild(inspector);
        layout.append(list, aside);
        host.appendChild(layout);

        const sceneButtons: Array<{ button: HTMLButtonElement; row: HTMLLIElement; key: string }> = [];
        if (!steps.length) {
            const empty = doc.createElement('li');
            empty.className = 'scene-flow-empty';
            empty.textContent = '(no scripted steps for this gag)';
            list.appendChild(empty);
        }
        steps.forEach((item) => {
            const row = doc.createElement('li');
            row.className = 'scene-flow-step';
            const guard = doc.createElement('div');
            guard.className = 'scene-flow-guard';
            appendNames(guard, sentence(item.guardText));
            const targets = doc.createElement('div');
            targets.className = 'scene-flow-targets';
            if (item.random) {
                const lead = doc.createElement('span');
                lead.className = 'scene-flow-pick-lead';
                lead.textContent = 'picks one at random:';
                targets.appendChild(lead);
            }
            for (const add of item.adds) {
                const button = doc.createElement('button');
                button.type = 'button';
                button.className = item.random ? 'scene-flow-pick' : 'scene-flow-target';
                button.dataset.key = add.key;
                button.dataset.focus = `outline:${add.key}`;
                button.textContent = plainName(add.name);
                button.addEventListener('click', () => select(add.key));
                targets.appendChild(button);
                sceneButtons.push({ button, row, key: add.key });
            }
            for (const stop of item.stops) {
                const span = doc.createElement('span');
                span.className = 'scene-flow-target is-stop';
                span.textContent = `stop ${plainName(stop.name)}`;
                targets.appendChild(span);
            }
            row.append(guard, targets);
            list.appendChild(row);
        });

        function select(key: string | null): void {
            if (!key || destroyed) return;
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
            const kicker = doc.createElement('div');
            kicker.className = 'scene-flow-inspector-kicker';
            kicker.textContent = 'A scene from this gag';
            const name = doc.createElement('h3');
            name.textContent = plainName(node?.name || key);
            inspector.append(kicker, name);
            if (incoming.length) {
                const when = doc.createElement('p');
                appendNames(when, sentence([...new Set(incoming.map((edge) => edge.guard))].join(' / ')));
                inspector.appendChild(when);
            }
            const [slot = 0, childTag = 0] = key.split(':').map(Number);
            const previewRoute = previewRouteTo(key);
            const stage = doc.createElement('div');
            stage.className = 'scene-flow-preview-stage';
            stage.setAttribute('aria-label', `Preview of ${node?.name || key}`);
            const caption = doc.createElement('small');
            caption.className = 'scene-flow-preview-caption';
            caption.textContent = 'Preparing an original game animation…';
            inspector.append(stage, caption);
            import('../scene-flow-preview.ts')
                .then(({ mountSceneFlowPreview }) => {
                    if (destroyed || previewRequest !== previewGeneration || !isPanelOpen() || !stage.isConnected) {
                        return;
                    }
                    caption.textContent = 'Silent preview from the original game';
                    mountedPreview = mountSceneFlowPreview({
                        host: stage,
                        resolveEntry,
                        sequenceTools,
                        preferences,
                        script: adsName,
                        gagTag: flow.gag.tag,
                        slot,
                        tag: childTag,
                        route: previewRoute,
                        storyDay: storyDay || 1,
                        band,
                        onError: () => {
                            caption.textContent = 'Preview unavailable for this scene.';
                        },
                    });
                })
                .catch(() => {
                    if (!destroyed && previewRequest === previewGeneration) {
                        caption.textContent = 'Preview unavailable for this scene.';
                    }
                });
            if (typeof sequenceTools?.startRun === 'function') {
                const play = doc.createElement('button');
                play.type = 'button';
                play.className = 'scene-flow-play-button';
                play.dataset.focus = 'outline-play';
                play.textContent = '▶ Play this scene now';
                const note = doc.createElement('small');
                note.className = 'scene-flow-preview-note';
                note.textContent = 'Runs this gag from here, then the visit carries on.';
                play.addEventListener('click', () => {
                    const [playSlot, playTag] = key.split(':').map(Number);
                    if (
                        typeof sequenceTools?.startRun !== 'function' ||
                        playSlot === undefined ||
                        playTag === undefined ||
                        !Number.isInteger(playSlot) ||
                        !Number.isInteger(playTag)
                    ) {
                        note.textContent = 'This scene could not be started. Try another one.';
                        return;
                    }
                    try {
                        sequenceTools.startRun({
                            mode: 'preview-child',
                            script: adsName,
                            tagId: flow.gag.tag,
                            storyDay: storyDay || 1,
                            band,
                            slot: playSlot,
                            childTag: playTag,
                            route: previewRoute,
                        });
                        onAfterPlayChild?.();
                    } catch {
                        note.textContent = 'This scene could not be started. Try another one.';
                    }
                });
                inspector.append(play, note);
            }
        }
        select(selectedKey);
        linksHost.replaceChildren(...renderSourceLinks(adsName, ownerDoc(linksHost)));
    };

    const renderDetail = ({
        detail,
        linksHost,
        target,
        day,
        band,
    }: SceneOutlineRenderParams): 'rendered' | 'pose' | 'missing' => {
        if (destroyed) return 'missing';
        const doc = ownerDoc(detail);
        const previousGagId = renderedGagId;
        const previousSceneKey = selectedKey;
        cancelPreview();
        renderedGagId = `${target.script}:${target.tagId}`;
        if (target.script === 'POSE') {
            const pause = doc.createElement('p');
            pause.className = 'scene-flow-possibility-note';
            pause.textContent = 'Johnny pauses here between gags. Pick a gag above to see its scenes.';
            detail.appendChild(pause);
            return 'pose';
        }

        let ads: LoadedAdsResource | null | undefined;
        try {
            ads = resolveEntry(target.script) as LoadedAdsResource | null | undefined;
        } catch {
            ads = null;
        }
        if (!ads || !Array.isArray(ads.scenes)) {
            const missing = doc.createElement('p');
            missing.className = 'scene-flow-possibility-note';
            missing.textContent = "The island's data isn't loaded yet, so this gag cannot be inspected.";
            detail.appendChild(missing);
            return 'missing';
        }

        const scene = findAdsScene(ads, target.tagId);
        if (!scene) {
            const missing = doc.createElement('p');
            missing.className = 'scene-flow-possibility-note';
            missing.textContent = `Couldn't find gag ${target.tagId} in ${target.script}.`;
            detail.appendChild(missing);
            return 'missing';
        }

        renderFlow(
            target.script,
            ads,
            scene,
            detail,
            linksHost,
            day,
            band,
            previousGagId === renderedGagId ? previousSceneKey : null,
        );
        return 'rendered';
    };

    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        resetSelection();
        labelCache.clear();
    };

    return {
        renderDetail,
        cancelPreview,
        resetSelection,
        clearRenderedGag,
        destroy,
    };
}
