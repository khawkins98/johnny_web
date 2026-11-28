/**
 * Pure deterministic Synthetic Archive Builder (TSComp + FAT12 .ima + .zip).
 *
 * Zero `public/data/` dependency. Uses `node-pkware/simple` `implode` and `fflate.zipSync`.
 */
import * as fflate from 'fflate';
import { implode } from 'node-pkware/simple';
import { buildSyntheticDgds } from './synthetic-dgds.ts';
import type { SyntheticDgdsOptions, SyntheticDgdsResult } from './synthetic-dgds.ts';

export const FAT12_IMAGE_SIZE = 1_474_560; // 2880 * 512 (1.44 MB floppy)
const BYTES_PER_SECTOR = 512;
const SECTORS_PER_FAT = 9;
const FAT1_OFFSET = BYTES_PER_SECTOR; // sector 1
const FAT2_OFFSET = BYTES_PER_SECTOR * (1 + SECTORS_PER_FAT); // sector 10
const ROOT_DIR_OFFSET = BYTES_PER_SECTOR * (1 + 2 * SECTORS_PER_FAT); // sector 19
const ROOT_ENTRIES = 224;
const DATA_OFFSET = BYTES_PER_SECTOR * 33; // sector 33
const TOTAL_DATA_CLUSTERS = Math.floor((FAT12_IMAGE_SIZE - DATA_OFFSET) / BYTES_PER_SECTOR);

export interface Fat12FileEntry {
    readonly name: string;
    readonly data: Uint8Array;
}

export interface BuildFat12Options {
    /** Allocate non-contiguous cluster chains (e.g. interleaved/strided clusters) for FAT12 fragmentation tests. */
    readonly fragmented?: boolean;
}

export interface SyntheticArchiveOptions {
    readonly dgds?: SyntheticDgdsOptions;
    readonly fragmented?: boolean;
    readonly omitEntries?: readonly string[];
    readonly corruptTscompMagic?: string;
    readonly truncateTscompPayload?: string;
    readonly zipEntryName?: string;
}

export interface SyntheticArchiveBundle {
    readonly dgds: SyntheticDgdsResult;
    readonly tscompScrantic: Uint8Array;
    readonly tscompResource001: Uint8Array;
    readonly imaBytes: Uint8Array;
    readonly zipBytes: Uint8Array;
}

const toStandaloneBuffer = (bytes: Uint8Array): ArrayBuffer =>
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/** Build a TSComp-wrapped PKWARE implode file (42B header for 12-char filenames). */
export const buildTscompFile = (originalName: string, rawBytes: Uint8Array): Uint8Array => {
    const upperName = originalName.toUpperCase();
    const compressed = new Uint8Array(implode(toStandaloneBuffer(rawBytes), 'binary', 'large'));
    const headerLen = 30 + upperName.length;
    const out = new Uint8Array(headerLen + compressed.length);
    const view = new DataView(out.buffer);

    out[0] = 0x65;
    out[1] = 0x5d;
    out[2] = 0x13;
    out[3] = 0x8c;
    view.setUint32(4, 1, true);
    view.setUint32(8, 1, true);
    // bytes 12..27 remain 0x00
    out[28] = upperName.length;
    for (let i = 0; i < upperName.length; i += 1) {
        out[29 + i] = upperName.charCodeAt(i) & 0xff;
    }
    out[29 + upperName.length] = 0x00;
    out.set(compressed, headerLen);
    return out;
};

const writeFat12Entry = (ima: Uint8Array, fatOffset: number, cluster: number, value: number): void => {
    const byteOffset = fatOffset + Math.floor((cluster * 3) / 2);
    if ((cluster & 1) === 0) {
        ima[byteOffset] = value & 0xff;
        ima[byteOffset + 1] = ((ima[byteOffset + 1] ?? 0) & 0xf0) | ((value >> 8) & 0x0f);
    } else {
        ima[byteOffset] = ((ima[byteOffset] ?? 0) & 0x0f) | ((value << 4) & 0xf0);
        ima[byteOffset + 1] = (value >> 4) & 0xff;
    }
};

