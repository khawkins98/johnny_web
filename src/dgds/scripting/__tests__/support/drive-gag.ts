import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { johnnyCastaway } from '../../../../games/johnny/manifest.ts';
import { loadResources } from '../../../resource.ts';
import type { LoadedAdsResource, LoadedResource, ResourceArchive } from '../../../resource.ts';
import { createEntryResourceProvider } from '../../../resource-provider.ts';
import type { EntryResourceProvider, ResourceProvider } from '../../../resource-provider.ts';
import { DgdsRuntime } from '../../runtime.ts';
import type { DgdsTickResult, DgdsTitleState } from '../../runtime.ts';
import { DGDS_TICK_MS } from '../../timing.ts';
import { createSoftwareSurface } from '../../surface.ts';
import { createTimingCompatibility } from '../../timing-compatibility.ts';

const dataDir = process.env.JOHNNY_DATA_DIR
    ? path.resolve(process.env.JOHNNY_DATA_DIR)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../public/data');

export const hasData =
    existsSync(path.join(dataDir, johnnyCastaway.resources.map)) &&
    existsSync(path.join(dataDir, johnnyCastaway.resources.archive));

const asArrayBuffer = (b: Buffer): ArrayBuffer =>
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export const seededRandom = (seed: number): (() => number) => {
    let s = seed >>> 0;
    return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 0x100000000);
};

let cachedArchive: ResourceArchive | null = null;
const archive = (): ResourceArchive => {
    if (!cachedArchive) {
        const resources = loadResources(
            asArrayBuffer(readFileSync(path.join(dataDir, johnnyCastaway.resources.map))),
            asArrayBuffer(readFileSync(path.join(dataDir, johnnyCastaway.resources.archive))),
        );
        const found = resources.getResource(johnnyCastaway.resources.archive);
        if (!found) throw new Error(`Missing resource archive ${johnnyCastaway.resources.archive}`);
        cachedArchive = found;
    }
    return cachedArchive;
};

export const loadAds = (adsName: string): LoadedAdsResource => archive().loadEntry(adsName) as LoadedAdsResource;

export const createGagResourceProvider = (): EntryResourceProvider => createEntryResourceProvider(archive().entries);

let cachedProvider: EntryResourceProvider | null = null;
export const resolveEntry = (name: string): LoadedResource | undefined => {
    cachedProvider ??= createGagResourceProvider();
    return cachedProvider.resolve(name);
};

export interface DriveGagOptions {
    adsName: string;
    tag: number;
    seed?: number;
    maxTicks?: number;
    onTick?: ((runtime: DgdsRuntime, result: DgdsTickResult, tick: number) => void) | null;
    onEvent?: ((type: string, data: Record<string, unknown>) => void) | null;
    faithfulPick?: ((total: number) => number) | null;
    hostManagedTransitions?: boolean;
    titleState?: DgdsTitleState | null;
    resourceProvider?: ResourceProvider;
}

export interface DriveGagResult {
    completed: boolean;
    ticks: number;
    seen: Set<number>;
    runtime: DgdsRuntime;
}

export const driveGag = ({
    adsName,
    tag,
    seed = 1,
    maxTicks = 5000,
    onTick = null,
    onEvent = null,
    faithfulPick = null,
    hostManagedTransitions = true,
    titleState = null,
    resourceProvider,
}: DriveGagOptions): DriveGagResult => {
    const data = resourceProvider ? (resourceProvider.resolve(adsName) as LoadedAdsResource) : loadAds(adsName);
    const runtime = new DgdsRuntime({
        type: 'ADS',
        data,
        game: johnnyCastaway,
        resourceProvider: resourceProvider ?? createGagResourceProvider(),
        surfaceFactory: createSoftwareSurface,
        timingCompatibility: createTimingCompatibility(),
        random: seededRandom(seed),
        ...(faithfulPick ? { faithfulPick } : {}),
        singleAdsScene: true,
        hostManagedTransitions,
        adsSceneTag: tag,
        ...(titleState ? { titleState } : {}),
    });
    if (onEvent) {
        runtime.state.trace = { record: (type, eventData = {}) => onEvent(type, eventData) };
    }
    const seen = new Set<number>();
    let completed = false;
    let ticks = 0;
    for (let tick = 1; tick <= maxTicks; tick++) {
        const result = runtime.tick(DGDS_TICK_MS);
        for (const scene of runtime.state.scenes) seen.add(scene.tagId);
        onTick?.(runtime, result, tick);
        ticks = tick;
        if (result.completed) {
            completed = true;
            break;
        }
    }
    return { completed, ticks, seen, runtime };
};
