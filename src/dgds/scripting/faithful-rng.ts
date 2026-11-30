// Bit-faithful port of the original 1993 DGDS "Johnny Castaway" binary RNG.
//
// The binary's random generator `FUN_1018_1e86` (NE seg 4, off 0x1e86) is a
// 56-word additive lagged-Fibonacci generator. Its state (two lag indices plus
// the 56 seed words) is BAKED into `SCRANTIC.SCR` at file offset 0x19ae2 — there
// is no srand()/clock seeding, so the word stream is identical on every boot.
//
// Decompiled core (Ghidra `FUN_1018_1e86`):
//   iVar2  = DAT_1068_1ce4 * 2;                       // i (updated/returned index)
//   piVar1 = table + i;
//   *piVar1 = *piVar1 + table[DAT_1068_1ce2];         // table[i] += table[j]
//   DAT_1068_1ce4 = (i + 1) % 56;                     // i advances, wraps at 56
//   DAT_1068_1ce2 = (j + 1) % 56;                     // j advances, wraps at 56
//   return table[i];                                  // the just-updated word
//
// Memory layout in DGROUP (== file offset 0x19ae2 for the shipped SCRANTIC.SCR):
//   0x1ce2  DAT_1068_1ce2  = j (addend index)         initial 24 (0x18)
//   0x1ce4  DAT_1068_1ce4  = i (updated/returned)     initial 55 (0x37)
//   0x1ce6  table[0..55]   = 56 non-zero 16-bit words (little-endian)
//
// The addition is a plain 16-bit wraparound (mod 2^16); the returned word is the
// raw, unsigned 16-bit result. Validated bit-for-bit against the running binary
// under a patched DOSBox-X over 20000 consecutive draws (0 divergences):
// see tools/faithfulness-oracle/rng-port.md.

// File offset of the baked RNG state inside SCRANTIC.SCR. DATA seg 1068:0000
// maps to file 0x17e00, so 1068:1ce2 == file 0x19ae2.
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

/**
 * Extract the baked lagged-Fibonacci seed (lag indices + 56-word table) from a
 * SCRANTIC.SCR buffer.
 */
export function extractFaithfulSeed(
    data: Uint8Array | ArrayBuffer,
    offset = FAITHFUL_RNG_SEED_OFFSET,
): { i: number; j: number; table: Uint16Array } {
    const view = ArrayBuffer.isView(data)
        ? new DataView(data.buffer, data.byteOffset, data.byteLength)
        : new DataView(data);
    const j = view.getUint16(offset, true); // DAT_1068_1ce2
    const i = view.getUint16(offset + 2, true); // DAT_1068_1ce4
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

/**
 * Binary helper FUN_1018_1f1b: each weight occupies weight*655 raw
 * values, with an inclusive boundary. It returns a 1-based bucket or 0
 * for the 35 values above a full 100-point table.
 */
export const selectWeightedBucket = (rawWord: number, weights: readonly number[]): number => {
    let remaining = rawWord;
    for (let index = 0; index < weights.length; index++) {
        const threshold = (weights[index] ?? 0) * 655;
        if (remaining <= threshold) return index + 1;
        remaining -= threshold;
    }
    return 0;
};

/**
 * Create a bit-faithful reproduction of the binary's RNG.
 * Pass `options.onDraw` to observe ordered raw draws against an emulator trace.
 */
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
        // table[i] += table[j] (16-bit wraparound); return the updated word.
        const value = ((table[i] ?? 0) + (table[j] ?? 0)) & 0xffff;
        table[i] = value;
        i = i + 1 === FAITHFUL_RNG_TABLE_SIZE ? 0 : i + 1;
        j = j + 1 === FAITHFUL_RNG_TABLE_SIZE ? 0 : j + 1;
        onDraw?.(Object.freeze({ ordinal: ordinal++, site, raw: value }));
        return value;
    };

    return {
        nextWord,
        // Drop-in for state.random: maps the raw word to [0, 1). NOTE: generic
        // float sites (SET_TIMER etc.) that do Math.floor(random()*N) will NOT
        // exactly match the binary's `word % N`; use pick() for weighted RANDOM.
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
        // Faithful weighted-index selection (binary FUN_1048_0cda):
        //   iVar3 = abs((int16)(raw % total)) + 1. The division uses unsigned
        //   operands; only its remainder is interpreted as signed. For the
        //   shipped ADS weights (small totals), this is raw % total + 1.
        // Consumes exactly one raw word, matching the binary's draw accounting.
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

/**
 * Convenience: build a faithful RNG straight from a raw SCRANTIC.SCR archive
 * buffer (the same bytes the resource loader receives). One instance produces a
 * single continuous stream — reuse it across the whole session, mirroring the
 * binary's single shared generator (do NOT create a fresh one per gag).
 */
export function faithfulRandomFromArchive(
    scrBytes: Uint8Array | ArrayBuffer,
    options?: FaithfulRngOptions,
): FaithfulRng {
    return createFaithfulRng(extractFaithfulSeed(scrBytes), options);
}
