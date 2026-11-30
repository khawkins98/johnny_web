/**
 * island-map.ts — the story timeline as a scene on the beach (issue #96).
 *
 * Three things lie on the sand: a fold-out map of the island with one painted object per
 * place you can go and watch; a row of eleven numbered flags for the story days, planted
 * outside the map because days are not places on the island; and an open logbook, the
 * diary, with today's visit written in as a checklist. It is a flat picture with buttons
 * on it. Picking a gag or starting a day plays it at once through the callbacks below;
 * Shift-click opens the scene screen (how a gag unfolds) instead.
 *
 * The stepper owns the state (the open place, the picked day, the time-of-day filter);
 * this module draws the scene and reports choices through callbacks.
 */
import { islandPlaces, placeForGag, placeOpenAt, storyTrail } from '../island-places.ts';
import {
    bandById,
    bandsFor,
    restrictionLabel,
    gagFacts,
    type DescribedGag,
    type GagFactsResult,
    type GagRef,
    type VisitStep,
} from '../story-steps.ts';
import { ownerDoc, ownerWin } from './dom-context.ts';
import { islandMapArt, islandMapArtSize } from './island-map-art.ts';

const sameGag = (a: GagRef | null | undefined, b: GagRef | null | undefined): boolean =>
    Boolean(a && b && a.script === b.script && a.tagId === b.tagId);

interface IslandMapCardOptions {
    gag: DescribedGag;
    name: string;
    kicker: string;
    live?: boolean;
    label: string;
    priority?: boolean;
}

interface IslandMapOptions {
    place?: string | null;
    day?: number | null;
    filter?: string | null;
    live: { day: number; band: string | null; gag: GagRef | null };
    today: number;
    visit?: readonly VisitStep[];
    visiting?: { day: number; band: string | null } | null;
    gagName: (gag: GagRef | undefined) => string;
    makeCard: (options: IslandMapCardOptions) => HTMLElement;
    onStep: (patch: Record<string, unknown>, from?: DOMRect | null) => void;
    onLive?: () => void;
    onGoBack?: (() => void) | null;
    onStartDay?: ((scene: DescribedGag) => boolean | void) | null;
    onPlay?: ((gag: GagFactsResult<GagRef>, day: number) => boolean | void) | null;
    toolbar?: HTMLElement | null;
    onObserver?: ((observer: { disconnect: () => void }) => void) | null;
    conditions?: string;
}