const writeBothFats = (ima: Uint8Array, cluster: number, value: number): void => {
    writeFat12Entry(ima, FAT1_OFFSET, cluster, value);
    writeFat12Entry(ima, FAT2_OFFSET, cluster, value);
};

const writeAscii = (buf: Uint8Array, offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
        buf[offset + i] = text.charCodeAt(i) & 0xff;
    }
};

const splitFatName = (filename: string): [string, string] => {
    const upper = filename.toUpperCase();
    const dot = upper.indexOf('.');
    const base = (dot >= 0 ? upper.slice(0, dot) : upper).slice(0, 8).padEnd(8, ' ');
    const ext = (dot >= 0 ? upper.slice(dot + 1) : '').slice(0, 3).padEnd(3, ' ');
    return [base, ext];
};

/** Build a valid 1,474,560-byte FAT12 1.44 MB floppy image. */
export const buildFat12Image = (entries: readonly Fat12FileEntry[], options: BuildFat12Options = {}): Uint8Array => {
    if (entries.length > ROOT_ENTRIES) {
        throw new RangeError(`FAT12 root directory holds at most ${ROOT_ENTRIES} entries`);
    }

    const ima = new Uint8Array(FAT12_IMAGE_SIZE);
    const view = new DataView(ima.buffer);

    // Sector 0 BPB
    ima[0] = 0xeb;
    ima[1] = 0x3c;
    ima[2] = 0x90;
    writeAscii(ima, 3, 'MSDOS5.0');
    view.setUint16(11, BYTES_PER_SECTOR, true);
    ima[13] = 1; // sectors per cluster
    view.setUint16(14, 1, true); // reserved sectors
    ima[16] = 2; // FAT count
    view.setUint16(17, ROOT_ENTRIES, true);
    view.setUint16(19, 2880, true); // total sectors
    ima[21] = 0xf0; // media descriptor
    view.setUint16(22, SECTORS_PER_FAT, true);
    view.setUint16(24, 18, true); // sectors per track
    view.setUint16(26, 2, true); // heads
    writeAscii(ima, 54, 'FAT12   ');
    ima[510] = 0x55;
    ima[511] = 0xaa;

    // Reserved FAT12 clusters 0 and 1
    for (const fatOffset of [FAT1_OFFSET, FAT2_OFFSET]) {
        ima[fatOffset] = 0xf0;
        ima[fatOffset + 1] = 0xff;
        ima[fatOffset + 2] = 0xff;
    }

    const clusterCounts = entries.map((entry) => Math.max(1, Math.ceil(entry.data.length / BYTES_PER_SECTOR)));
    const totalClustersNeeded = clusterCounts.reduce((acc, n) => acc + n, 0);
    if (totalClustersNeeded > TOTAL_DATA_CLUSTERS) {
        throw new RangeError(`FAT12 image capacity exceeded (${totalClustersNeeded} > ${TOTAL_DATA_CLUSTERS})`);
    }

    const allocatedPerEntry: number[][] = entries.map(() => []);
    if (options.fragmented) {
        // Interleave cluster allocation across entries with gaps (e.g. 2, 5, 3, ...) so multi-cluster files are fragmented
        const remaining = [...clusterCounts];
        let nextFree = 2;
        const stridePool: number[] = [];
        const totalPoolSize = totalClustersNeeded + 16;
        // Generate strided cluster indices (mod 3 passes) so adjacent clusters in a chain are non-contiguous
        for (let phase = 0; phase < 3; phase += 1) {
            for (let offset = phase; offset < totalPoolSize; offset += 3) {
                stridePool.push(nextFree + offset);
            }
        }
        nextFree = 0;
        let active = true;
        while (active) {
            active = false;
            for (let idx = 0; idx < entries.length; idx += 1) {
                const rem = remaining[idx] ?? 0;
                if (rem > 0) {
                    const cluster = stridePool[nextFree++]!;
                    allocatedPerEntry[idx]!.push(cluster);
                    remaining[idx] = rem - 1;
                    active = true;
                }
            }
        }
    } else {
        let nextCluster = 2;
        for (let idx = 0; idx < entries.length; idx += 1) {
            const count = clusterCounts[idx]!;
            for (let c = 0; c < count; c += 1) {
                allocatedPerEntry[idx]!.push(nextCluster++);
            }
        }
    }

    for (let idx = 0; idx < entries.length; idx += 1) {
        const entry = entries[idx]!;
        const clusters = allocatedPerEntry[idx]!;
        const startCluster = entry.data.length === 0 ? 0 : (clusters[0] ?? 0);

        // Write cluster chain & file payload
        if (entry.data.length > 0) {
            for (let c = 0; c < clusters.length; c += 1) {
                const cluster = clusters[c]!;
                const nextCluster = c + 1 < clusters.length ? clusters[c + 1]! : 0xfff;
                writeBothFats(ima, cluster, nextCluster);

                const srcStart = c * BYTES_PER_SECTOR;
                const srcEnd = Math.min(entry.data.length, srcStart + BYTES_PER_SECTOR);
                const destOffset = DATA_OFFSET + (cluster - 2) * BYTES_PER_SECTOR;
                ima.set(entry.data.subarray(srcStart, srcEnd), destOffset);
            }
        }

        // Write 32B root directory entry
        const dirOffset = ROOT_DIR_OFFSET + idx * 32;
        const [base, ext] = splitFatName(entry.name);
        writeAscii(ima, dirOffset, base);
        writeAscii(ima, dirOffset + 8, ext);
        ima[dirOffset + 11] = 0x20; // archive bit
        view.setUint16(dirOffset + 26, startCluster, true);
        view.setUint32(dirOffset + 28, entry.data.length, true);
    }

    return ima;
};

