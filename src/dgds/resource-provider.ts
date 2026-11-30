import { loadResourceEntry } from './resource.ts';
import type { LoadedResource, ResourceEntry } from './resource.ts';

export interface ResourceProvider {
    has?: (name: string) => boolean;
    names?: () => string[];
    /** Resolved assets may be shared across runtimes. Treat them as read-only. */
    resolve: (name: string) => LoadedResource | undefined;
}

export interface EntryResourceProvider extends ResourceProvider {
    has: (name: string) => boolean;
    names: () => string[];
}

interface EntryResourceProviderOptions {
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
    const decodedByName = new Map<string, LoadedResource>();

    return Object.freeze({
        has: (name: string) => entriesByName.has(name),
        names: () => [...entriesByName.keys()],
        resolve(name: string) {
            const cached = decodedByName.get(name);
            if (cached !== undefined) return cached;
            const entry = entriesByName.get(name);
            if (entry === undefined) return undefined;
            const decoded = decode(entry);
            decodedByName.set(name, decoded);
            return decoded;
        },
    });
};
