/**
 * Pure deterministic Synthetic DGDS Fixture Builder (zero `public/data/` dependency).
 *
 * Generates byte-accurate RESOURCE.MAP, RESOURCE.001, and SCRANTIC.SCR payloads
 * matching all DGDS resource decoders, Johnny Castaway manifest asset/frame/audio
 * contracts, and all 65 unique (script, tagId) scenes in JOHNNY_SCENES.
 */

export const FAITHFUL_RNG_SEED_OFFSET = 0x19ae2;
export const FAITHFUL_RNG_MIN_SIZE = 0x19b56;
export const WALK_TABLE_OFFSET = 0x188ea;
export const WALK_TABLE_END = 0x1945a;
export const SCRANTIC_MIN_SIZE = 0x46000;

export const JOHNNY_SAMPLE_OFFSETS: readonly number[] = [
    -1, 0x1dc00, 0x20800, 0x20e00, 0x22c00, 0x24000, 0x24c00, 0x28a00, 0x2c600, 0x2d000, 0x2de00, -1, 0x34400, 0x32e00,
    0x39c00, 0x43400, 0x37200, 0x37e00, 0x45a00, 0x3ae00, 0x3e600, 0x3f400, 0x41200, 0x42600, 0x42c00, 0x43400,
];

/** All 10 .ADS scripts and their 65 unique tagIds referenced in JOHNNY_SCENES. */
export const SYNTHETIC_ADS_TAGS: Readonly<Record<string, readonly number[]>> = {
    'ACTIVITY.ADS': [1, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    'BUILDING.ADS': [1, 2, 3, 4, 5, 6, 7, 8, 9],
    'FISHING.ADS': [1, 2, 3, 4, 5, 6, 7, 8],
    'JOHNNY.ADS': [1, 2, 3, 4, 5, 6],
    'MARY.ADS': [1, 2, 3, 4, 5],
    'MISCGAG.ADS': [1, 2],
    'STAND.ADS': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 16],
    'SUZY.ADS': [1, 2],
    'VISITOR.ADS': [1, 3, 4, 5, 6, 7],
    'WALKSTUF.ADS': [1, 2, 3],
};

export interface SyntheticDgdsOptions {
    /** Omit INTRO.SCR from RESOURCE.MAP / RESOURCE.001 (F3-T2-05). */
    readonly omitIntro?: boolean;
    /** Pad RESOURCE.001 to >= 0x19B56 with a valid 56-word RNG seed at 0x19AE2 (default: true). */
    readonly padResourceForRng?: boolean;
    /** Truncate SCRANTIC.SCR below walk-table boundary 0x1945A (F4-T2-03). */
    readonly truncateWalkTable?: boolean;
    /** Omit RNG seed from SCRANTIC.SCR (use with padResourceForRng: false for F4-T2-04). */
    readonly omitScranticSeed?: boolean;
    /** Include valid non-zero walk frames in SCRANTIC.SCR walk table instead of -1 sentinel. */
    readonly includeWalkFrames?: boolean;
}

export interface SyntheticDgdsEntry {
    readonly name: string;
    readonly payload: Uint8Array;
}

export interface SyntheticDgdsResult {
    readonly resourceMap: Uint8Array;
    readonly resource001: Uint8Array;
    readonly scranticScr: Uint8Array;
    readonly entries: readonly SyntheticDgdsEntry[];
}

class ByteBuilder {
    private chunks: number[] = [];

    pushByte(b: number): this {
        this.chunks.push(b & 0xff);
        return this;
    }

    pushBytes(bytes: ArrayLike<number>): this {
        for (let i = 0; i < bytes.length; i += 1) {
            this.chunks.push((bytes[i] ?? 0) & 0xff);
        }
        return this;
    }

    pushAscii(text: string): this {
        for (let i = 0; i < text.length; i += 1) {
            this.chunks.push(text.charCodeAt(i) & 0xff);
        }
        return this;
    }

    pushFixedAscii(text: string, size: number): this {
        for (let i = 0; i < size; i += 1) {
            this.chunks.push(i < text.length ? text.charCodeAt(i) & 0xff : 0);
        }
        return this;
    }

    pushU16(v: number): this {
        this.chunks.push(v & 0xff, (v >>> 8) & 0xff);
        return this;
    }

    pushI16(v: number): this {
        const u = v & 0xffff;
        this.chunks.push(u & 0xff, (u >>> 8) & 0xff);
        return this;
    }

    pushU32(v: number): this {
        this.chunks.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
        return this;
    }

