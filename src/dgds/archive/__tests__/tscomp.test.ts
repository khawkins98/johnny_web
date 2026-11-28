import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { implode } from 'node-pkware/simple';
import {
    decompressTscomp,
    extractFromFat12,
    extractTscompArchive,
    sha256Hex,
    toArrayBuffer,
    ZipHashMismatchError,
} from '../tscomp.ts';
import type { TscompArchiveSpec } from '../tscomp.ts';

const buildTscompEntry = (originalName: string, payload: Uint8Array): Uint8Array => {
    const compressed = new Uint8Array(implode(toArrayBuffer(payload), 'binary', 'large'));
    const headerLen = 29 + originalName.length + 1;
    const out = new Uint8Array(headerLen + compressed.length);
    out.set([0x65, 0x5d, 0x13, 0x8c], 0);
    out[28] = originalName.length;
    for (let i = 0; i < originalName.length; i++) {
        out[29 + i] = originalName.charCodeAt(i);
    }
    out[29 + originalName.length] = 0;
    out.set(compressed, headerLen);
    return out;
};

const writeFat12Entry = (fat: Uint8Array, cluster: number, nextValue: number): void => {
    const byteOffset = Math.floor((cluster * 3) / 2);
    const existing = (fat[byteOffset] ?? 0) | ((fat[byteOffset + 1] ?? 0) << 8);
    const updated =
        (cluster & 1) === 0
            ? (existing & 0xf000) | (nextValue & 0x0fff)
            : (existing & 0x000f) | ((nextValue & 0x0fff) << 4);
    fat[byteOffset] = updated & 0xff;
    fat[byteOffset + 1] = (updated >> 8) & 0xff;
};

const writeDirEntry = (
    dir: Uint8Array,
    slot: number,
    name8: string,
    ext3: string,
    startCluster: number,
    fileSize: number,
): void => {
    const offset = slot * 32;
    const paddedName = name8.padEnd(8, ' ');
    const paddedExt = ext3.padEnd(3, ' ');
    for (let i = 0; i < 8; i++) dir[offset + i] = paddedName.charCodeAt(i);
    for (let i = 0; i < 3; i++) dir[offset + 8 + i] = paddedExt.charCodeAt(i);
    dir[offset + 11] = 0x20;
    dir[offset + 26] = startCluster & 0xff;
    dir[offset + 27] = (startCluster >> 8) & 0xff;
    dir[offset + 28] = fileSize & 0xff;
    dir[offset + 29] = (fileSize >> 8) & 0xff;
    dir[offset + 30] = (fileSize >> 16) & 0xff;
    dir[offset + 31] = (fileSize >> 24) & 0xff;
};

const buildSyntheticFat12Image = (
    files: readonly { name8: string; ext3: string; clusters: readonly number[]; data: Uint8Array }[],
): Uint8Array => {
    // 1.44MB floppy layout: 1 boot sector + 2*9 FAT sectors + 14 root dir sectors = 33 sectors before data
    const totalSectors = 2880;
    const sectorSize = 512;
    const ima = new Uint8Array(totalSectors * sectorSize);

    // Populate BPB in boot sector
    ima[11] = sectorSize & 0xff;
    ima[12] = (sectorSize >> 8) & 0xff;
    ima[13] = 1; // sectorsPerCluster
    ima[14] = 1; // reservedSectors
    ima[15] = 0;
    ima[16] = 2; // numFats
    ima[17] = 224; // rootEntries
    ima[18] = 0;
    ima[22] = 9; // sectorsPerFat
    ima[23] = 0;

    const fat1 = ima.subarray(512, 512 + 9 * 512);
    const rootDir = ima.subarray(9728, 16896);
    const dataRegionStart = 16896;

    files.forEach((file, idx) => {
        const startCluster = file.clusters[0] ?? 0;
        writeDirEntry(rootDir, idx, file.name8, file.ext3, startCluster, file.data.length);
        for (let i = 0; i < file.clusters.length; i++) {
            const cluster = file.clusters[i]!;
            const next = i + 1 < file.clusters.length ? file.clusters[i + 1]! : 0xfff;
            writeFat12Entry(fat1, cluster, next);
            const slice = file.data.subarray(i * sectorSize, (i + 1) * sectorSize);
            ima.set(slice, dataRegionStart + (cluster - 2) * sectorSize);
        }
    });

    return ima;
};

