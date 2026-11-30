#!/usr/bin/env node
/**
 * Headless conformance capture for Johnny's historically fragile sequences.
 *
 * Proprietary game data stays in public/data and is never written to the
 * golden. The committed artifact contains only logical operations, retained
 * layer identities, and deterministic software-framebuffer fingerprints.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { johnnyCastaway } from '../src/games/johnny/manifest.ts';
import type { ResourceArchive } from '../src/dgds/resource.ts';
import { loadResources } from '../src/dgds/resource.ts';
import { createEntryResourceProvider } from '../src/dgds/resource-provider.ts';
import { composeTtmFrame } from '../src/dgds/scripting/composition.ts';
import { getCompositionRevision } from '../src/dgds/hosts/composition-signature.ts';
import { DgdsRuntime, type DgdsRuntimeState } from '../src/dgds/scripting/runtime.ts';
import { DGDS_TICK_MS } from '../src/dgds/scripting/timing.ts';
import { createSoftwareSurface } from '../src/dgds/scripting/surface.ts';
import { createTimingCompatibility } from '../src/dgds/scripting/timing-compatibility.ts';
import { sequencePaintIndex } from '../src/dgds/scripting/ttm-sequence-order.ts';

type LayerTuple = [number, number, string, number];

interface CapturedFrame {
    t: number;
    l: LayerTuple[];
    o: unknown[];
    a: unknown[];
    p: [string, number, ...number[]];
}

interface ScenarioDefinition {
    id: string;
    gag: number;
    includes: (layers: LayerTuple[]) => boolean;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDirectory = process.env.JOHNNY_DATA_DIR
    ? path.resolve(process.env.JOHNNY_DATA_DIR)
    : path.join(root, 'public', 'data');
const goldenPath = path.join(root, 'test', 'goldens', 'johnny-rendering.jsonl');
const update = process.argv.includes('--update');

const scenarioDefinitions: readonly ScenarioDefinition[] = Object.freeze([
    {
        id: 'dive-walk-out',
        // 2:2 is the dive/walk-out. The original-binary refs show it only in
        // ACTIVITY:4 (test/faithfulness-refs/ACTIVITY_4.json), never in gag 1,
        // where our engine used to replay it after F010.
        gag: 4,
        includes: (layers: LayerTuple[]) => layers.some((layer) => layer[0] === 2 && layer[1] === 2),
    },
    {
        id: 'gull-landing',
        gag: 1,
        includes: (layers: LayerTuple[]) => layers.some((layer) => layer[0] === 1 && layer[1] === 13),
    },
    {
        id: 'bathing',
        gag: 11,
        includes: () => true,
    },
    {
        id: 'concurrent-bathing-layers',
        gag: 11,
        includes: (layers: LayerTuple[]) => layers.filter((layer) => layer[2] === 'r').length > 1,
    },
] as ScenarioDefinition[]);

const asArrayBuffer = (buffer: Buffer): ArrayBuffer =>
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const seededRandom = (initialSeed: number) => {
    let seed = initialSeed >>> 0;
    return () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x100000000;
    };
};
const layerSnapshot = (state: DgdsRuntimeState): LayerTuple[] =>
    [...state.scenes]
        .sort((left, right) => sequencePaintIndex(state, left) - sequencePaintIndex(state, right))
        .map((scene) => [scene.sceneIdx, scene.tagId, scene.runState[0] ?? '', scene.state?.layerRevision || 0]);

interface FrameOperationLike {
    type: string;
    sceneIdx: number;
    tagId: number;
    slot?: number;
    frame?: number;
    x?: number;
    y?: number;
    flipX?: boolean;
    restoreSlot?: number;
    rect?: { x: number; y: number; width: number; height: number };
    x1?: number;
    y1?: number;
    x2?: number;
    y2?: number;
    width?: number;
    height?: number;
    radius?: number;
}

const compactFrameOperation = (operation: FrameOperationLike) => {
    const identity = [operation.type, operation.sceneIdx, operation.tagId];
    switch (operation.type) {
        case 'draw-sprite':
            return [...identity, operation.slot, operation.frame, operation.x, operation.y, operation.flipX ? 1 : 0];
        case 'begin-scene-frame':
            return [...identity, operation.restoreSlot];
        case 'store-area':
        case 'save-image-region':
            return [
                ...identity,
                operation.slot,
                operation.rect!.x,
                operation.rect!.y,
                operation.rect!.width,
                operation.rect!.height,
            ];
        case 'draw-line':
            return [...identity, operation.x1, operation.y1, operation.x2, operation.y2];
        case 'fill-rect':
            return [...identity, operation.x, operation.y, operation.width, operation.height];
        case 'fill-circle':
            return [...identity, operation.x, operation.y, operation.radius];
        default:
            return identity;
    }
};

interface SurfaceFingerprint {
    hash: string;
    pixels: number;
    bounds?: { x: number; y: number; width: number; height: number };
}

const compactPixels = (pixels: SurfaceFingerprint): [string, number, ...number[]] => [
    pixels.hash,
    pixels.pixels,
    ...(pixels.bounds ? [pixels.bounds.x, pixels.bounds.y, pixels.bounds.width, pixels.bounds.height] : []),
];

const captureGag = ({
    archive,
    data,
    gag,
}: {
    archive: ResourceArchive;
    data: DgdsRuntimeState['data'];
    gag: number;
}): CapturedFrame[] => {
    // Construct the runtime the way the Johnny app does (browser-presentation.ts ->
    // browser-process.ts startProcess): a host-selected single gag (`adsSceneTag` +
    // `singleAdsScene`) with `hostManagedTransitions` on, since the Johnny app always
    // supplies `selectScene`. Under it ADS F010 is a non-blocking end-of-segment
    // marker; without it F010 runs the generic-DGDS interpreter alpha fade, a path
    // the app never takes. Deliberate differences from the app, all for
    // determinism/isolation: a seeded `random` (the app uses Math.random), a fresh
    // raster per gag (the app shares one across a story day), no `titleState` (so no
    // per-day island offset / ocean / night), and the faithful RNG left off (it is
    // opt-in via ?faithfulRng=on in the app too).
    const runtime = new DgdsRuntime({
        type: 'ADS',
        data,
        game: johnnyCastaway,
        resourceProvider: createEntryResourceProvider(archive.entries),
        surfaceFactory: createSoftwareSurface,
        timingCompatibility: createTimingCompatibility(),
        random: seededRandom(0x4a430000 + gag),
        adsSceneTag: gag,
        singleAdsScene: true,
        hostManagedTransitions: true,
    });

    const changes: CapturedFrame[] = [];
    let previousRevision: string | null = null;
    for (let tick = 1; tick <= 5000; tick++) {
        const result = runtime.tick(DGDS_TICK_MS);
        if (result.presentation.compose) {
            const revision = getCompositionRevision(runtime.state);
            if (revision !== previousRevision) {
                previousRevision = revision;
                composeTtmFrame(runtime.state);
                changes.push({
                    t: tick,
                    l: layerSnapshot(runtime.state),
                    o: result.frameOperations.map((op) => compactFrameOperation(op as FrameOperationLike)),
                    a: result.audioOperations.map((operation) => [operation.type, operation.sample]),
                    p: compactPixels(
                        (runtime.state.surface as unknown as { fingerprint(): SurfaceFingerprint }).fingerprint(),
                    ),
                });
            }
        }
        if (result.completed) return changes;
    }
    throw new Error(`Gag ${gag} did not complete within 5000 logical ticks`);
};

const verifyCampfireContinuity = ({ archive }: { archive: ResourceArchive }) => {
    const frames = captureGag({
        archive,
        data: archive.loadEntry('BUILDING.ADS') as unknown as DgdsRuntimeState['data'],
        gag: 7,
    });
    const bootRoutineTags = new Set([47, 75, 72, 144, 54, 79]);
    const fireTags = [44, 82, 83];
    let fireStarted = false;
    let checkedFrames = 0;
    let fireActiveLastFrame = false;

    for (const frame of frames) {
        // ACTIVE resource layers only (runState[0] !== 'f'). A finished scene lingers in
        // the layer snapshot until STOP removes it; counting those kept the boot-routine
        // window open past the fire's actual lifetime once order-independent ADS dispatch
        // tightened the handoffs. The invariant is "fire on screen while the boot routine
        // is ACTIVELY drawing" (verified: 0 violations across the gag).
        const resourceLayers = frame.l.filter((layer) => layer[0] === 3 && layer[2] !== 'f');
        const tags = new Set(resourceLayers.map((layer) => layer[1]));
        const finishedTags = new Set(
            frame.l.filter((layer) => layer[0] === 3 && layer[2] === 'f').map((layer) => layer[1]),
        );
        if (tags.has(44)) fireStarted = true;
        const fireActive = fireTags.some((tag) => tags.has(tag));
        // The self-rearming fire (`IF_PLAYED 3:44 -> ADD 3:44`) has the original's
        // one-tick gap: the node is in state 4 for one tick before the next walk re-ADDs
        // it (FUN_1048_1acb walk order; visible in the binary captures). composeTtmFrame
        // still draws the finished frame that tick, so a finished fire layer right after
        // an active one is on screen.
        const fireHeld = !fireActive && fireActiveLastFrame && fireTags.some((tag) => finishedTags.has(tag));
        fireActiveLastFrame = fireActive;
        if (!fireStarted || ![...bootRoutineTags].some((tag) => tags.has(tag))) continue;
        checkedFrames++;
        // The campfire fire is on screen continuously as one of its three forms:
        // "very lrg fire" (44) -> "fire slowly dying" (82) -> "just ambers" (83).
        if (!fireActive && !fireHeld) {
            throw new Error(`campfire fire disappeared during the boot routine at logical tick ${frame.t}`);
        }
    }

    if (checkedFrames === 0) throw new Error('campfire continuity check did not reach the boot routine');
    console.log(`campfire continuity: ${checkedFrames} retained actor frames`);
};

const verifyBathingActorContinuity = ({
    archive,
    data,
}: {
    archive: ResourceArchive;
    data: DgdsRuntimeState['data'];
}) => {
    const frames = captureGag({ archive, data, gag: 11 });
    const johnnyTags = new Set([3, 12, 11, 9, 17, 14, 15, 10, 16, 8, 18, 36]);
    const gullTags = new Set([21, 22, 23, 24, 25, 26, 28]);
    let johnnyStarted = false;
    let checkedFrames = 0;

    for (const frame of frames) {
        const tags = new Set(frame.l.filter((layer) => layer[0] === 5).map((layer) => layer[1]));
        if ([...johnnyTags].some((tag) => tags.has(tag))) johnnyStarted = true;
        if (!johnnyStarted || ![...gullTags].some((tag) => tags.has(tag))) continue;
        checkedFrames++;
        if (![...johnnyTags].some((tag) => tags.has(tag))) {
            throw new Error(`Johnny layer disappeared during the bathing gull sequence at logical tick ${frame.t}`);
        }
    }

    if (checkedFrames === 0) throw new Error('bathing continuity check did not reach concurrent Johnny/gull frames');
    console.log(`bathing actor continuity: ${checkedFrames} retained frames`);
};

const readGame = async () => {
    let mapBuffer: Buffer;
    let archiveBuffer: Buffer;
    try {
        [mapBuffer, archiveBuffer] = await Promise.all([
            readFile(path.join(dataDirectory, johnnyCastaway.resources.map)),
            readFile(path.join(dataDirectory, johnnyCastaway.resources.archive)),
        ]);
    } catch (error) {
        // Data absent (gitignored, proprietary) -> signal the caller to skip
        // gracefully. A genuine read error on PRESENT data still throws.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw new Error(
            `Golden rendering checks failed to read game data in ${dataDirectory}: ${(error as Error).message}`,
        );
    }
    const resources = loadResources(asArrayBuffer(mapBuffer), asArrayBuffer(archiveBuffer));
    const archive = resources.getResource(johnnyCastaway.resources.archive)!;
    return {
        archive,
        data: archive.loadEntry(johnnyCastaway.resources.activity) as unknown as DgdsRuntimeState['data'],
    };
};

// Gross-runaway guard against a render trail. Immediate-mode composition makes an
// accumulating trail structurally hard (each composed frame is independent), but a
// scene that never emits BEGIN_SCENE_FRAME would let its recorded frame grow without
// bound and pile up -- that shows as the retained-frame pixel count climbing and
// never falling back for many consecutive frames. Layer-level continuity and
// regenerated fingerprints cannot catch this class; an explicit run-length ceiling
// can.
//
// The RNG is seeded, so runs are deterministic. Limits are per gag, set generously
// above each scene's legitimate growth (dive-walk-out's emerge/splash builds for ~20
// frames; the bathing sequence for ~70) so only a runaway trips them.
//
// The signal is a STRICTLY INCREASING pixel count over many consecutive frames -- a
// moving sprite that is not being erased adds new pixels every frame. Equal-count
// frames (a held/static frame) and zero-count frames (a blank stretch, e.g. an
// off-screen ambient or a scene between draws) are NOT trails and must NOT extend a
// run: using >= instead of > conflates all three and false-positives on the long
// blank/held stretches a full-length gag legitimately contains (gag 1 on the real
// single-gag path has ~50 blank ambient frames that `>=` counted as one "run").
const TRAIL_RUN_LIMITS: Record<number, number> = { 11: 85 };
const DEFAULT_TRAIL_RUN_LIMIT = 45;
const verifyNoRenderTrail = (captures: Map<number, CapturedFrame[]>) => {
    for (const [gag, frames] of captures) {
        const pixelCounts = frames.map((frame) => frame.p[1]);
        let run = 1;
        let longestRun = 1;
        for (let index = 1; index < pixelCounts.length; index++) {
            run = pixelCounts[index]! > pixelCounts[index - 1]! ? run + 1 : 1;
            longestRun = Math.max(longestRun, run);
        }
        const limit = TRAIL_RUN_LIMITS[gag] ?? DEFAULT_TRAIL_RUN_LIMIT;
        if (longestRun > limit) {
            throw new Error(
                `gag ${gag}: retained-frame pixel count is non-decreasing for ${longestRun} consecutive ` +
                    `frames (limit ${limit}) -- a moving sprite is likely leaving a render trail`,
            );
        }
        console.log(`gag ${gag}: longest non-decreasing pixel-count run ${longestRun} (limit ${limit})`);
    }
};

interface ExpectedScenarioRecord {
    type: 'scenario';
    id: string;
    gag: number;
    frameCount: number;
    digest: string;
    frames: unknown[][];
}

interface ExpectedFrameRecord {
    type: 'frame';
    scenario: string;
    index: number;
    frame: unknown[];
}

type ExpectedRecord = ExpectedScenarioRecord | ExpectedFrameRecord | { type: string };

const main = async () => {
    const game = await readGame();
    if (!game) {
        // Extracted game data is proprietary and gitignored; on a clean clone
        // (and in CI) it is absent. Skip with a clear message and exit 0 rather
        // than throwing, so `test:golden` is safe to run anywhere.
        console.log(
            'test:golden skipped: no extracted game data in public/data/ ' +
                '(proprietary, not committed -- see README). Golden fidelity checks run ' +
                'only where the data is present.',
        );
        return;
    }
    verifyCampfireContinuity(game);
    verifyBathingActorContinuity(game);
    const captures = new Map<number, CapturedFrame[]>();
    for (const gag of new Set(scenarioDefinitions.map((scenario) => scenario.gag))) {
        captures.set(gag, captureGag({ ...game, gag }));
    }
    verifyNoRenderTrail(captures);

    const scenarios = Object.fromEntries(
        scenarioDefinitions.map((definition) => {
            const capturedFrames = captures.get(definition.gag)!.filter((frame) => definition.includes(frame.l));
            const frames = capturedFrames.map((frame) => [
                frame.t,
                digest({ layers: frame.l, frameOperations: frame.o, audioOperations: frame.a }),
                ...frame.p,
            ]);
            return [
                definition.id,
                {
                    gag: definition.gag,
                    frameCount: frames.length,
                    digest: digest(frames),
                    frames,
                },
            ];
        }),
    );
    const actual = {
        schema: 3,
        game: { id: johnnyCastaway.id, version: johnnyCastaway.version },
        timingProfile: createTimingCompatibility().profile,
        scenarios,
    };
    const records: Record<string, unknown>[] = [
        {
            type: 'header',
            schema: actual.schema,
            game: actual.game,
            timingProfile: actual.timingProfile,
        },
    ];
    for (const [id, scenario] of Object.entries(actual.scenarios)) {
        records.push({
            type: 'scenario',
            id,
            gag: scenario.gag,
            frameCount: scenario.frameCount,
            digest: scenario.digest,
        });
        scenario.frames.forEach((frame, index) =>
            records.push({
                type: 'frame',
                scenario: id,
                index,
                frame,
            }),
        );
    }
    const serialized = `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;

    if (update) {
        await mkdir(path.dirname(goldenPath), { recursive: true });
        await writeFile(goldenPath, serialized);
        console.log(`Updated ${path.relative(root, goldenPath)}`);
        return;
    }

    const expectedRecords = (await readFile(goldenPath, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as ExpectedRecord);
    const expected: { scenarios: Record<string, ExpectedScenarioRecord> } = { scenarios: {} };
    for (const record of expectedRecords) {
        if (record.type === 'scenario') {
            const s = record as ExpectedScenarioRecord;
            expected.scenarios[s.id] = { ...s, frames: [] };
        } else if (record.type === 'frame') {
            const f = record as ExpectedFrameRecord;
            expected.scenarios[f.scenario]?.frames.push(f.frame);
        }
    }
    for (const definition of scenarioDefinitions) {
        const id = definition.id;
        const wanted = expected.scenarios[id];
        const found = actual.scenarios[id]!;
        if (wanted?.digest !== found.digest || wanted?.frameCount !== found.frameCount) {
            const mismatch = found.frames.findIndex(
                (frame, index) => JSON.stringify(frame) !== JSON.stringify(wanted?.frames?.[index]),
            );
            throw new Error(
                `${id} diverged at retained-frame ${mismatch}; ` +
                    `expected ${wanted?.digest}/${wanted?.frameCount}, ` +
                    `received ${found.digest}/${found.frameCount}`,
            );
        }
        console.log(`${id}: ${found.frameCount} retained frames (${found.digest})`);
    }
};

await main();
