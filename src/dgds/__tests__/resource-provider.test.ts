import { describe, expect, it, vi } from 'vitest';
import { createEntryResourceProvider } from '../resource-provider.ts';
import type { LoadedResource, ResourceEntry } from '../resource.ts';

const stubEntry = (name: string): ResourceEntry => ({
    name,
    type: name.split('.')[1] ?? '',
    size: 0,
    offset: 0,
    compressedSize: 0,
    buffer: new ArrayBuffer(0),
    data: new DataView(new ArrayBuffer(0)),
});

describe('entry resource provider', () => {
    it('resolves an exact archive name through the injected decoder', () => {
        const entry = stubEntry('SPRITES.BMP');
        const decoded = { name: entry.name, type: 'BMP', width: 0, height: 0, numImages: 0, images: [] };
        const decode = vi.fn(() => decoded as LoadedResource);
        const provider = createEntryResourceProvider([entry], { decode });

        expect(provider.has('SPRITES.BMP')).toBe(true);
        expect(provider.names()).toEqual(['SPRITES.BMP']);
        expect(provider.resolve('SPRITES.BMP')).toBe(decoded);
        expect(decode).toHaveBeenCalledWith(entry);
    });

    it('returns undefined without invoking the decoder for a missing name', () => {
        const decode = vi.fn();
        const provider = createEntryResourceProvider([], { decode });

        expect(provider.names()).toEqual([]);
        expect(provider.resolve('MISSING.TTM')).toBeUndefined();
        expect(decode).not.toHaveBeenCalled();
    });
});
