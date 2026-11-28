const deepFreeze = <T>(value: T): T => {
    if (!value || typeof value !== 'object') return value;
    Object.values(value).forEach(deepFreeze);
    return Object.isFrozen(value) ? value : Object.freeze(value);
};

function requireString(value: unknown, path: string): asserts value is string {
    if (typeof value !== 'string' || value.length === 0) {
        throw new TypeError(`Bottle game package requires ${path}`);
    }
}

export interface GameResourcesSpec {
    readonly map: string;
    readonly archive: string;
    readonly intro?: string;
    readonly activity?: string;
    readonly aliases?: Record<string, string>;
}

export interface GameAudioSpec {
    readonly archive: string;
    readonly sampleOffsets: readonly number[];
    readonly baseRate?: number;
}

export interface GamePackageDefinition {
    readonly id: string;
    readonly title: string;
    readonly version: string;
    readonly resources: GameResourcesSpec;
    readonly background?: Record<string, unknown>;
    readonly audio?: GameAudioSpec;
}

/**
 * Validate and freeze the title/version knowledge supplied to Bottle DGDS.
 *
 * The base contract contains identity and archive discovery only. Individual
 * hosts validate optional capabilities such as presentation entry points,
 * background metadata, audio catalogues, or interaction models.
 */
export const defineGamePackage = <T extends GamePackageDefinition>(definition: T): Readonly<T> => {
    if (!definition || typeof definition !== 'object') {
        throw new TypeError('Bottle game package must be an object');
    }

    requireString(definition.id, 'id');
    requireString(definition.title, 'title');
    requireString(definition.version, 'version');
    requireString(definition.resources?.map, 'resources.map');
    requireString(definition.resources?.archive, 'resources.archive');
    return deepFreeze(definition);
};