describe('tscomp archive unpacker', () => {
    it('follows non-contiguous FAT12 cluster chains across even and odd cluster indices', () => {
        const payload = new Uint8Array(1200);
        for (let i = 0; i < payload.length; i++) payload[i] = (i * 7 + 3) & 0xff;

        // Non-contiguous chain crossing even/odd FAT12 entries: 2 -> 5 -> 3 -> 0xfff
        const ima = buildSyntheticFat12Image([{ name8: 'RESOURCE', ext3: 'MAP', clusters: [2, 5, 3], data: payload }]);

        const extracted = extractFromFat12(ima, ['RESOURCE.MAP']);
        expect(extracted['RESOURCE.MAP']).toEqual(payload);
    });

    it('detects FAT12 cluster cycles and bad-cluster links', () => {
        const payload = new Uint8Array(1536);
        const ima = buildSyntheticFat12Image([{ name8: 'BROKEN', ext3: 'DAT', clusters: [2, 3, 4], data: payload }]);
        // Corrupt cluster 3 to point back to cluster 2 (cycle)
        writeFat12Entry(ima.subarray(512, 512 + 9 * 512), 3, 2);
        expect(() => extractFromFat12(ima, ['BROKEN.DAT'])).toThrow(/cycle/i);

        // Mark cluster 3 as bad cluster (0xff7)
        writeFat12Entry(ima.subarray(512, 512 + 9 * 512), 3, 0xff7);
        expect(() => extractFromFat12(ima, ['BROKEN.DAT'])).toThrow(/Invalid FAT12 cluster link/);
    });

    it('decompresses TSComp payloads from pooled Node Buffer slices safely', () => {
        const expected = new TextEncoder().encode('Johnny Castaway TSComp payload '.repeat(25));
        const tscomp = buildTscompEntry('SCRANTIC.SCR', expected);

        // Place inside a larger pooled Buffer with non-zero byteOffset
        const pool = Buffer.alloc(tscomp.length + 128, 0xaa);
        Buffer.from(tscomp).copy(pool, 37);
        const subView = pool.subarray(37, 37 + tscomp.length);

        const result = decompressTscomp(subView);
        expect(result.originalName).toBe('SCRANTIC.SCR');
        expect(new Uint8Array(result.data)).toEqual(expected);
    });

    it('rejects TSComp buffers with invalid magic bytes even when the PKWARE body is valid', () => {
        const expected = new TextEncoder().encode('Johnny Castaway TSComp payload '.repeat(10));
        const tscomp = buildTscompEntry('SCRANTIC.SCR', expected);
        expect(tscomp.length).toBeGreaterThanOrEqual(30);

        const corrupted = tscomp.slice();
        corrupted[0] = 0x00;
        corrupted[1] = 0x00;

        expect(() => decompressTscomp(corrupted)).toThrow(/invalid magic/i);
    });

    it('enforces strictHash vs warn-and-continue policies on ZIP archives', async () => {
        const mapBytes = new TextEncoder().encode('MAP-DATA');
        const scrPlain = new TextEncoder().encode('SCR-AUDIO-DATA '.repeat(40));
        const resPlain = new TextEncoder().encode('RES-ARCHIVE-DATA '.repeat(40));

        const ima = buildSyntheticFat12Image([
            { name8: 'RESOURCE', ext3: 'MAP', clusters: [2], data: mapBytes },
            { name8: 'SCRANTIC', ext3: 'SC$', clusters: [4, 7], data: buildTscompEntry('SCRANTIC.SCR', scrPlain) },
            { name8: 'RESOURCE', ext3: '00$', clusters: [6, 9], data: buildTscompEntry('RESOURCE.001', resPlain) },
        ]);

        const zipBytes = zipSync({ 'DISK1.IMA': ima });
        const actualSha = await sha256Hex(zipBytes);

        const baseSpec: Omit<TscompArchiveSpec, 'strictHash'> = {
            expectedZipSha256: '0'.repeat(64),
            rawEntries: ['RESOURCE.MAP'],
            compressedEntries: [
                { archiveName: 'SCRANTIC.SC$', outputName: 'SCRANTIC.SCR' },
                { archiveName: 'RESOURCE.00$', outputName: 'RESOURCE.001' },
            ],
        };

        await expect(
            extractTscompArchive(zipBytes, 'floppy.zip', { ...baseSpec, strictHash: true }),
        ).rejects.toBeInstanceOf(ZipHashMismatchError);

        const warnings: Array<[string, string]> = [];
        const lenientOut = await extractTscompArchive(
            zipBytes,
            'floppy.zip',
            { ...baseSpec, strictHash: false },
            { onHashWarning: (exp, act) => warnings.push([exp, act]) },
        );
        expect(warnings).toEqual([['0'.repeat(64), actualSha]]);
        expect(new Uint8Array(lenientOut['RESOURCE.MAP']!)).toEqual(mapBytes);
        expect(new Uint8Array(lenientOut['SCRANTIC.SCR']!)).toEqual(scrPlain);
        expect(new Uint8Array(lenientOut['RESOURCE.001']!)).toEqual(resPlain);

        // Exact hash passes under strictHash: true
        const strictOut = await extractTscompArchive(zipBytes, 'floppy.zip', {
            ...baseSpec,
            expectedZipSha256: actualSha,
            strictHash: true,
        });
        expect(new Uint8Array(strictOut['RESOURCE.001']!)).toEqual(resPlain);
    });

    it('rejects oversized FAT12 fileSize before allocating, trims NUL-padded 8.3 names, skips ZIP metadata, and rejects malformed TSComp trailers', async () => {
        // 1. Oversized fileSize (0xFFFFFFFF) rejected before allocation
        const forgedIma = buildSyntheticFat12Image([
            { name8: 'FORGED', ext3: 'DAT', clusters: [2], data: new Uint8Array([1, 2, 3]) },
        ]);
        const forgedDir = forgedIma.subarray(9728, 16896);
        forgedDir[28] = 0xff;
        forgedDir[29] = 0xff;
        forgedDir[30] = 0xff;
        forgedDir[31] = 0xff;
        expect(() => extractFromFat12(forgedIma, ['FORGED.DAT'])).toThrow(/exceeds image data capacity/i);

        // 2. NUL-padded 8.3 filename trims \0 as well as spaces
        const nulPayload = new TextEncoder().encode('NUL-PADDED-CONTENT');
        const nulIma = buildSyntheticFat12Image([{ name8: 'TEST', ext3: 'MAP', clusters: [2], data: nulPayload }]);
        const nulDir = nulIma.subarray(9728, 16896);
        for (let i = 4; i < 8; i++) nulDir[i] = 0x00;
        expect(extractFromFat12(nulIma, ['TEST.MAP'])['TEST.MAP']).toEqual(nulPayload);

        // 3. Skip ZIP directory entries and AppleDouble __MACOSX / ._ entries
        const mapBytes = new TextEncoder().encode('MAP-OK');
        const scrPlain = new TextEncoder().encode('SCR-AUDIO-DATA '.repeat(30));
        const resPlain = new TextEncoder().encode('RES-ARCHIVE-DATA '.repeat(30));
        const realIma = buildSyntheticFat12Image([
            { name8: 'RESOURCE', ext3: 'MAP', clusters: [2], data: mapBytes },
            { name8: 'SCRANTIC', ext3: 'SC$', clusters: [4], data: buildTscompEntry('SCRANTIC.SCR', scrPlain) },
            { name8: 'RESOURCE', ext3: '00$', clusters: [6], data: buildTscompEntry('RESOURCE.001', resPlain) },
        ]);
        const macZip = zipSync({
            'floppy.ima/': new Uint8Array(0),
            '__MACOSX/._JOHNNY.IMA': new Uint8Array(212),
            'sub/._JOHNNY.IMA': new Uint8Array(212),
            'JOHNNY.IMA': realIma,
        });
        const extractedMac = await extractTscompArchive(macZip, 'mac.zip', {
            strictHash: false,
            rawEntries: ['RESOURCE.MAP'],
            compressedEntries: [
                { archiveName: 'SCRANTIC.SC$', outputName: 'SCRANTIC.SCR' },
                { archiveName: 'RESOURCE.00$', outputName: 'RESOURCE.001' },
            ],
        });
        expect(new Uint8Array(extractedMac['RESOURCE.MAP']!)).toEqual(mapBytes);

        // 4. Reject missing TSComp filename NUL terminator & 0-byte compressed payload
        const validTscomp = buildTscompEntry('TEST.BIN', new TextEncoder().encode('payload '.repeat(10)));
        const badTerminator = validTscomp.slice();
        badTerminator[29 + 'TEST.BIN'.length] = 0x41;
        expect(() => decompressTscomp(badTerminator)).toThrow(/null terminator/i);

        const emptyBody = new Uint8Array(29 + 'TEST.BIN'.length + 1);
        emptyBody.set([0x65, 0x5d, 0x13, 0x8c], 0);
        emptyBody[28] = 'TEST.BIN'.length;
        for (let i = 0; i < 'TEST.BIN'.length; i++) emptyBody[29 + i] = 'TEST.BIN'.charCodeAt(i);
        emptyBody[29 + 'TEST.BIN'.length] = 0;
        expect(() => decompressTscomp(emptyBody)).toThrow(/missing compressed payload/i);
    });
});