    toUint8Array(): Uint8Array {
        return new Uint8Array(this.chunks);
    }
}

/** Encode bytes using DGDS compressionType = 1 (RLE literal/repeat chunks). */
export const encodeRle = (raw: Uint8Array): Uint8Array => {
    const out: number[] = [];
    let i = 0;
    while (i < raw.length) {
        const first = raw[i] ?? 0;
        let run = 1;
        while (i + run < raw.length && run < 127 && (raw[i + run] ?? 0) === first) {
            run += 1;
        }
        if (run >= 2) {
            out.push(0x80 | run, first);
            i += run;
            continue;
        }
        const litStart = i;
        let litLen = 0;
        while (i + litLen < raw.length && litLen < 127) {
            const cur = raw[i + litLen] ?? 0;
            const next = i + litLen + 1 < raw.length ? (raw[i + litLen + 1] ?? 0) : -1;
            const next2 = i + litLen + 2 < raw.length ? (raw[i + litLen + 2] ?? 0) : -1;
            if (cur === next && cur === next2 && litLen > 0) {
                break;
            }
            litLen += 1;
        }
        if (litLen === 0) {
            litLen = 1;
        }
        out.push(litLen);
        for (let k = 0; k < litLen; k += 1) {
            out.push(raw[litStart + k] ?? 0);
        }
        i += litLen;
    }
    return new Uint8Array(out);
};

const packNibbles = (indices: Uint8Array): Uint8Array => {
    const packed = new Uint8Array(Math.ceil(indices.length / 2));
    for (let i = 0; i < indices.length; i += 2) {
        const hi = (indices[i] ?? 0) & 0x0f;
        const lo = (indices[i + 1] ?? 0) & 0x0f;
        packed[i >> 1] = (hi << 4) | lo;
    }
    return packed;
};

/** Build a RLE-compressed SCR resource (640x480 by default). */
export const buildSyntheticScr = (
    width: number,
    height: number,
    fillAt: (x: number, y: number) => number,
): Uint8Array => {
    const rawIndices = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            rawIndices[y * width + x] = fillAt(x, y) & 0x0f;
        }
    }
    const packed = packNibbles(rawIndices);
    const compressed = encodeRle(packed);

    const b = new ByteBuilder();
    b.pushAscii('SCR\0');
    b.pushU16(width * height);
    b.pushU16(0);
    b.pushAscii('DIM\0');
    b.pushU32(4);
    b.pushU16(width);
    b.pushU16(height);
    b.pushAscii('BIN\0');
    b.pushU32(5 + compressed.length);
    b.pushByte(1); // compressionType = 1 (RLE)
    b.pushU32(packed.length);
    b.pushBytes(compressed);
    return b.toUint8Array();
};

export interface BmpFrameSpec {
    readonly width: number; // must be even
    readonly height: number;
    readonly colorIndex: number;
}

/** Build a RLE-compressed multi-frame BMP resource with even-width frames. */
export const buildSyntheticBmp = (frames: readonly BmpFrameSpec[]): Uint8Array => {
    let totalPixels = 0;
    let maxW = 0;
    let maxH = 0;
    for (const f of frames) {
        if (f.width % 2 !== 0) {
            throw new RangeError(`Synthetic BMP frame width must be even, got ${f.width}`);
        }
        totalPixels += f.width * f.height;
        maxW = Math.max(maxW, f.width);
        maxH = Math.max(maxH, f.height);
    }

    const allIndices = new Uint8Array(totalPixels);
    let cursor = 0;
    for (let fi = 0; fi < frames.length; fi += 1) {
        const f = frames[fi]!;
        const count = f.width * f.height;
        const color = f.colorIndex & 0x0f;
        for (let p = 0; p < count; p += 1) {
            allIndices[cursor + p] = color;
        }
        cursor += count;
    }

    const packed = packNibbles(allIndices);
    const compressed = encodeRle(packed);

    const b = new ByteBuilder();
    b.pushAscii('BMP\0');
    b.pushU16(maxW);
    b.pushU16(maxH);
    b.pushAscii('INF\0');
    b.pushU32(2 + frames.length * 4);
    b.pushU16(frames.length);
    for (const f of frames) b.pushU16(f.width);
    for (const f of frames) b.pushU16(f.height);
    b.pushAscii('BIN\0');
    b.pushU32(5 + compressed.length);
    b.pushByte(1); // compressionType = 1 (RLE)
    b.pushU32(packed.length);
    b.pushBytes(compressed);
    return b.toUint8Array();
};

