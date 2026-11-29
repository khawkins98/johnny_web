// Bit-faithful port of the original 1993 DGDS "Johnny Castaway" binary RNG.

export const FAITHFUL_RNG_SEED_OFFSET = 0x19ae2;
const FAITHFUL_RNG_TABLE_SIZE = 56;

interface FaithfulSeed {
    i: number;
    j: number;
    table: ArrayLike<number>;
}

export interface FaithfulRngDraw {
    readonly ordinal: number;
    readonly site: string;
    readonly raw: number;
}

interface FaithfulRngOptions {
    onDraw?: ((draw: FaithfulRngDraw) => void) | null;
}

export interface FaithfulRng {
    nextWord: (site?: string) => number;
    random: () => number;
    modulo: (divisor: number, site?: string) => number;
    bit: (mask: number, site?: string) => number;
    weightedBucket: (weights: readonly number[], site?: string) => number;
    pick: (total: number, site?: string) => number;
    getState: () => { i: number; j: number; table: Uint16Array };
}

export function extractFaithfulSeed(
    data: Uint8Array | ArrayBuffer,
    offset = FAITHFUL_RNG_SEED_OFFSET,
): { i: number; j: number; table: Uint16Array } {
    const view = ArrayBuffer.isView(data)
        ? new DataView(data.buffer, data.byteOffset, data.byteLength)
        : new DataView(data);
    const j = view.getUint16(offset, true);
    const i = view.getUint16(offset + 2, true);
    if (i >= FAITHFUL_RNG_TABLE_SIZE || j >= FAITHFUL_RNG_TABLE_SIZE) {
        throw new RangeError(
            `extractFaithfulSeed: invalid lag indices (${i}, ${j}); expected < ${FAITHFUL_RNG_TABLE_SIZE}`,
        );
    }
    const table = new Uint16Array(FAITHFUL_RNG_TABLE_SIZE);
    let hasNonZero = false;
    for (let k = 0; k < FAITHFUL_RNG_TABLE_SIZE; k++) {
        const word = view.getUint16(offset + 4 + k * 2, true);
        table[k] = word;
        if (word !== 0) hasNonZero = true;
    }
    if (!hasNonZero) {
        throw new RangeError('extractFaithfulSeed: seed table is all zeros');
    }
    return { i, j, table };
}

export const selectWeightedBucket = (rawWord: number, weights: readonly number[]): number => {
    let remaining = rawWord;
    for (let index = 0; index < weights.length; index++) {
        const threshold = (weights[index] ?? 0) * 655;
        if (remaining <= threshold) return index + 1;
        remaining -= threshold;
    }
    return 0;
};

export function createFaithfulRng(seed: FaithfulSeed, { onDraw = null }: FaithfulRngOptions = {}): FaithfulRng {
    if (!seed || typeof seed.i !== 'number' || typeof seed.j !== 'number' || !seed.table) {
        throw new Error('createFaithfulRng: seed must be { i, j, table }');
    }
    if (seed.table.length !== FAITHFUL_RNG_TABLE_SIZE) {
        throw new Error(`createFaithfulRng: table must have ${FAITHFUL_RNG_TABLE_SIZE} words`);
    }
    const table = new Uint16Array(FAITHFUL_RNG_TABLE_SIZE);
    for (let k = 0; k < FAITHFUL_RNG_TABLE_SIZE; k++) table[k] = (seed.table[k] ?? 0) & 0xffff;
    let i = seed.i % FAITHFUL_RNG_TABLE_SIZE;
    let j = seed.j % FAITHFUL_RNG_TABLE_SIZE;
    let ordinal = 0;

    const nextWord = (site = 'unclassified'): number => {
        const value = ((table[i] ?? 0) + (table[j] ?? 0)) & 0xffff;
        table[i] = value;
        i = i + 1 === FAITHFUL_RNG_TABLE_SIZE ? 0 : i + 1;
        j = j + 1 === FAITHFUL_RNG_TABLE_SIZE ? 0 : j + 1;
        onDraw?.(Object.freeze({ ordinal: ordinal++, site, raw: value }));
        return value;
    };

    return {
        nextWord,
        random: () => nextWord('math-random-adapter') / 0x10000,
        modulo: (divisor: number, site = 'unsigned-modulo'): number => {
            if (!Number.isInteger(divisor) || divisor <= 0) {
                throw new RangeError('Faithful RNG modulo divisor must be a positive integer');
            }
            return nextWord(site) % divisor;
        },
        bit: (mask: number, site = 'bit-test'): number => nextWord(site) & mask,
        weightedBucket: (weights: readonly number[], site = 'weighted-bucket'): number =>
            selectWeightedBucket(nextWord(site), weights),
        pick: (total: number, site = 'ads-random'): number => {
            const raw = nextWord(site);
            if (!(total > 0)) return 1;
            const remainder = raw % total;
            const signedRemainder = (remainder << 16) >> 16;
            return Math.abs(signedRemainder) + 1;
        },
        getState: () => ({ i, j, table: table.slice() }),
    };
}

export function faithfulRandomFromArchive(
    scrBytes: Uint8Array | ArrayBuffer,
    options?: FaithfulRngOptions,
): FaithfulRng {
    return createFaithfulRng(extractFaithfulSeed(scrBytes), options);
}
