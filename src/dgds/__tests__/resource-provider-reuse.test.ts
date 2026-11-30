import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { isSupportedResourceType, type LoadedResource } from '../resource.ts';
import type { EntryResourceProvider } from '../resource-provider.ts';
import { getCompositionRevision } from '../hosts/composition-signature.ts';
import { composeTtmFrame } from '../scripting/composition.ts';
import type { SurfaceFingerprint } from '../scripting/surface.ts';
import { createGagResourceProvider, driveGag, hasData } from '../scripting/__tests__/support/drive-gag.ts';

const resourceHash = (resource: LoadedResource): string => {
    const data =
        'images' in resource
            ? {
                  ...resource,
                  images: resource.images.map(({ width, height, buffer, palette }) => ({
                      width,
                      height,
                      buffer,
                      palette,
                  })),
              }
            : resource;
    const json = JSON.stringify(data, (_key, value: unknown) => {
        if (!ArrayBuffer.isView(value)) return value;
        const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        return createHash('sha256').update(bytes).digest('hex');
    });
    return createHash('sha256').update(json).digest('hex');
};

const renderVisit = (tag: number, resourceProvider: EntryResourceProvider) => {
    const frames: { tick: number; pixels: SurfaceFingerprint }[] = [];
    let revision: string | undefined;
    const { completed } = driveGag({
        adsName: 'ACTIVITY.ADS',
        tag,
        seed: 0x4a430000 + tag,
        resourceProvider,
        onTick(runtime, result, tick) {
            if (!result.presentation.compose) return;
            const nextRevision = getCompositionRevision(runtime.state);
            if (nextRevision === revision) return;
            revision = nextRevision;
            composeTtmFrame(runtime.state);
            frames.push({ tick, pixels: runtime.state.surface!.fingerprint() });
        },
    });
    expect(completed).toBe(true);
    expect(frames.some(({ pixels }) => (pixels.pixels ?? 0) > 0)).toBe(true);
    return frames;
};

it.skipIf(!hasData)(
    'reuses decoded assets across gag visits without changing frames or resource contents',
    () => {
        const shared = createGagResourceProvider();
        const resources = shared
            .names()
            .filter((name) => isSupportedResourceType(name.split('.')[1] ?? ''))
            .map((name) => {
                const resource = shared.resolve(name)!;
                return { name, resource, hash: resourceHash(resource) };
            });
        expect(resources.length).toBeGreaterThan(0);

        const dive = renderVisit(4, createGagResourceProvider());
        const bathing = renderVisit(11, createGagResourceProvider());
        expect(renderVisit(4, shared)).toEqual(dive);
        expect(renderVisit(11, shared)).toEqual(bathing);
        expect(renderVisit(4, shared)).toEqual(dive);

        for (const { name, resource, hash } of resources) {
            expect(shared.resolve(name), name).toBe(resource);
            expect(resourceHash(resource), name).toBe(hash);
        }
    },
    30_000,
);