/** Build a valid 780B PAL resource. */
export const buildSyntheticPal = (): Uint8Array => {
    const b = new ByteBuilder();
    b.pushAscii('PAL\0');
    b.pushU32(0);
    b.pushAscii('VGA\0');
    const base16: readonly [number, number, number][] = [
        [42, 0, 42],
        [0, 0, 42],
        [0, 42, 0],
        [0, 42, 42],
        [42, 0, 0],
        [0, 0, 0],
        [42, 42, 0],
        [53, 53, 53],
        [32, 32, 32],
        [0, 0, 63],
        [0, 63, 0],
        [0, 63, 63],
        [63, 0, 0],
        [63, 0, 63],
        [63, 63, 0],
        [63, 63, 63],
    ];
    for (let c = 0; c < 256; c += 1) {
        const preset = base16[c];
        if (preset) {
            b.pushByte(preset[0]).pushByte(preset[1]).pushByte(preset[2]);
        } else {
            b.pushByte(c & 63)
                .pushByte((c * 2) & 63)
                .pushByte((c * 3) & 63);
        }
    }
    return b.toUint8Array();
};

/**
 * Build MIN.TTM with RLE compression and \0\0-terminated string args.
 * Loads BACKGRND.BMP, enters scene 1, plays sample 1, draws sprite, updates, purges.
 */
export const buildSyntheticTtm = (): Uint8Array => {
    const script = new ByteBuilder();
    script.pushU16(0x1051).pushI16(0); // SLOT_IMAGE(0)
    script.pushU16(0xf02f).pushAscii('BACKGRND.BMP\0\0'); // LOAD_IMAGE ("BACKGRND.BMP\0\0")
    script.pushU16(0x1111).pushU16(1); // SET_SCENE(1)
    script.pushU16(0xa601).pushI16(0); // DRAW_GETPUT(0)
    script.pushU16(0x1021).pushI16(1); // SET_DELAY(1)
    script.pushU16(0xc051).pushI16(1); // PLAY_SAMPLE(1)
    script.pushU16(0xa504).pushI16(10).pushI16(10).pushI16(0).pushI16(0); // DRAW_SPRITE(10, 10, 0, 0)
    script.pushU16(0x0ff0); // UPDATE
    script.pushU16(0x0110); // PURGE
    script.pushU16(0x0ff0); // UPDATE

    const rawScript = script.toUint8Array();
    const compressed = encodeRle(rawScript);

    const tagPayload = new ByteBuilder();
    tagPayload.pushU16(1); // numTags
    tagPayload.pushU16(1).pushAscii('scene\0');
    const tagBytes = tagPayload.toUint8Array();

    const b = new ByteBuilder();
    b.pushAscii('VER\0');
    b.pushU32(5);
    b.pushAscii('4.09\0');
    b.pushAscii('PAG\0');
    b.pushU32(1);
    b.pushU16(0);
    b.pushAscii('TT3\0');
    b.pushU32(5 + compressed.length);
    b.pushByte(1); // compressionType = 1 (RLE)
    b.pushU32(rawScript.length);
    b.pushBytes(compressed);
    b.pushAscii('TTI\0');
    b.pushU16(0);
    b.pushU16(0);
    b.pushAscii('TAG\0');
    b.pushU32(tagBytes.length);
    b.pushBytes(tagBytes);
    return b.toUint8Array();
};

/** Build a RLE-compressed ADS resource covering the requested tagIds. */
export const buildSyntheticAds = (tagIds: readonly number[], ttmName = 'MIN.TTM'): Uint8Array => {
    const script = new ByteBuilder();
    for (const tagId of tagIds) {
        script.pushU16(tagId);
        script.pushU16(0x2005).pushI16(1).pushI16(1).pushI16(0).pushI16(1); // ADD_SCENE(1, 1, 0, 1)
        script.pushU16(0xf010).pushI16(-1); // FADE_OUT(-1)
    }
    script.pushU16(0xffff); // END

    const rawScript = script.toUint8Array();
    const compressed = encodeRle(rawScript);

    const resPayload = new ByteBuilder();
    resPayload.pushU16(1); // numResources
    resPayload.pushU16(1).pushAscii(`${ttmName}\0`);
    const resBytes = resPayload.toUint8Array();

    const tagPayload = new ByteBuilder();
    tagPayload.pushU16(tagIds.length);
    for (const tagId of tagIds) {
        tagPayload.pushU16(tagId).pushAscii(`tag${tagId}\0`);
    }
    const tagBytes = tagPayload.toUint8Array();

    const b = new ByteBuilder();
    b.pushAscii('VER\0');
    b.pushU32(5);
    b.pushAscii('4.09\0');
    b.pushAscii('ADS\0');
    b.pushU16(0);
    b.pushU16(0);
    b.pushAscii('RES\0');
    b.pushU32(resBytes.length);
    b.pushBytes(resBytes);
    b.pushAscii('SCR\0');
    b.pushU32(5 + compressed.length);
    b.pushByte(1); // compressionType = 1 (RLE)
    b.pushU32(rawScript.length);
    b.pushBytes(compressed);
    b.pushAscii('TAG\0');
    b.pushU32(tagBytes.length);
    b.pushBytes(tagBytes);
    return b.toUint8Array();
};

