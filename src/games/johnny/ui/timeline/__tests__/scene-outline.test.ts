// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const previewMocks = vi.hoisted(() => ({
    mountSceneFlowPreview: vi.fn((_options?: unknown) => ({
        destroy: vi.fn(),
    })),
}));

vi.mock('../../scene-flow-preview.ts', () => ({
    mountSceneFlowPreview: previewMocks.mountSceneFlowPreview,
}));

import { extractSceneFlow } from '../../../../../dgds/scripting/scene-flow.ts';
import { createMemoryStorage, createPreferencesStore } from '../../../state/preferences-store.ts';
import {
    appendNames,
    createSceneOutline,
    describeGagName,
    extractGagOutlineSteps,
    isLoaderName,
    plainName,
    renderSourceLinks,
    sentence,
} from '../scene-outline.ts';

const OPCODES: Record<string, number> = {
    IF_NOT_PLAYED: 0x1330,
    IF_PLAYED: 0x1350,
    END_SCENE_BRANCH: 0x1510,
    ADD_SCENE: 0x2005,
    STOP_SCENE: 0x2010,
    RANDOM_START: 0x3010,
    RANDOM_END: 0x30ff,
    END_IF: 0xfff0,
    END: 0xffff,
};

const op = (line: string, params: number[], indent = 0) => ({
    line,
    params,
    indent,
    opcode: OPCODES[line.trim().split(/\s+/)[0] ?? ''] ?? 0,
});

const FISHY_ADS = {
    resources: [{ id: 2, name: 'FISHY.TTM' }],
    scenes: [
        {
            tagId: { id: 5, description: 'Johnny fishes' },
            script: [
                op('IF_NOT_PLAYED 2 1', [2, 1]),
                op('ADD_SCENE 2 5 0 1', [2, 5, 0, 1], 1),
                op('ADD_SCENE 2 1 0 1', [2, 1, 0, 1], 1),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('IF_PLAYED 2 1', [2, 1]),
                op('RANDOM_START', []),
                op('ADD_SCENE 2 2 0 1', [2, 2, 0, 1], 1),
                op('ADD_SCENE 2 3 0 1', [2, 3, 0, 1], 1),
                op('RANDOM_END', []),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('END', []),
            ],
        },
        {
            tagId: { id: 7, description: 'Johnny writes' },
            script: [
                op('IF_PLAYED 2 1', [2, 1]),
                op('ADD_SCENE 2 2 0 1', [2, 2, 0, 1], 1),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('IF_PLAYED 2 1', [2, 1]),
                op('ADD_SCENE 2 3 0 1', [2, 3, 0, 1], 1),
                op('END_IF', []),
                op('END_SCENE_BRANCH', []),
                op('END', []),
            ],
        },
        {
            tagId: { id: 8, description: 'Empty gag' },
            script: [op('END', [])],
        },
    ],
};

const FISHY_TTM = {
    tags: [
        { id: 1, description: 'ROD SNAPS' },
        { id: 2, description: 'reels in a boot' },
        { id: 3, description: 'reels in a fish' },
        { id: 5, description: 'LOAD MESSAGE' },
    ],
};

const entries: Record<string, unknown> = { 'FISHY.ADS': FISHY_ADS, 'FISHY.TTM': FISHY_TTM };
const resolveEntry = (name: string) => entries[name] ?? null;

const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};

