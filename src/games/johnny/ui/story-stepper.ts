/**
 * story-stepper.ts — the story timeline in two screens: pick what to watch, then
 * (only if it matters) what time of day.
 *
 * Home is a beach scene (see island-map.ts): a fold-out map of the island holding the 40
 * everyday gags, eleven flags for the story days, and a diary of the visit in progress. The
 * day changes only which story scene plays and the time of day only matters for a
 * dozen gags, so neither is a step of its own; time of day is a choice on the scene.
 *
 * The panel owns the state ({ level, day, band, gag, filter }); this module renders
 * the current screen and reports choices through callbacks.
 */
import {
    TIDE_BANDS,
    bandById,
    bandForGag,
    bandsFor,
    describeWhenItPlays,
    type DescribedGag,
    type GagFactsResult,
    type GagRef,
    type TideBand,
    type VisitStep,
} from '../story-steps.ts';
import { CARD_HEIGHT, CARD_WIDTH, paintCardFace, type CardFaceQueue } from './story-card-faces.ts';
import { DEFAULT_START_TIME, bandClockRanges } from '../start-time.ts';
import { ownerDoc, ownerWin } from './dom-context.ts';
import { renderIslandMap } from './island-map.ts';

const pad = (value: number | null | undefined): string => String(value ?? 0).padStart(2, '0');

/**
 * A card button with a painted face. The real frame fills in when the face
 * queue has rendered it.
 */
function cardButton({
    gag,
    name,
    kicker,
    live = false,
    badge = null,
    faces,
    label,
    onClick,
    priority = false,
    onObserver,
    doc,
}: {
    gag: DescribedGag;
    name: string;
    kicker: string;
    live?: boolean;
    badge?: string | null;
    faces?: CardFaceQueue | null;
    label: string;
    onClick?: ((event: MouseEvent) => void) | null;
    priority?: boolean;
    onObserver?: ((observer: { disconnect: () => void }) => void) | null;
    doc?: Document;
}): HTMLElement {
    const resolvedDoc = ownerDoc(doc);
    const win = ownerWin(resolvedDoc);
    const button = resolvedDoc.createElement(onClick ? 'button' : 'div');
    if (onClick) {
        (button as HTMLButtonElement).type = 'button';
        button.addEventListener('click', onClick as EventListener);
        // Lets the panel put focus back on this card after it redraws.
        button.dataset.focus = `card:${gag.script}:${gag.tagId}`;
    } else button.setAttribute('role', 'img');
    button.className = 'story-steps-card';
    button.setAttribute('aria-label', label);
    const canvas = resolvedDoc.createElement('canvas');
    canvas.width = CARD_WIDTH;
    canvas.height = CARD_HEIGHT;
    canvas.setAttribute('aria-hidden', 'true');
    button.appendChild(canvas);
    if (badge) {
        const tag = resolvedDoc.createElement('span');
        tag.className = 'story-steps-badge';
        tag.textContent = badge;
        tag.setAttribute('aria-hidden', 'true');
        button.appendChild(tag);
    }
    const context = canvas.getContext?.('2d');
    let image: Parameters<typeof paintCardFace>[1]['image'] = null;
    const paint = (): void => {
        if (!context) return;
        context.clearRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
        paintCardFace(context, {
            name,
            kicker,
            image,
            script: gag.script,
            final: gag.final,
            keyDay: gag.keyDay,
            live,
        });
    };
    paint();
    // Only render a real frame once the card is (nearly) on screen, and drop the
    // request if the card has gone by the time its turn comes.
    const requestFace = (): void => {
        faces?.request(
            gag,
            (frame) => {
                if (!frame) return;
                image = frame;
                paint();
            },
            { wanted: () => button.isConnected },
        );
        if (priority) faces?.prioritize(gag);
    };
    const IntersectionObserverCtor =
        typeof (win as Window & typeof globalThis).IntersectionObserver === 'function'
            ? (win as Window & typeof globalThis).IntersectionObserver
            : typeof IntersectionObserver === 'function'
              ? IntersectionObserver
              : null;
    if (priority || !IntersectionObserverCtor) requestFace();
    else {
        const observer = new IntersectionObserverCtor(
            (entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return;
                observer.disconnect();
                requestFace();
            },
            { rootMargin: '200px' },
        );
        observer.observe(button);
        onObserver?.(observer);
    }
    // Repaint if the browser resolves a delayed system-font fallback.
    resolvedDoc.fonts?.ready?.then(paint).catch(() => {});
    return button;
}

export interface StepperState {
    level: 'home' | 'detail';
    day: number;
    band: string;
    gag: DescribedGag | null;
    filter?: string | null;
    place?: string | null;
    mapDay?: number | null;
}