const writeFaithfulSeedAt = (
    buf: Uint8Array,
    offset: number,
    { i = 55, j = 23, multiplier = 997 }: { i?: number; j?: number; multiplier?: number } = {},
): void => {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    view.setUint16(offset, j, true); // j
    view.setUint16(offset + 2, i, true); // i
    for (let k = 0; k < 56; k += 1) {
        view.setUint16(offset + 4 + k * 2, ((k + 1) * multiplier) & 0xffff, true);
    }
};

const writeSilentWavAt = (buf: Uint8Array, offset: number, pcmBytes = 16): void => {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const writeAscii = (pos: number, text: string) => {
        for (let i = 0; i < text.length; i += 1) {
            buf[pos + i] = text.charCodeAt(i);
        }
    };
    writeAscii(offset, 'RIFF');
    view.setUint32(offset + 4, 36 + pcmBytes, true);
    writeAscii(offset + 8, 'WAVE');
    writeAscii(offset + 12, 'fmt ');
    view.setUint32(offset + 16, 16, true); // PCM subchunk size
    view.setUint16(offset + 20, 1, true); // PCM format
    view.setUint16(offset + 22, 1, true); // mono
    view.setUint32(offset + 24, 11025, true); // sample rate
    view.setUint32(offset + 28, 11025, true); // byte rate
    view.setUint16(offset + 32, 1, true); // block align
    view.setUint16(offset + 34, 8, true); // bits per sample
    writeAscii(offset + 36, 'data');
    view.setUint32(offset + 40, pcmBytes, true);
    for (let i = 0; i < pcmBytes; i += 1) {
        buf[offset + 44 + i] = 0x80; // 8-bit unsigned PCM silence
    }
};

/** Build synthetic SCRANTIC.SCR containing walk table, RNG seed, and silent RIFF/WAVE samples. */
export const buildSyntheticScrantic = (options: SyntheticDgdsOptions = {}): Uint8Array => {
    if (options.truncateWalkTable) {
        return new Uint8Array(0x10000);
    }
    const buf = new Uint8Array(SCRANTIC_MIN_SIZE);
    if (options.includeWalkFrames) {
        const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        // Write 1 walk frame row at row 0 (frame 0, dx=2, dy=0), row 1 sentinel 0
        view.setUint16(WALK_TABLE_OFFSET, 1, true); // flagsAndFrame = 1 -> frame = 0
        view.setInt16(WALK_TABLE_OFFSET + 2, 2, true);
        view.setInt16(WALK_TABLE_OFFSET + 4, 0, true);
    }
    if (!options.omitScranticSeed) {
        writeFaithfulSeedAt(buf, FAITHFUL_RNG_SEED_OFFSET);
    }
    for (const offset of JOHNNY_SAMPLE_OFFSETS) {
        if (offset !== -1) {
            writeSilentWavAt(buf, offset);
        }
    }
    return buf;
};

