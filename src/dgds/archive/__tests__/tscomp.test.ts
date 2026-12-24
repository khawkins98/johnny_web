import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { implode } from 'node-pkware/simple';
import vm from 'node:vm';
import {
    ArchiveOutputHashMismatchError,
    decompressTscomp,
    extractFromFat12,
    extractTscompArchive,
    sha256Hex,
    toArrayBuffer,
    ZipHashMismatchError,
} from '../tscomp.ts';
import type { TscompArchiveSpec } from '../tscomp.ts';

const wrapTscompPayload = (originalName: string, compressed: Uint8Array): Uint8Array => {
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

const buildTscompEntry = (originalName: string, payload: Uint8Array): Uint8Array =>
    wrapTscompPayload(originalName, new Uint8Array(implode(toArrayBuffer(payload), 'binary', 'large')));

const encodeHighRatioZeroPkware = (repeatCount: number): Uint8Array => {
    const out: number[] = [0, 6];
    let bitAcc = 0;
    let bitCount = 0;
    const pushBits = (value: number, count: number): void => {
        bitAcc |= (value & ((1 << count) - 1)) << bitCount;
        bitCount += count;
        while (bitCount >= 8) {
            out.push(bitAcc & 0xff);
            bitAcc >>>= 8;
            bitCount -= 8;
        }
    };

    pushBits(0, 1);
    pushBits(0x00, 8);
    for (let i = 0; i < repeatCount; i++) {
        pushBits(1, 1);
        pushBits(0x00, 7);
        pushBits(0xfe, 8);
        pushBits(0x03, 2);
        pushBits(0x00, 6);
    }
    pushBits(1, 1);
    pushBits(0x00, 7);
    pushBits(0xff, 8);
    if (bitCount > 0) {
        out.push(bitAcc & 0xff);
    }
    out.push(0x00);
    return new Uint8Array(out);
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

        // A listed alternate hash is accepted under both policies, without a warning
        for (const strictHash of [true, false]) {
            const alternateWarnings: string[] = [];
            const alternateOut = await extractTscompArchive(
                zipBytes,
                'floppy.zip',
                { ...baseSpec, alternateZipSha256: ['1'.repeat(64), actualSha], strictHash },
                { onHashWarning: (_expected, actual) => alternateWarnings.push(actual) },
            );
            expect(alternateWarnings).toEqual([]);
            expect(new Uint8Array(alternateOut['RESOURCE.001']!)).toEqual(resPlain);
        }

        // An unlisted repack is still rejected when alternates exist
        await expect(
            extractTscompArchive(zipBytes, 'floppy.zip', {
                ...baseSpec,
                alternateZipSha256: ['1'.repeat(64)],
                strictHash: true,
            }),
        ).rejects.toBeInstanceOf(ZipHashMismatchError);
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

    it('preserves cross-realm ArrayBuffers and offset views in toArrayBuffer, sha256Hex, and extractFromFat12', async () => {
        const rawCopy = toArrayBuffer(vm.runInNewContext('new Uint8Array([10, 20, 30]).buffer') as ArrayBuffer);
        expect(new Uint8Array(rawCopy)).toEqual(new Uint8Array([10, 20, 30]));
        expect(await sha256Hex(rawCopy)).toBe(await sha256Hex(new Uint8Array([10, 20, 30]).buffer));

        const foreignView = vm.runInNewContext(
            'new Uint8Array([99, 10, 20, 30, 88]).subarray(1, 4)',
        ) as ArrayBufferView;
        expect(new Uint8Array(toArrayBuffer(foreignView))).toEqual(new Uint8Array([10, 20, 30]));

        const payload = new TextEncoder().encode('CROSS-REALM-FAT12');
        const ima = buildSyntheticFat12Image([{ name8: 'REALM', ext3: 'DAT', clusters: [2], data: payload }]);
        const context = vm.createContext({ src: ima });
        const foreignImaBuffer = vm.runInNewContext(
            '(() => { const out = new Uint8Array(src.length); out.set(src); return out.buffer; })()',
            context,
        ) as ArrayBuffer;
        expect(extractFromFat12(foreignImaBuffer, ['REALM.DAT'])['REALM.DAT']).toEqual(payload);
    });

    it('rejects FAT12 cluster links pointing past BPB fatEnd and truncated FAT/data images', () => {
        // 1. BPB has sectorsPerFat=1 (fatOffset=512, fatEnd=1024 -> maxFatCluster=340), even though the image is 1.44MB.
        //    Cluster chain tries to follow link to cluster 400 (past fatEnd 1024), even with bytes present past fatEnd.
        const ima = buildSyntheticFat12Image([
            { name8: 'SMALLFAT', ext3: 'DAT', clusters: [2, 3], data: new Uint8Array(700) },
        ]);
        ima[22] = 1; // sectorsPerFat = 1 -> fatEnd = 1024, rootDirOffset = 512 + 2*512 = 1536
        ima[23] = 0;
        const smallRootDir = ima.subarray(1536, 1536 + 14 * 512);
        writeDirEntry(smallRootDir, 0, 'SMALLFAT', 'DAT', 2, 700);
        writeFat12Entry(ima.subarray(512, 1024), 2, 400); // > maxFatCluster (340), entry byte 1112 >= fatEnd (1024)
        ima[1112] = 0xff;
        ima[1113] = 0x0f;
        expect(() => extractFromFat12(ima, ['SMALLFAT.DAT'])).toThrow(/out of bounds/i);

        // 2. Start cluster outside valid BPB cluster range rejected immediately.
        const badStartIma = buildSyntheticFat12Image([
            { name8: 'BADSTART', ext3: 'DAT', clusters: [2], data: new Uint8Array([1, 2, 3]) },
        ]);
        badStartIma[22] = 1;
        badStartIma[23] = 0;
        const badStartDir = badStartIma.subarray(512 + 2 * 512, 512 + 2 * 512 + 14 * 512);
        writeDirEntry(badStartDir, 0, 'BADSTART', 'DAT', 400, 3);
        expect(() => extractFromFat12(badStartIma, ['BADSTART.DAT'])).toThrow(/start cluster 400/i);

        // 3. Truncated image where declared FAT/data layout exceeds ima.length rejects cleanly.
        const truncated = buildSyntheticFat12Image([
            { name8: 'SHORT', ext3: 'DAT', clusters: [2], data: new Uint8Array([1, 2, 3]) },
        ]).slice(0, 4096);
        expect(() => extractFromFat12(truncated, ['SHORT.DAT'])).toThrow(/Invalid FAT12 layout bounds|exceeds/i);
    });

    it('distinguishes URLs from local filenames containing literal # or ? characters', async () => {
        const payload = new TextEncoder().encode('QUERY-ZIP-TEST');
        const ima = buildSyntheticFat12Image([{ name8: 'FILE', ext3: 'DAT', clusters: [2], data: payload }]);
        const zip = zipSync({ 'DISK.IMA': ima });

        for (const zipName of [
            'Johnny (Disk #1).zip',
            'Johnny?v1.zip',
            'https://example.com/SCRANTIC.ZIP?download=1#frag',
        ]) {
            const extracted = await extractTscompArchive(zip, zipName, {
                strictHash: false,
                rawEntries: ['FILE.DAT'],
                compressedEntries: [],
            });
            expect(new Uint8Array(extracted['FILE.DAT']!)).toEqual(payload);
        }

        const extractedIma = await extractTscompArchive(ima, 'Johnny (Disk #1).ima', {
            strictHash: false,
            rawEntries: ['FILE.DAT'],
            compressedEntries: [],
        });
        expect(new Uint8Array(extractedIma['FILE.DAT']!)).toEqual(payload);
    });

    it('detects ZIP archives by PK magic even without a .zip extension, wraps explode failures, checks output hashes, and rejects oversized ZIP entries', async () => {
        const payload = new TextEncoder().encode('OUTPUT-HASH-PAYLOAD');
        const compressedPayload = new TextEncoder().encode('COMPRESSED-STREAM '.repeat(20));
        const tscompBytes = buildTscompEntry('COMP.BIN', compressedPayload);
        const ima = buildSyntheticFat12Image([
            { name8: 'FILE', ext3: 'DAT', clusters: [2], data: payload },
            { name8: 'COMP', ext3: 'BI$', clusters: [4, 5], data: tscompBytes },
        ]);
        const zip = zipSync({ 'DISK.IMA': ima });

        // N1: extensionless ZIP is detected by PK magic
        const noExt = await extractTscompArchive(zip, 'archive-noext', {
            strictHash: false,
            rawEntries: ['FILE.DAT'],
            compressedEntries: [{ archiveName: 'COMP.BI$', outputName: 'COMP.BIN' }],
        });
        expect(new Uint8Array(noExt['FILE.DAT']!)).toEqual(payload);
        expect(new Uint8Array(noExt['COMP.BIN']!)).toEqual(compressedPayload);

        // S2: expectedOutputSha256 throws in strict mode and warns otherwise (including raw .ima inputs)
        const expectedDatSha = await sha256Hex(payload);
        await expect(
            extractTscompArchive(ima, 'direct.ima', {
                strictHash: true,
                expectedOutputSha256: { 'FILE.DAT': '0'.repeat(64) },
                rawEntries: ['FILE.DAT'],
                compressedEntries: [],
            }),
        ).rejects.toBeInstanceOf(ArchiveOutputHashMismatchError);

        await expect(
            extractTscompArchive(ima, 'direct.ima', {
                strictHash: false,
                expectedOutputSha256: { 'MISSING.DAT': '0'.repeat(64) },
                rawEntries: ['FILE.DAT'],
                compressedEntries: [],
            }),
        ).rejects.toThrow(/Expected output file MISSING\.DAT was not produced/i);

        const outWarnings: Array<[string, string, string]> = [];
        const lenientOut = await extractTscompArchive(
            ima,
            'direct.ima',
            {
                strictHash: false,
                expectedOutputSha256: { 'FILE.DAT': '0'.repeat(64) },
                rawEntries: ['FILE.DAT'],
                compressedEntries: [],
            },
            { onOutputHashWarning: (name, exp, act) => outWarnings.push([name, exp, act]) },
        );
        expect(outWarnings).toEqual([['FILE.DAT', '0'.repeat(64), expectedDatSha]]);
        expect(new Uint8Array(lenientOut['FILE.DAT']!)).toEqual(payload);

        // N2: corrupted PKWARE stream surfaces friendly Decompression failed error
        const corruptTscomp = tscompBytes.slice();
        corruptTscomp.fill(0xff, 29 + 'COMP.BIN'.length + 1);
        expect(() => decompressTscomp(corruptTscomp)).toThrow(/Decompression failed for COMP\.BIN/i);

        // N3: oversized floppy image (>4 MiB) inside ZIP is rejected
        const oversizedIma = new Uint8Array(4 * 1024 * 1024 + 512);
        const oversizedZip = zipSync({ 'HUGE.IMA': oversizedIma });
        await expect(
            extractTscompArchive(oversizedZip, 'huge.zip', {
                strictHash: false,
                rawEntries: ['FILE.DAT'],
                compressedEntries: [],
            }),
        ).rejects.toThrow(/exceeds maximum allowed size/i);

        // Forged STORED ZIP header (small originalSize=10, large compressed size>4 MiB) is rejected in filter
        const storedOversizedZip = zipSync({ 'FORGED.IMA': oversizedIma }, { level: 0 });
        const forgedZipView = new DataView(
            storedOversizedZip.buffer,
            storedOversizedZip.byteOffset,
            storedOversizedZip.byteLength,
        );
        forgedZipView.setUint32(22, 10, true); // Local header uncompressedSize
        for (let i = 0; i <= storedOversizedZip.length - 46; i++) {
            if (
                storedOversizedZip[i] === 0x50 &&
                storedOversizedZip[i + 1] === 0x4b &&
                storedOversizedZip[i + 2] === 0x01 &&
                storedOversizedZip[i + 3] === 0x02
            ) {
                forgedZipView.setUint32(i + 24, 10, true); // Central directory uncompressedSize
            }
        }
        await expect(
            extractTscompArchive(storedOversizedZip, 'forged.zip', {
                strictHash: false,
                rawEntries: ['FILE.DAT'],
                compressedEntries: [],
            }),
        ).rejects.toThrow(/exceeds maximum allowed size/i);

        // Multi-floppy ZIP only decompresses the first valid .ima entry (ignores trailing oversized .ima)
        const multiZip = zipSync({
            'A_FIRST.IMA': ima,
            'B_SECOND.IMA': oversizedIma,
        });
        const multiOut = await extractTscompArchive(multiZip, 'multi.zip', {
            strictHash: false,
            rawEntries: ['FILE.DAT'],
            compressedEntries: [],
        });
        expect(new Uint8Array(multiOut['FILE.DAT']!)).toEqual(payload);
    });

    it('returns a null-prototype map and skips path-separator or dot-traversal FAT12 directory entries', () => {
        const traversalIma = buildSyntheticFat12Image([
            { name8: 'VALID', ext3: 'DAT', clusters: [2], data: new Uint8Array([7, 8]) },
        ]);
        const rootDir = traversalIma.subarray(9728, 16896);
        writeDirEntry(rootDir, 1, '../BAD', 'DAT', 2, 2);
        writeDirEntry(rootDir, 2, '..\\BAD2', 'DAT', 2, 2);
        writeDirEntry(rootDir, 3, '..', '', 2, 2);

        const files = extractFromFat12(traversalIma);
        expect(Object.getPrototypeOf(files)).toBeNull();
        expect(Object.keys(files)).toEqual(['VALID.DAT']);
        expect(files['VALID.DAT']).toEqual(new Uint8Array([7, 8]));
    });

    it('enforces output byte budget during TSComp and archive decompression', async () => {
        const bombCompressed = encodeHighRatioZeroPkware(33_000);
        expect(bombCompressed.byteLength).toBeLessThan(100 * 1024);
        const bombEntry = wrapTscompPayload('BOMB.BIN', bombCompressed);
        expect(() => decompressTscomp(bombEntry, 64 * 1024)).toThrow(RangeError);
        expect(() => decompressTscomp(bombEntry, 64 * 1024)).toThrow(/Decompression failed for BOMB\.BIN/i);

        // A single >16 MiB decompressed stream exceeds MAX_TSCOMP_ENTRY_BYTES during archive extraction.
        const singleClusterCount = Math.ceil(bombEntry.byteLength / 512);
        const singleIma = buildSyntheticFat12Image([
            {
                name8: 'HUGE',
                ext3: 'BI$',
                clusters: Array.from({ length: singleClusterCount }, (_, i) => i + 2),
                data: bombEntry,
            },
        ]);
        await expect(
            extractTscompArchive(singleIma, 'single-bomb.ima', {
                strictHash: false,
                rawEntries: [],
                compressedEntries: [{ archiveName: 'HUGE.BI$', outputName: 'HUGE.BIN' }],
            }),
        ).rejects.toThrow(RangeError);

        // Multiple <16 MiB entries whose sum exceeds MAX_ARCHIVE_OUTPUT_BYTES (32 MiB) are rejected.
        const elevenMiBCompressed = encodeHighRatioZeroPkware(22_000);
        const partEntries = ['PART1.BIN', 'PART2.BIN', 'PART3.BIN'].map((name) =>
            wrapTscompPayload(name, elevenMiBCompressed),
        );
        let nextCluster = 2;
        const partSpecs = partEntries.map((entry, idx) => {
            const count = Math.ceil(entry.byteLength / 512);
            const clusters = Array.from({ length: count }, (_, i) => nextCluster + i);
            nextCluster += count;
            return {
                name8: `PART${idx + 1}`,
                ext3: 'BI$',
                clusters,
                data: entry,
            };
        });
        const totalIma = buildSyntheticFat12Image(partSpecs);
        await expect(
            extractTscompArchive(totalIma, 'aggregate-bomb.ima', {
                strictHash: false,
                rawEntries: [],
                compressedEntries: [
                    { archiveName: 'PART1.BI$', outputName: 'PART1.BIN' },
                    { archiveName: 'PART2.BI$', outputName: 'PART2.BIN' },
                    { archiveName: 'PART3.BI$', outputName: 'PART3.BIN' },
                ],
            }),
        ).rejects.toThrow(RangeError);
    });

    it('enforces total output budget across FAT12 entries without wantedNames and streaming-aborts spoofed ZIP bombs', async () => {
        const sharedPayloadSize = 1_400_000;
        const clusterCount = Math.ceil(sharedPayloadSize / 512);
        const ima = buildSyntheticFat12Image([
            {
                name8: 'DUP00',
                ext3: 'DAT',
                clusters: Array.from({ length: clusterCount }, (_, i) => i + 2),
                data: new Uint8Array(sharedPayloadSize),
            },
        ]);
        const rootDir = ima.subarray(9728, 16896);
        for (let slot = 1; slot < 24; slot++) {
            writeDirEntry(rootDir, slot, `DUP${String(slot).padStart(2, '0')}`, 'DAT', 2, sharedPayloadSize);
        }
        expect(() => extractFromFat12(ima)).toThrow(RangeError);
        expect(() => extractFromFat12(ima)).toThrow(/exceeds maximum allowed size/i);

        const bombZip = zipSync({ 'BOMB.IMA': [new Uint8Array(8 * 1024 * 1024), { level: 9 }] });
        const bombView = new DataView(bombZip.buffer, bombZip.byteOffset, bombZip.byteLength);
        bombView.setUint32(22, 1024, true); // Local header uncompressedSize
        for (let i = 0; i <= bombZip.length - 46; i++) {
            if (bombZip[i] === 0x50 && bombZip[i + 1] === 0x4b && bombZip[i + 2] === 0x01 && bombZip[i + 3] === 0x02) {
                bombView.setUint32(i + 24, 1024, true); // Central directory uncompressedSize
            }
        }
        await expect(
            extractTscompArchive(bombZip, 'spoofed-deflate-bomb.zip', {
                strictHash: false,
                rawEntries: ['FILE.DAT'],
                compressedEntries: [],
            }),
        ).rejects.toThrow(RangeError);
        await expect(
            extractTscompArchive(bombZip, 'spoofed-deflate-bomb.zip', {
                strictHash: false,
                rawEntries: ['FILE.DAT'],
                compressedEntries: [],
            }),
        ).rejects.toThrow(/exceeds maximum allowed size/i);
    });
});
