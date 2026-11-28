import { loadResourceEntry } from './resource.ts';
import type { LoadedResource, ResourceEntry } from './resource.ts';

export interface ResourceProvider {
    has?: (name: string) => boolean;
    names?: () => string[];
    resolve: (name: string) => LoadedResource | undefined;
}

export interface EntryResourceProvider extends ResourceProvider {
    has: (name: string) => boolean;
    names: () => string[];
}

export interface EntryResourceProviderOptions {
    decode?: (entry: ResourceEntry) => LoadedResource;
}

/**
 * Adapt archive entries to the synchronous named-resource contract consumed by
 * the DGDS runtime. Decoding remains synchronous because authored scripts may
 * draw a resource later in the same interpreter pass.
 */
export const createEntryResourceProvider = (
    entries: readonly ResourceEntry[],
    { decode = loadResourceEntry }: EntryResourceProviderOptions = {},
): EntryResourceProvider => {
    if (!Array.isArray(entries)) {
        throw new TypeError('Entry resource provider requires an entries array');
    }
    const entriesByName = new Map(entries.map((entry) => [entry.name, entry]));

    return Object.freeze({
        has: (name: string) => entriesByName.has(name),
        names: () => [...entriesByName.keys()],
        resolve(name: string) {
            const entry = entriesByName.get(name);
            return entry === undefined ? undefined : decode(entry);
        },
    });
};