interface StoryStepperOptions {
    step: StepperState;
    live: { day: number; band: string | null; gag: GagRef | null; startTime?: number };
    visit?: readonly VisitStep[];
    visiting?: { day: number; band: string | null } | null;
    today?: number;
    nowBand?: string | null;
    gagName: (gag: GagRef | undefined) => string;
    faces?: CardFaceQueue | null;
    onStep: (patch: Record<string, unknown>, from?: DOMRect | null) => void;
    onLive: () => void;
    onGoBack?: (() => void) | null;
    onPlayGag?: ((gag: GagFactsResult<GagRef>, day: number, band: string) => boolean | void) | null;
    onObserver?: ((observer: { disconnect: () => void }) => void) | null;
    conditions?: string;
}

/** Render the current screen into `host`. */
export function renderStoryStepper(
    host: HTMLElement,
    {
        step,
        live,
        visit = [],
        visiting = null,
        today = live.day,
        nowBand = live.band,
        gagName,
        faces,
        onStep,
        onLive,
        onGoBack = null,
        onPlayGag = null,
        onObserver = null,
        conditions = '',
    }: StoryStepperOptions,
): HTMLElement {
    const doc = ownerDoc(host);
    const root = doc.createElement('section');
    root.className = 'story-steps';
    root.setAttribute('aria-label', 'Story timeline');
    host.appendChild(root);
    const startTime = live.startTime ?? DEFAULT_START_TIME;
    const sameGag = (a: GagRef | null | undefined, b: GagRef | null | undefined): boolean =>
        Boolean(a && b && a.script === b.script && a.tagId === b.tagId);
    const el = <K extends keyof HTMLElementTagNameMap>(
        tag: K,
        className?: string | null,
        text?: string | null,
    ): HTMLElementTagNameMap[K] => {
        const node = doc.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    };
    const playButton = (text: string, title: string, handler: () => boolean | void): HTMLButtonElement => {
        const button = el('button', 'story-steps-play', text);
        button.type = 'button';
        button.title = title;
        button.disabled = !handler;
        button.addEventListener('click', () => {
            if (handler() === false) {
                button.disabled = true;
                button.textContent = 'Could not start';
            }
        });
        return button;
    };
    // A time-of-day chip; its tooltip gives the local clock times the band covers.
    const bandChip = (
        option: TideBand,
        {
            pressed,
            disabled = false,
            onPick,
            focus,
        }: { pressed: boolean; disabled?: boolean; onPick: (id: TideBand['id']) => void; focus: string },
    ): HTMLButtonElement => {
        const isNow = option.id === nowBand;
        const chip = el('button', 'story-steps-chip', `${option.label}${isNow ? ' · now' : ''}`);
        chip.type = 'button';
        chip.dataset.band = option.id;
        chip.dataset.focus = `${focus}:${option.id}`;
        chip.setAttribute('aria-pressed', String(pressed));
        chip.disabled = disabled;
        const ranges = bandClockRanges(startTime, option.min, option.max).join(', ');
        chip.title = disabled ? 'This one does not play then' : `${option.label}: ${ranges}`;
        chip.setAttribute(
            'aria-label',
            `${option.label}${isNow ? ' (the time now)' : ''}, ${ranges}${disabled ? ', not available' : ''}`,
        );
        chip.addEventListener('click', () => onPick(option.id));
        return chip;
    };

    if (step.level !== 'detail' || !step.gag) {
        // Home is the beach: the island map, the day flags and the diary. At its top, a
        // time-of-day filter that only dims what cannot play then; it starts nothing.
        const filter = bandById(step.filter);
        const chips = el('div', 'story-steps-chips story-steps-filter');
        chips.setAttribute('role', 'group');
        chips.setAttribute('aria-label', 'Show what can play at');
        const any = el('button', 'story-steps-chip', 'Any time');
        any.type = 'button';
        any.dataset.focus = 'filter:any';
        any.setAttribute('aria-pressed', String(!filter));
        any.addEventListener('click', () => onStep({ filter: null }));
        chips.appendChild(any);
        for (const option of TIDE_BANDS) {
            chips.appendChild(
                bandChip(option, {
                    pressed: filter?.id === option.id,
                    focus: 'filter',
                    onPick: (id) => onStep({ filter: id }),
                }),
            );
        }
        renderIslandMap(root, {
            toolbar: chips,
            conditions,
            place: step.place ?? null,
            day: step.mapDay ?? null,
            filter: filter?.id ?? null,
            live,
            today,
            gagName,
            onStep,
            // The diary shows where Johnny is and the visit in progress.
            visit,
            visiting,
            onLive,
            onGoBack,
            // Starting a day plays its story scene at the filtered time, else the time now,
            // whichever the scene can actually show.
            onStartDay: onPlayGag
                ? (scene) =>
                      onPlayGag(scene, scene.keyDay ?? live.day, bandForGag(scene, filter?.id ?? live.band, live.band))
                : null,
            // A gag picked on the map plays at the filtered time, else the time now, whichever
            // it can actually play at.
            onPlay: onPlayGag
                ? (gag, day) => onPlayGag(gag, day, bandForGag(gag, filter?.id ?? live.band, live.band))
                : null,
            onObserver,
            makeCard: (options) => cardButton({ ...options, doc, faces, onObserver }),
        });
        return root;
    }

    // One scene: what it is, what time of day to play it at, and Play. The panel renders
    // how the gag unfolds below.
    const gag = step.gag;
    const isLive = sameGag(gag, live.gag);
    const allowed = bandsFor(gag);
    // The panel keeps step.band to a time this gag can play at; this is only a safeguard.
    const band = allowed.find((option) => option.id === step.band) ?? allowed[0] ?? TIDE_BANDS[0]!;
    const day = gag.keyDay || step.day || live.day;

    const backRow = el('div', 'story-steps-backrow');
    const back = el('button', 'story-steps-link', '‹ Back to the map');
    back.type = 'button';
    back.dataset.focus = 'back';
    back.addEventListener('click', () => onStep({ level: 'home' }));
    backRow.appendChild(back);
    if (!isLive && live.gag) {
        const liveLink = el('button', 'story-steps-link', '↖ Johnny now');
        liveLink.type = 'button';
        liveLink.dataset.focus = 'live';
        liveLink.addEventListener('click', onLive);
        backRow.appendChild(liveLink);
    }
    root.appendChild(backRow);

    const hero = el('div', 'story-steps-hero');
    hero.appendChild(
        cardButton({
            gag,
            faces,
            name: gagName(gag),
            kicker: isLive ? 'Now' : gag.keyDay ? `Day ${pad(gag.keyDay)}` : 'Gag',
            live: isLive,
            label: gagName(gag),
            priority: true,
            doc,
        }),
    );
    const info = doc.createElement('div');
    info.appendChild(
        el('h3', 'story-steps-hero-name', gag.keyDay ? `Day ${gag.keyDay}: ${gagName(gag)}` : gagName(gag)),
    );
    const facts = doc.createElement('ul');
    const fact = (text: string): HTMLLIElement => facts.appendChild(el('li', null, text));
    if (isLive) fact('Johnny is playing this now.');
    if (gag.keyDay) fact(`✦ The story scene for day ${gag.keyDay}. In normal play, reaching it unlocks the next day.`);
    if (gag.final) fact(gag.first && !gag.keyDay ? '☾ Ends a visit, or plays on its own.' : '☾ Ends a visit.');
    if (!gag.keyDay && allowed.length === TIDE_BANDS.length) fact(describeWhenItPlays(gag));
    info.appendChild(facts);

    if (gag.offIsland) {
        // No island, no sky: asking would be a question with no visible answer.
        info.appendChild(
            el(
                'p',
                'story-steps-hint',
                'This scene happens away from the island, so the time of day makes no difference.',
            ),
        );
    } else {
        info.appendChild(el('p', 'story-steps-question', 'What time of day?'));
        const chips = el('div', 'story-steps-chips');
        chips.setAttribute('role', 'group');
        chips.setAttribute('aria-label', 'Time of day');
        for (const option of TIDE_BANDS) {
            chips.appendChild(
                bandChip(option, {
                    pressed: option.id === band.id,
                    disabled: !allowed.includes(option),
                    focus: 'band',
                    onPick: (id) => onStep({ band: id }),
                }),
            );
        }
        info.appendChild(chips);
        if (allowed.length < TIDE_BANDS.length) {
            const words = (option: TideBand): string =>
                option.id === 'night' ? 'at night' : `in the ${option.label.toLowerCase()}`;
            info.appendChild(
                el(
                    'p',
                    'story-steps-hint',
                    gag.forceNight
                        ? 'This scene always plays at night.'
                        : allowed.length === 1 && allowed[0]
                          ? `This one only plays ${words(allowed[0])}.`
                          : `This one does not play ${TIDE_BANDS.filter((option) => !allowed.includes(option))
                                .map(words)
                                .join(' or ')}.`,
                ),
            );
        }
    }

    const actions = el('div', 'story-steps-actions');
    if (onPlayGag) {
        const playBtn = playButton(
            isLive ? '▶ Replay this gag' : gag.keyDay ? '▶ Play this scene' : '▶ Play this gag',
            'Play just this now, then go back to where you were',
            () => onPlayGag(gag, day, band.id),
        );
        playBtn.dataset.focus = 'play';
        actions.appendChild(playBtn);
    }
    info.appendChild(actions);
    hero.appendChild(info);
    root.appendChild(hero);
    return root;
}