/** Draw the beach, the days, the map and the diary into `root`. */
export function renderIslandMap(
    root: HTMLElement,
    {
        place: openId = null,
        day: pickedDay = null,
        filter = null,
        live,
        today,
        visit = [],
        visiting = null,
        gagName,
        makeCard,
        onStep,
        onLive = () => {},
        onGoBack = null,
        onStartDay = null,
        onPlay = null,
        toolbar = null,
        onObserver = null,
        conditions = '',
    }: IslandMapOptions,
): HTMLDivElement {
    const doc = ownerDoc(root);
    const win = ownerWin(root);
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
    // A picture with its size set, so its button has the right shape before the file arrives.
    const picture = (name: string, src: string, className?: string): HTMLImageElement => {
        const img = el('img', className);
        img.src = src;
        img.alt = '';
        const size = islandMapArtSize[name];
        if (size) [img.width, img.height] = size;
        return img;
    };

    const beach = el('div', 'island-beach');
    beach.style.setProperty('--island-beach', `url("${islandMapArt.beach}")`);
    beach.style.setProperty('--island-logbook', `url("${islandMapArt.logbook}")`);

    // Whatever is picked plays as the day chosen from its flag, else the day Johnny is on.
    const openGag = (gag: GagFactsResult<GagRef>, event?: MouseEvent | null): void =>
        onStep(
            { level: 'detail', gag, day: pickedDay ?? live.day },
            (event?.currentTarget as HTMLElement | null)?.querySelector?.('canvas, img')?.getBoundingClientRect?.() ??
                null,
        );
    // Picking a gag plays it, there and then. Its outline (how it unfolds, scene by scene) is one
    // Shift-click away, and is where a pick lands if nothing can be played.
    const pickGag = (gag: GagFactsResult<GagRef>, event?: MouseEvent | null): void => {
        if (onPlay && !event?.shiftKey && onPlay(gag, pickedDay ?? live.day) !== false) return;
        openGag(gag, event);
    };
    const PLAY_HINT = 'Play this now. Shift-click to see how it unfolds.';

    // The story: eleven numbered flags planted in the sand above the map.
    const trail = storyTrail();
    const days = el('div', 'island-days');
    days.setAttribute('role', 'group');
    days.setAttribute('aria-label', 'The eleven days of the story');
    for (const stop of trail) {
        const isToday = stop.day === today;
        const isPicked = stop.day === pickedDay;
        // Orange cloth marks today, and the day being looked at.
        const flagged = isToday || isPicked;
        const button = el(
            'button',
            `island-map-day${isToday ? ' is-today' : ''}${isPicked ? ' is-picked' : ''}${flagged ? ' is-flagged' : ''}`,
        );
        button.type = 'button';
        button.dataset.focus = `day:${stop.day}`;
        button.setAttribute('aria-pressed', String(isPicked));
        const name = `Day ${stop.day}: ${gagName(stop.scene)}`;
        button.setAttribute('aria-label', `${name}${isToday ? ' (today)' : ''}`);
        button.title = `${name}${isToday ? ' · today' : ''}`;
        button.append(
            picture(flagged ? 'flagToday' : 'flag', flagged ? islandMapArt.flagToday : islandMapArt.flag),
            el('span', 'island-map-daynum', String(stop.day)),
        );
        // A flag picks its day: the map then shows that day's own scene, and anything chosen
        // plays as that day. Pressing it again lets go of the day.
        button.addEventListener('click', () => onStep({ mapDay: isPicked ? null : stop.day, place: null }));
        // Footprints lead up to today.
        if (isToday) days.appendChild(picture('footprints', islandMapArt.footprints, 'island-map-footprints'));
        days.appendChild(button);
    }
    const top = el('div', 'island-top');
    if (toolbar) top.appendChild(toolbar);
    top.appendChild(days);
    beach.appendChild(top);

    const layout = el('div', 'island-map-layout');
    const map = el('div', `island-map${filter === 'night' ? ' is-night' : ''}`);
    map.setAttribute('role', 'group');
    map.setAttribute('aria-label', "Map of Johnny's island");
    map.appendChild(picture('map', islandMapArt.map, 'island-map-base'));
    const cornerWeights: ReadonlyArray<readonly ['driftwood' | 'shell', string]> = [
        ['driftwood', 'left:-3%;top:-4.5%;transform:rotate(-8deg)'],
        ['shell', 'right:-2.5%;top:-4%;width:7%'],
        ['shell', 'left:-2.5%;bottom:-4%;width:7%;transform:rotate(-30deg)'],
        ['driftwood', 'right:-3%;bottom:-5%;transform:rotate(172deg)'],
    ];
    for (const [name, css] of cornerWeights) {
        const weight = picture(name, islandMapArt[name], 'island-map-weight');
        weight.style.cssText = css;
        map.appendChild(weight);
    }

    // In reading order across the map (rows from the top, left to right within a row), which is
    // the order the keyboard and a screen reader move through them.
    const places = islandPlaces().sort((a, b) => Math.round(a.y / 14) - Math.round(b.y / 14) || a.x - b.x);
    const livePlace = placeForGag(live.gag);
    const open = places.find((entry) => entry.id === openId) ?? null;

    // The one thing a day has to itself: its story scene, standing on the island while picked.
    const picked = trail.find((stop) => stop.day === pickedDay) ?? null;
    if (picked) {
        const marker = el('button', 'island-map-thing island-map-story');
        marker.type = 'button';
        marker.dataset.focus = 'story-marker';
        marker.style.left = '48%';
        marker.style.top = '26%';
        marker.style.width = '6.5%';
        marker.setAttribute('aria-label', `Day ${picked.day}'s story: ${gagName(picked.scene)}`);
        marker.append(
            picture('signpost', islandMapArt.signpost),
            el('span', 'island-map-name', `Day ${picked.day}'s story`),
        );
        marker.addEventListener('click', () => onStep({ mapDay: picked.day, place: null }));
        map.appendChild(marker);
    }

    // The places: one object each, named, with how many gags it holds.
    for (const entry of places) {
        const isOpen = placeOpenAt(entry, filter);
        const isLive = livePlace?.id === entry.id;
        const many = entry.gags.length > 1;
        const button = el(
            'button',
            `island-map-thing island-map-place${isOpen ? '' : ' is-away'}${isLive ? ' is-live' : ''}`,
        );
        button.type = 'button';
        button.dataset.focus = `place:${entry.id}`;
        button.dataset.place = entry.id;
        button.style.left = `${entry.x}%`;
        button.style.top = `${entry.y}%`;
        button.style.width = `${entry.width}%`;
        if (many) button.setAttribute('aria-pressed', String(open?.id === entry.id));
        button.setAttribute(
            'aria-label',
            `${entry.name}, ${many ? `${entry.gags.length} gags` : gagName(entry.gags[0])}${isLive ? ' (Johnny now)' : ''}${isOpen ? '' : ', nothing on at this time'}`,
        );
        button.append(
            picture(entry.id, islandMapArt.places[entry.id] ?? ''),
            el('span', 'island-map-name', `${entry.name}${many ? ` · ${entry.gags.length}` : ''}`),
        );
        // One thing happens here: play it. Several: list them in the diary; pressing the open
        // place again closes it.
        if (!many && onPlay) button.title = PLAY_HINT;
        const firstGag = entry.gags[0];
        button.addEventListener('click', (event) => {
            if (many) onStep({ place: open?.id === entry.id ? null : entry.id });
            else if (firstGag) pickGag(firstGag, event);
        });
        map.appendChild(button);
    }

    const scroller = el('div', 'island-map-scroll');
    scroller.tabIndex = -1;
    const hint = el('p', 'island-map-hint', 'Scroll sideways to see the whole map.');
    hint.hidden = true;
    const main = el('div', 'island-map-main');
    main.append(hint, scroller);
    layout.appendChild(main);
    scroller.appendChild(map);
    // Say so whenever part of the map is off to the side, at whatever window size that happens.
    const checkOverflow = (): void => {
        hint.hidden = scroller.scrollWidth <= scroller.clientWidth + 1;
    };
    const ResizeObserverCtor =
        typeof (win as Window & typeof globalThis).ResizeObserver === 'function'
            ? (win as Window & typeof globalThis).ResizeObserver
            : typeof ResizeObserver === 'function'
              ? ResizeObserver
              : null;
    if (ResizeObserverCtor) {
        const observer = new ResizeObserverCtor(checkOverflow);
        observer.observe(scroller);
        onObserver?.(observer);
    }
    queueMicrotask(checkOverflow);

    // The diary. With nothing picked it is today's page: where Johnny is, and the visit as a
    // checklist. Picking a place or a day turns to that instead.
    const panel = el('aside', 'island-map-panel');
    // Announced when it changes, since it can be far from the button in reading order.
    panel.setAttribute('aria-live', 'polite');
    panel.appendChild(picture('starfish', islandMapArt.starfish, 'island-map-starfish'));
    const heading = el('h3');
    heading.tabIndex = -1;
    heading.dataset.focus = 'place-panel';
    const backToToday = (): HTMLButtonElement => {
        const link = el('button', 'story-steps-link', '‹ Today’s page');
        link.type = 'button';
        link.dataset.focus = 'diary-today';
        link.addEventListener('click', () => onStep({ place: null, mapDay: null }));
        return link;
    };

    if (open) {
        panel.setAttribute('aria-label', open.name);
        heading.textContent = open.name;
        const on = filter
            ? open.gags.filter((gag) => bandsFor(gag).some((band) => band.id === filter)).length
            : open.gags.length;
        panel.append(
            heading,
            el(
                'p',
                null,
                (on === open.gags.length
                    ? `${open.gags.length} things happen here. Pick one.`
                    : on
                      ? `${open.gags.length} things happen here; ${on} at this time of day.`
                      : `${open.gags.length} things happen here, none at this time of day.`) +
                    (picked ? ` Playing as day ${picked.day}.` : ''),
            ),
        );
        // Written out like the rest of the diary: names, no pictures, so the whole list fits the page.
        const list = el('ul', 'island-diary-list island-diary-picks');
        list.setAttribute('aria-label', `Things that happen at ${open.name}`);
        for (const gag of open.gags) {
            const isLive = sameGag(gag, live.gag);
            const restriction = restrictionLabel(gag);
            const notes = [
                isLive ? 'now' : null,
                restriction ? restriction.toLowerCase() : null,
                'final' in gag && gag.final ? 'ends a visit' : null,
            ].filter(Boolean);
            const entry = el(
                'button',
                'island-diary-entry island-diary-pick',
                gagName(gag)
                    .toLowerCase()
                    .replace(/^./, (c) => c.toUpperCase()),
            );
            entry.type = 'button';
            // The same key a card had, so focus comes back here from the scene screen.
            entry.dataset.focus = `card:${gag.script}:${gag.tagId}`;
            if (isLive) entry.dataset.role = 'live';
            entry.setAttribute(
                'aria-label',
                `${gagName(gag)}${restriction ? `, ${restriction.toLowerCase()}` : ''}${'final' in gag && gag.final ? ', ends a visit' : ''}${isLive ? ' (Johnny now)' : ''}`,
            );
            if (notes.length) entry.appendChild(el('small', null, notes.join(' · ')));
            if (onPlay) entry.title = PLAY_HINT;
            entry.addEventListener('click', (event) => pickGag(gag, event));
            if (filter && !bandsFor(gag).some((band) => band.id === filter)) entry.classList.add('is-dim');
            const item = el('li');
            item.appendChild(entry);
            list.appendChild(item);
        }
        panel.append(list, backToToday());
    } else if (picked) {
        // A day: its story scene, and one question. No detour through the scene screen.
        const scene = picked.scene;
        panel.setAttribute('aria-label', `Day ${picked.day}`);
        heading.textContent = `Day ${picked.day}`;
        const grid = el('div', 'story-steps-grid island-map-daycard');
        grid.appendChild(
            makeCard({
                gag: scene,
                name: gagName(scene),
                kicker: `Day ${String(picked.day).padStart(2, '0')}`,
                live: picked.day === today,
                label: gagName(scene),
                priority: true,
            }),
        );
        panel.append(
            heading,
            el('p', null, `${gagName(scene)}${picked.day === today ? ' · today' : ''}`),
            grid,
            el('p', 'island-map-question', 'Start this day from its story scene?'),
        );
        const start = el('button', 'story-steps-play', `▶ Start day ${picked.day}`);
        start.type = 'button';
        start.dataset.focus = 'start-day';
        start.title = "Play this day's story scene now. Nothing is saved unless you then choose Stay here.";
        start.disabled = !onStartDay;
        start.addEventListener('click', () => {
            if (onStartDay?.(scene) === false) {
                start.disabled = true;
                start.textContent = 'Could not start';
            }
        });
        const more = el('button', 'story-steps-link', 'How this scene unfolds ›');
        more.type = 'button';
        more.dataset.focus = 'day-detail';
        more.addEventListener('click', (event) => openGag(scene, event));
        const actions = el('div', 'story-steps-actions');
        actions.append(start, more);
        panel.append(
            actions,
            el('p', 'island-map-aside', `Anything else you pick on the map plays as day ${picked.day}.`),
            backToToday(),
        );
    } else {
        // Today's page.
        const band = bandById(visiting?.band ?? live.band);
        panel.setAttribute('aria-label', 'Diary: today on the island');
        heading.textContent = `Day ${visiting?.day ?? live.day}${band ? ` · ${band.label}` : ''}`;
        panel.append(el('p', 'island-diary-eyebrow', visiting ? 'Visiting' : 'Today on the island'), heading);
        // The sky and the tide: the panel's own line for these is hidden on this screen.
        if (conditions) panel.appendChild(el('p', 'island-diary-conditions', conditions));
        if (visiting && onGoBack) {
            const back = el('button', 'story-steps-play', 'Go back');
            back.type = 'button';
            back.dataset.focus = 'go-back';
            back.title = 'Return now to the day and gag you left. Nothing from this visit is saved.';
            back.addEventListener('click', onGoBack);
            panel.appendChild(back);
        }
        const entries = visit.filter((gag) => !gag.filler || gag.role === 'live');
        if (entries.length) {
            // Ticked: done. Circled: happening now. Plain: still to come.
            const list = el('ul', 'island-diary-list');
            list.setAttribute('aria-label', 'This visit');
            for (const gag of entries) {
                const item = el('li');
                if (gag.filler) item.appendChild(el('span', 'island-diary-rest', 'a quiet moment'));
                else {
                    const entry = el(
                        'button',
                        'island-diary-entry',
                        gagName(gag)
                            .toLowerCase()
                            .replace(/^./, (c) => c.toUpperCase()),
                    );
                    entry.type = 'button';
                    entry.dataset.role = gag.role;
                    entry.dataset.focus = `visit:${gag.index ?? 0}`;
                    entry.setAttribute(
                        'aria-label',
                        `${gagName(gag)}: ${gag.role === 'live' ? 'happening now' : gag.role === 'seen' ? 'done' : 'still to come'}`,
                    );
                    if (gag.role === 'live') entry.setAttribute('aria-current', 'true');
                    // Like any gag on the map: a click plays it now, Shift-click opens how it unfolds.
                    if (onPlay) entry.title = PLAY_HINT;
                    entry.addEventListener('click', (event) => {
                        if (onPlay && !event.shiftKey && onPlay(gagFacts(gag), live.day) !== false) return;
                        if (gag.role === 'live') onLive();
                        else onStep({ level: 'detail', gag, day: live.day });
                    });
                    item.appendChild(entry);
                }
                list.appendChild(item);
            }
            panel.appendChild(list);
            // Open the page at what is happening now.
            const current = list.querySelector<HTMLElement>('[data-role="live"]');
            if (current) {
                queueMicrotask(() => {
                    list.scrollTop = Math.max(0, current.offsetTop - list.offsetTop - 60);
                });
            }
        } else {
            panel.appendChild(el('p', null, live.gag ? gagName(live.gag) : 'Nothing is written yet.'));
        }
        panel.appendChild(el('p', 'island-map-aside', 'Pick something on the map, or a flag for a day.'));
    }
    layout.appendChild(panel);
    beach.appendChild(layout);
    root.appendChild(beach);
    return beach;
}
