import { getString } from './utils/string.ts';
import { loadADSResourceEntry } from './resources/ads.ts';
import type { LoadedAdsResource } from './resources/ads.ts';
import { loadBMPResourceEntry } from './resources/bmp.ts';
import type { LoadedBmpResource } from './resources/bmp.ts';
import { loadPALResourceEntry } from './resources/pal.ts';
import type { LoadedPalResource } from './resources/pal.ts';
import { loadSCRResourceEntry } from './resources/scr.ts';
import type { LoadedScrResource } from './resources/scr.ts';
import { loadTTMResourceEntry } from './resources/ttm.ts';
import type { LoadedTtmResource } from './resources/ttm.ts';

export type { SpriteImage, LoadedBmpResource } from './resources/bmp.ts';
export type { LoadedAdsResource, AdsCommand, AdsScene, AdsTag, AdsResourceRef } from './resources/ads.ts';
export type { LoadedPalResource } from './resources/pal.ts';
export type { LoadedScrResource } from './resources/scr.ts';
export type { LoadedTtmResource, TtmCommand, TtmScene, TtmTag } from './resources/ttm.ts';

export type LoadedResource =
    LoadedAdsResource | LoadedBmpResource | LoadedPalResource | LoadedScrResource | LoadedTtmResource;

export interface ResourceEntry {
    name: string;
    type: string;
    size: number;
    offset: number;
    compressedSize: number;
    buffer: ArrayBuffer;
    data: DataView;
}

export interface ResourceArchive {
    name: string;
    numEntries: number;
    size: number;
    entries: ResourceEntry[];
    getEntry: (name: string) => ResourceEntry | undefined;
    loadEntry: (name: string) => LoadedResource | null;
}

interface ResourceHeader {
    unk0: number;
    unk1: number;
    unk2: number;
    unk3: number;
    numResources: number;
    unk5: number;
}

export interface ResourceIndex {
    header: ResourceHeader;
    resources: ResourceArchive[];
    getResource: (name: string) => ResourceArchive | undefined;
}

const INDEX_STRING_SIZE = 12;
const INDEX_HEADER_SIZE = 6;

interface ResourceLoaderSpec {
    readonly type: string;
    readonly callback: (entry: ResourceEntry) => LoadedResource;
}

const ResourceType: readonly ResourceLoaderSpec[] = [
    { type: 'ADS', callback: loadADSResourceEntry }, // Animation sequences
    { type: 'BMP', callback: loadBMPResourceEntry }, // Various raw images
    { type: 'PAL', callback: loadPALResourceEntry }, // VGA palette
    { type: 'SCR', callback: loadSCRResourceEntry }, // Background raw images
    { type: 'TTM', callback: loadTTMResourceEntry }, // Scripting macros
];

/**
 * Load all Resource details based on index resource file
 */
export const loadResources = (buffer: ArrayBuffer, resbuffer: ArrayBuffer): ResourceIndex => {
    let offset = 0;
    const resources: ResourceArchive[] = [];
    const data = new DataView(buffer, offset, buffer.byteLength);

    const header: ResourceHeader = {
        unk0: data.getUint8(offset),
        unk1: data.getUint8(offset + 1),
        unk2: data.getUint8(offset + 2),
        unk3: data.getUint8(offset + 3),
        numResources: data.getUint8(offset + 4),
        unk5: data.getUint8(offset + 5),
    };
    offset += INDEX_HEADER_SIZE;

    for (let r = 0; r < header.numResources; r += 1) {
        let innerOffset = offset;
        const entries: ResourceEntry[] = [];
        const res: ResourceArchive = {
            name: getString(data, innerOffset, INDEX_STRING_SIZE),
            numEntries: data.getUint16(innerOffset + 13, true),
            size: resbuffer.byteLength,
            entries,
            getEntry: (name) => entries.find((e) => e.name === name),
            loadEntry: (name) => {
                const entry = res.getEntry(name);
                if (entry !== undefined) {
                    return loadResourceEntry(entry);
                }
                return null;
            },
        };
        resources.push(res);
        innerOffset += 15;

        const resData = new DataView(resbuffer, 0, res.size);

        for (let e = 0; e < res.numEntries; e += 1) {
            const entrySize = data.getUint16(innerOffset, true);
            const entryOffset = data.getUint32(innerOffset + 4, true);
            const name = getString(resData, entryOffset, INDEX_STRING_SIZE);
            const entryCompressedSize = resData.getUint32(entryOffset + 13, true);
            const startOffset = entryOffset + 17;
            const endOffset = startOffset + entryCompressedSize;

            const entry: ResourceEntry = {
                name,
                type: name.split('.')[1] ?? '',
                size: entrySize,
                offset: entryOffset,
                compressedSize: entryCompressedSize,
                buffer: resbuffer.slice(startOffset, endOffset),
                data: new DataView(resbuffer, startOffset, entryCompressedSize),
            };
            innerOffset += 8;

            res.entries.push(entry);
        }
        offset = innerOffset;
    }

    return {
        header,
        resources,
        getResource: (name) => resources.find((r) => r.name === name),
    };
};

export const isSupportedResourceType = (type: string): boolean => ResourceType.some((r) => r.type === type);

export const loadResourceEntry = (entry: ResourceEntry): LoadedResource => {
    const resType = ResourceType.find((r) => r.type === entry.type);
    if (!resType) {
        throw new TypeError(`Unsupported resource entry type: ${entry.type}`);
    }
    return resType.callback(entry);
};