/** Build a complete synthetic Johnny Castaway DGDS dataset (RESOURCE.MAP + RESOURCE.001 + SCRANTIC.SCR). */
export const buildSyntheticDgds = (options: SyntheticDgdsOptions = {}): SyntheticDgdsResult => {
    const padResourceForRng = options.padResourceForRng ?? true;
    const entries: SyntheticDgdsEntry[] = [];

    if (!options.omitIntro) {
        // 640x480 black (5) with a centered white (15) artwork box so titleArtworkBounds is non-null
        entries.push({
            name: 'INTRO.SCR',
            payload: buildSyntheticScr(640, 480, (x, y) => (x >= 200 && x < 440 && y >= 140 && y < 340 ? 15 : 5)),
        });
    }

    entries.push({ name: 'JOHN.PAL', payload: buildSyntheticPal() });

    const bgFrames: BmpFrameSpec[] = Array.from({ length: 42 }, (_, idx) => ({
        width: 8,
        height: 8,
        colorIndex: 1 + (idx % 14),
    }));
    entries.push({ name: 'BACKGRND.BMP', payload: buildSyntheticBmp(bgFrames) });

    const raftFrames: BmpFrameSpec[] = Array.from({ length: 5 }, (_, idx) => ({
        width: 8,
        height: 8,
        colorIndex: 2 + idx,
    }));
    entries.push({ name: 'MRAFT.BMP', payload: buildSyntheticBmp(raftFrames) });

    const walkFrames: BmpFrameSpec[] = Array.from({ length: 2 }, (_, idx) => ({
        width: 8,
        height: 8,
        colorIndex: 14 - idx,
    }));
    entries.push({ name: 'JOHNWALK.BMP', payload: buildSyntheticBmp(walkFrames) });

    const holidayFrames: BmpFrameSpec[] = Array.from({ length: 4 }, (_, idx) => ({
        width: 8,
        height: 8,
        colorIndex: 10 + idx,
    }));
    entries.push({ name: 'HOLIDAY.BMP', payload: buildSyntheticBmp(holidayFrames) });

    entries.push({
        name: 'OCEAN00.SCR',
        payload: buildSyntheticScr(640, 480, (_x, y) => (y % 40 < 4 ? 11 : 1)),
    });
    entries.push({
        name: 'OCEAN01.SCR',
        payload: buildSyntheticScr(640, 480, (_x, y) => (y % 40 < 4 ? 9 : 1)),
    });
    entries.push({
        name: 'OCEAN02.SCR',
        payload: buildSyntheticScr(640, 480, (_x, y) => (y % 40 < 4 ? 3 : 1)),
    });
    entries.push({
        name: 'NIGHT.SCR',
        payload: buildSyntheticScr(640, 480, (x, y) => (x === 100 && y === 50 ? 15 : 5)),
    });

    const screenColors: readonly [string, number][] = [
        ['ISLETEMP.SCR', 6],
        ['ISLAND2.SCR', 2],
        ['SUZBEACH.SCR', 14],
        ['JOFFICE.SCR', 7],
        ['THEEND.SCR', 4],
    ];
    for (const [screenName, color] of screenColors) {
        entries.push({
            name: screenName,
            payload: buildSyntheticScr(640, 480, (x, y) => (x >= 160 && x < 480 && y >= 120 && y < 360 ? color : 1)),
        });
    }

    entries.push({ name: 'MIN.TTM', payload: buildSyntheticTtm() });

    for (const [adsName, tagIds] of Object.entries(SYNTHETIC_ADS_TAGS)) {
        entries.push({ name: adsName, payload: buildSyntheticAds(tagIds) });
    }

    // Build RESOURCE.001 + RESOURCE.MAP index
    const resBuilder = new ByteBuilder();
    const mapEntries: { size: number; offset: number }[] = [];

    for (const entry of entries) {
        const offset = resBuilder.toUint8Array().length;
        resBuilder.pushFixedAscii(entry.name.toUpperCase(), 12);
        resBuilder.pushByte(0x00);
        resBuilder.pushU32(entry.payload.length);
        resBuilder.pushBytes(entry.payload);
        mapEntries.push({
            size: Math.min(0xffff, entry.payload.length),
            offset,
        });
    }

    let resource001 = resBuilder.toUint8Array();
    if (padResourceForRng && resource001.length < FAITHFUL_RNG_MIN_SIZE) {
        const padded = new Uint8Array(FAITHFUL_RNG_MIN_SIZE);
        padded.set(resource001);
        // Distinct seed from SCRANTIC.SCR so tests fail if RESOURCE.001 is accidentally read instead.
        writeFaithfulSeedAt(padded, FAITHFUL_RNG_SEED_OFFSET, { i: 42, j: 11, multiplier: 257 });
        resource001 = padded;
    }

    const mapBuilder = new ByteBuilder();
    mapBuilder.pushBytes([0, 0, 0, 0, 1, 0]); // header: numResources = 1
    mapBuilder.pushFixedAscii('RESOURCE.001', 12);
    mapBuilder.pushByte(0x00);
    mapBuilder.pushU16(entries.length);
    for (const m of mapEntries) {
        mapBuilder.pushU16(m.size);
        mapBuilder.pushU16(0);
        mapBuilder.pushU32(m.offset);
    }

    return {
        resourceMap: mapBuilder.toUint8Array(),
        resource001,
        scranticScr: buildSyntheticScrantic(options),
        entries,
    };
};