/** Wrap an .ima floppy image (or custom entries) into a ZIP container via fflate. */
export const buildSyntheticZip = (imaBytes: Uint8Array, entryName = 'JOHNNY.IMA'): Uint8Array =>
    fflate.zipSync({ [entryName]: imaBytes });

/** Build a complete synthetic archive bundle (DGDS + TSComp + FAT12 .ima + .zip). */
export const buildSyntheticArchiveBundle = (options: SyntheticArchiveOptions = {}): SyntheticArchiveBundle => {
    const dgds = buildSyntheticDgds(options.dgds);
    let tscompScrantic = buildTscompFile('SCRANTIC.SCR', dgds.scranticScr);
    let tscompResource001 = buildTscompFile('RESOURCE.001', dgds.resource001);

    if (options.corruptTscompMagic === 'RESOURCE.00$') {
        tscompResource001 = new Uint8Array(tscompResource001);
        tscompResource001[0] = 0x00;
    } else if (options.corruptTscompMagic === 'SCRANTIC.SC$') {
        tscompScrantic = new Uint8Array(tscompScrantic);
        tscompScrantic[0] = 0x00;
    }

    if (options.truncateTscompPayload === 'RESOURCE.00$') {
        tscompResource001 = tscompResource001.slice(0, Math.max(43, Math.floor(tscompResource001.length / 2)));
    } else if (options.truncateTscompPayload === 'SCRANTIC.SC$') {
        tscompScrantic = tscompScrantic.slice(0, Math.max(43, Math.floor(tscompScrantic.length / 2)));
    }

    const omitSet = new Set((options.omitEntries ?? []).map((n) => n.toUpperCase()));
    const fatEntries: Fat12FileEntry[] = [
        { name: 'RESOURCE.MAP', data: dgds.resourceMap },
        { name: 'SCRANTIC.SC$', data: tscompScrantic },
        { name: 'RESOURCE.00$', data: tscompResource001 },
    ].filter((e) => !omitSet.has(e.name));

    const imaBytes = buildFat12Image(fatEntries, { fragmented: options.fragmented });
    const zipBytes = buildSyntheticZip(imaBytes, options.zipEntryName ?? 'JOHNNY.IMA');

    return {
        dgds,
        tscompScrantic,
        tscompResource001,
        imaBytes,
        zipBytes,
    };
};