describe('scene-outline', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        previewMocks.mountSceneFlowPreview.mockReset();
        previewMocks.mountSceneFlowPreview.mockImplementation(() => ({
            destroy: vi.fn(),
        }));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it('provides pure formatting, loader filtering, guard merging, and source link helpers', () => {
        expect(isLoaderName('LOAD MESSAGE')).toBe(true);
        expect(isLoaderName('load palette')).toBe(true);
        expect(isLoaderName('rod snaps')).toBe(false);

        expect(plainName('ROD SNAPS')).toBe('rod snaps');
        expect(plainName('Johnny pauses')).toBe('Johnny pauses');
        expect(sentence('after rod snaps')).toBe('After rod snaps');

        const holder = document.createElement('div');
        appendNames(holder, 'After "ROD SNAPS" happens');
        expect(holder.innerHTML).toBe('After <strong>rod snaps</strong> happens');

        expect(describeGagName(resolveEntry, { script: 'POSE', tagId: 1 })).toBe('Johnny pauses');
        expect(describeGagName(resolveEntry, { script: 'FISHY.ADS', tagId: 5 })).toBe('Johnny fishes');
        expect(describeGagName(resolveEntry, { script: 'MISSING.ADS', tagId: 9 })).toBe('MISSING.ADS #9');

        const links = renderSourceLinks('FISHY.ADS');
        expect(links.map((a) => a.href)).toEqual([
            expect.stringContaining('docs/scene-flows/FISHY.ADS.md'),
            expect.stringContaining('src/dgds/scripting/scene-flow.ts'),
            expect.stringContaining('tools/faithfulness-oracle/METHODOLOGY.md'),
        ]);
        expect(renderSourceLinks('POSE')).toHaveLength(2);

        const flow = extractSceneFlow(FISHY_ADS.scenes[1] as never, {
            label: (slot, tag) => FISHY_TTM.tags.find((t) => t.id === tag)?.description ?? `${slot}:${tag}`,
        });
        const merged = extractGagOutlineSteps(flow);
        expect(merged).toHaveLength(1);
        expect(merged[0]!.adds.map((a) => a.name)).toEqual(['reels in a boot', 'reels in a fish']);
    });

    const testPreferences = () => createPreferencesStore({ storage: createMemoryStorage() });

    it('renders POSE, missing resource, missing scene, and empty-steps fallback notes', () => {
        const outline = createSceneOutline({
            resolveEntry,
            preferences: testPreferences(),
            isPanelOpen: () => true,
        });
        const detail = document.createElement('section');
        const linksHost = document.createElement('div');

        expect(outline.renderDetail({ detail, linksHost, target: { script: 'POSE', tagId: 1 } })).toBe('pose');
        expect(detail.querySelector('.scene-flow-possibility-note')!.textContent).toMatch(/pauses here/);

        detail.replaceChildren();
        expect(outline.renderDetail({ detail, linksHost, target: { script: 'MISSING.ADS', tagId: 1 } })).toBe(
            'missing',
        );
        expect(detail.querySelector('.scene-flow-possibility-note')!.textContent).toMatch(/isn't loaded yet/);

        detail.replaceChildren();
        expect(outline.renderDetail({ detail, linksHost, target: { script: 'FISHY.ADS', tagId: 999 } })).toBe(
            'missing',
        );
        expect(detail.querySelector('.scene-flow-possibility-note')!.textContent).toBe(
            "Couldn't find gag 999 in FISHY.ADS.",
        );

        detail.replaceChildren();
        expect(outline.renderDetail({ detail, linksHost, target: { script: 'FISHY.ADS', tagId: 8 } })).toBe('rendered');
        expect(detail.querySelector('.scene-flow-empty')!.textContent).toBe('(no scripted steps for this gag)');

        outline.destroy();
    });

    it('renders ADS outline, highlights BFS routes, mounts dynamic preview, and plays child scenes', async () => {
        const startRun = vi.fn();
        const onAfterPlayChild = vi.fn();
        const previewDestroy = vi.fn();
        previewMocks.mountSceneFlowPreview.mockImplementation(() => ({ destroy: previewDestroy }));

        const outline = createSceneOutline({
            resolveEntry,
            sequenceTools: {
                startRun,
                status: () => ({ storyDay: 4 }),
                preview: vi.fn(),
            },
            preferences: testPreferences(),
            isPanelOpen: () => true,
            onAfterPlayChild,
        });

        const detail = document.createElement('section');
        const linksHost = document.createElement('div');
        document.body.append(detail, linksHost);

        expect(
            outline.renderDetail({
                detail,
                linksHost,
                target: { script: 'FISHY.ADS', tagId: 5 },
                day: 4,
                band: 'late',
            }),
        ).toBe('rendered');

        await vi.waitFor(
            () => {
                expect(previewMocks.mountSceneFlowPreview).toHaveBeenCalledWith(
                    expect.objectContaining({
                        script: 'FISHY.ADS',
                        gagTag: 5,
                        slot: 2,
                        tag: 1,
                        storyDay: 4,
                        band: 'late',
                        route: [
                            { slot: 2, tag: 5 },
                            { slot: 2, tag: 1 },
                        ],
                    }),
                );
            },
            { timeout: 5000 },
        );
        expect(detail.querySelector('.scene-flow-preview-caption')!.textContent).toBe(
            'Silent preview from the original game',
        );

        // Selecting a random child highlights its route ancestor and destroys prior preview
        const fishBtn = Array.from(detail.querySelectorAll<HTMLButtonElement>('.scene-flow-targets button')).find(
            (b) => b.textContent === 'reels in a fish',
        )!;
        fishBtn.click();
        await flushMicrotasks();
        expect(previewDestroy).toHaveBeenCalledOnce();
        expect(fishBtn.getAttribute('aria-pressed')).toBe('true');
        expect(fishBtn.closest('.scene-flow-step')!.classList.contains('is-selected')).toBe(true);
        const rodBtn = Array.from(detail.querySelectorAll<HTMLButtonElement>('.scene-flow-targets button')).find(
            (b) => b.textContent === 'rod snaps',
        )!;
        expect(rodBtn.classList.contains('is-route')).toBe(true);
        expect(detail.querySelector('.scene-flow-inspector h3')!.textContent).toBe('reels in a fish');
        expect(detail.querySelector('.scene-flow-inspector p')!.textContent).toBe('After rod snaps');

        // Play button calls startRun({ mode: 'preview-child', ... }) and onAfterPlayChild
        (detail.querySelector('.scene-flow-play-button') as HTMLButtonElement).click();
        expect(startRun).toHaveBeenCalledWith({
            mode: 'preview-child',
            script: 'FISHY.ADS',
            tagId: 5,
            storyDay: 4,
            band: 'late',
            slot: 2,
            childTag: 3,
            route: [
                { slot: 2, tag: 5 },
                { slot: 2, tag: 1 },
                { slot: 2, tag: 3 },
            ],
        });
        expect(onAfterPlayChild).toHaveBeenCalledOnce();

        // Error in startRun updates note without calling onAfterPlayChild
        onAfterPlayChild.mockClear();
        startRun.mockImplementationOnce(() => {
            throw new Error('boom');
        });
        (detail.querySelector('.scene-flow-play-button') as HTMLButtonElement).click();
        expect(detail.querySelector('.scene-flow-preview-note')!.textContent).toBe(
            'This scene could not be started. Try another one.',
        );
        expect(onAfterPlayChild).not.toHaveBeenCalled();

        outline.destroy();
    });

    it('cancels stale dynamic preview imports on rapid re-selection, close, detached stage, or destroy', async () => {
        let open = true;
        const outline = createSceneOutline({
            resolveEntry,
            preferences: testPreferences(),
            isPanelOpen: () => open,
        });
        const detail = document.createElement('section');
        const linksHost = document.createElement('div');
        document.body.append(detail, linksHost);

        // 1) Panel closes before dynamic import resolves
        open = false;
        outline.renderDetail({ detail, linksHost, target: { script: 'FISHY.ADS', tagId: 5 } });
        await flushMicrotasks();
        expect(previewMocks.mountSceneFlowPreview).not.toHaveBeenCalled();

        // 2) Rapid re-selection / cancelPreview before import resolves
        open = true;
        outline.renderDetail({ detail, linksHost, target: { script: 'FISHY.ADS', tagId: 5 } });
        outline.cancelPreview();
        await flushMicrotasks();
        expect(previewMocks.mountSceneFlowPreview).not.toHaveBeenCalled();

        // 3) Stage disconnected before import resolves
        detail.replaceChildren();
        outline.renderDetail({ detail, linksHost, target: { script: 'FISHY.ADS', tagId: 5 } });
        detail.remove();
        await flushMicrotasks();
        expect(previewMocks.mountSceneFlowPreview).not.toHaveBeenCalled();

        // 4) Preview mount error (throw -> .catch) and async onError callback both set fallback caption
        document.body.append(detail);
        detail.replaceChildren();
        previewMocks.mountSceneFlowPreview.mockImplementationOnce(() => {
            throw new Error('preview init failed');
        });
        outline.renderDetail({ detail, linksHost, target: { script: 'FISHY.ADS', tagId: 5 } });
        await vi.waitFor(
            () => {
                expect(detail.querySelector('.scene-flow-preview-caption')!.textContent).toBe(
                    'Preview unavailable for this scene.',
                );
            },
            { timeout: 5000 },
        );

        detail.replaceChildren();
        previewMocks.mountSceneFlowPreview.mockImplementationOnce((opts: unknown) => {
            const { onError } = opts as { onError?: () => void };
            queueMicrotask(() => onError?.());
            return { destroy: vi.fn() };
        });
        outline.renderDetail({ detail, linksHost, target: { script: 'FISHY.ADS', tagId: 5 } });
        await vi.waitFor(
            () => {
                expect(detail.querySelector('.scene-flow-preview-caption')!.textContent).toBe(
                    'Preview unavailable for this scene.',
                );
            },
            { timeout: 5000 },
        );

        // 5) destroy() before import resolves cancels mount
        detail.replaceChildren();
        previewMocks.mountSceneFlowPreview.mockClear();
        outline.renderDetail({ detail, linksHost, target: { script: 'FISHY.ADS', tagId: 5 } });
        outline.destroy();
        await flushMicrotasks();
        expect(previewMocks.mountSceneFlowPreview).not.toHaveBeenCalled();
    });

    it('assigns data-focus attributes to outline/play buttons and preserves synchronous onError() caption', async () => {
        previewMocks.mountSceneFlowPreview.mockImplementationOnce((opts: unknown) => {
            const { onError } = opts as { onError?: () => void };
            onError?.();
            return { destroy: vi.fn() };
        });

        const outline = createSceneOutline({
            resolveEntry,
            sequenceTools: {
                startRun: vi.fn(),
                status: () => ({ storyDay: 4 }),
            },
            preferences: testPreferences(),
            isPanelOpen: () => true,
        });
        const detail = document.createElement('section');
        const linksHost = document.createElement('div');
        document.body.append(detail, linksHost);

        outline.renderDetail({
            detail,
            linksHost,
            target: { script: 'FISHY.ADS', tagId: 5 },
            day: 4,
            band: 'early',
        });

        await vi.waitFor(
            () => {
                expect(previewMocks.mountSceneFlowPreview).toHaveBeenCalledOnce();
            },
            { timeout: 5000 },
        );

        expect(detail.querySelector('.scene-flow-preview-caption')!.textContent).toBe(
            'Preview unavailable for this scene.',
        );

        const outlineButtons = Array.from(detail.querySelectorAll<HTMLButtonElement>('.scene-flow-targets button'));
        expect(outlineButtons.length).toBeGreaterThan(0);
        for (const btn of outlineButtons) {
            expect(btn.dataset.focus).toBe(`outline:${btn.dataset.key}`);
        }
        const playBtn = detail.querySelector<HTMLButtonElement>('.scene-flow-play-button')!;
        expect(playBtn.dataset.focus).toBe('outline-play');

        outline.destroy();
    });

    it('returns missing without mutating detail or linksHost when renderDetail() is called after destroy()', () => {
        const outline = createSceneOutline({
            resolveEntry,
            preferences: testPreferences(),
            isPanelOpen: () => true,
        });
        const detail = document.createElement('section');
        const linksHost = document.createElement('div');
        document.body.append(detail, linksHost);

        outline.destroy();

        const result = outline.renderDetail({
            detail,
            linksHost,
            target: { script: 'FISHY.ADS', tagId: 5 },
        });
        expect(result).toBe('missing');
        expect(detail.childElementCount).toBe(0);
        expect(linksHost.childElementCount).toBe(0);
    });
});
