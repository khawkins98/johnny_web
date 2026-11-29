import { afterEach, describe, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
import { implode } from 'node-pkware/simple';
import { sha256Hex, toArrayBuffer } from '../../dgds/archive/tscomp.ts';
import { defineGamePackage } from '../game-package.ts';
import type * as IdbModule from '../idb.ts';

const idbMocks = vi.hoisted(() => ({
    saveFile: vi.fn(async () => {}),
    saveFiles: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
}));

vi.mock('../idb.ts', async (importOriginal) => {
    const actual = await importOriginal<typeof IdbModule>();
    return {
        ...actual,
        saveFile: idbMocks.saveFile,
        saveFiles: idbMocks.saveFiles,
    };
});

import { buildArchiveSpec, extractArchiveToIndexedDB } from '../extractor.ts';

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
    const totalSectors = 2880;
    const sectorSize = 512;
    const ima = new Uint8Array(totalSectors * sectorSize);

    ima[11] = sectorSize & 0xff;
    ima[12] = (sectorSize >> 8) & 0xff;
    ima[13] = 1;
    ima[14] = 1;
    ima[15] = 0;
    ima[16] = 2;
    ima[17] = 224;
    ima[18] = 0;
    ima[22] = 9;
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

const writeAscii = (target: Uint8Array, offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) target[offset + i] = text.charCodeAt(i);
};

const buildValidPal = (): Uint8Array => {
    const out = new Uint8Array(780);
    writeAscii(out, 0, 'PAL\0');
    writeAscii(out, 8, 'VGA\0');
    return out;
};

const buildBmp = ({ truncated }: { truncated: boolean }): Uint8Array => {
    // Minimal 4x2 BMP with 4x2 = 8 pixels -> needs 4 unpacked bytes (nibble-packed)
    const out = new Uint8Array(truncated ? 38 : 41);
    const view = new DataView(out.buffer);
    writeAscii(out, 0, 'BMP\0');
    view.setUint16(4, 4, true);
    view.setUint16(6, 2, true);
    writeAscii(out, 8, 'INF\0');
    view.setUint32(12, 6, true);
    view.setUint16(16, 1, true);
    view.setUint16(18, 4, true);
    view.setUint16(20, 2, true);
    writeAscii(out, 22, 'BIN\0');
    view.setUint32(26, 9, true);
    out[30] = 0; // uncompressed
    view.setUint32(31, 4, true); // expects 4 decoded bytes, truncated leaves only 3 bytes
    return out;
};

const buildScr = ({ width, height }: { width: number; height: number }): Uint8Array => {
    const out = new Uint8Array(34);
    const view = new DataView(out.buffer);
    writeAscii(out, 0, 'SCR\0');
    view.setUint16(4, width * height, true);
    writeAscii(out, 8, 'DIM\0');
    view.setUint32(12, 4, true);
    view.setUint16(16, width, true);
    view.setUint16(18, height, true);
    writeAscii(out, 20, 'BIN\0');
    view.setUint32(24, 6, true);
    out[28] = 0; // uncompressed
    view.setUint32(29, 1, true);
    return out;
};

const buildTruncatedLzwTtm = (): Uint8Array => {
    const out = new Uint8Array(53);
    const view = new DataView(out.buffer);
    writeAscii(out, 0, 'VER\0');
    view.setUint32(4, 5, true);
    writeAscii(out, 8, '4.09\0');
    writeAscii(out, 13, 'PAG\0');
    view.setUint32(17, 1, true);
    writeAscii(out, 23, 'TT3\0');
    view.setUint32(27, 6, true); // 5 + 1 truncated LZW byte
    out[31] = 2;
    view.setUint32(32, 500, true);
    out[36] = 0xff;
    writeAscii(out, 37, 'TTI\0');
    writeAscii(out, 45, 'TAG\0');
    return out;
};

const buildDgdsPairFromEntries = (
    archiveName: string,
    entries: ReadonlyArray<{ readonly name: string; readonly payload: Uint8Array }>,
): { mapBytes: Uint8Array; archiveBytes: Uint8Array } => {
    let totalArcSize = 0;
    for (const e of entries) totalArcSize += 17 + e.payload.length;

    const archiveBytes = new Uint8Array(totalArcSize);
    const arcView = new DataView(archiveBytes.buffer);
    const mapBytes = new Uint8Array(21 + entries.length * 8);
    const mapView = new DataView(mapBytes.buffer);

    mapBytes[4] = 1; // numResources = 1
    writeAscii(mapBytes, 6, archiveName);
    mapView.setUint16(19, entries.length, true);

    let arcOffset = 0;
    entries.forEach((entry, idx) => {
        writeAscii(archiveBytes, arcOffset, entry.name);
        arcView.setUint32(arcOffset + 13, entry.payload.length, true);
        archiveBytes.set(entry.payload, arcOffset + 17);

        const mapEntryOffset = 21 + idx * 8;
        mapView.setUint16(mapEntryOffset, entry.payload.length, true);
        mapView.setUint32(mapEntryOffset + 4, arcOffset, true);
        arcOffset += 17 + entry.payload.length;
    });

    return { mapBytes, archiveBytes };
};

const buildDgdsPair = (
    archiveName: string,
    { corruptBmp = false }: { corruptBmp?: boolean } = {},
): { mapBytes: Uint8Array; archiveBytes: Uint8Array } =>
    buildDgdsPairFromEntries(archiveName, [
        { name: 'JOHN.PAL', payload: buildValidPal() },
        { name: corruptBmp ? 'BAD.BMP' : 'GOOD.BMP', payload: buildBmp({ truncated: corruptBmp }) },
    ]);

describe('bottle archive extractor', () => {
    afterEach(() => {
        vi.clearAllMocks();
        vi.restoreAllMocks();
    });

    it('extracts and saves arbitrary non-Johnny entries driven by game.resources.archiveSpec', async () => {
        const { mapBytes: mapPayload, archiveBytes: pakPayload } = buildDgdsPair('GAME.PAK');
        const sndPayload = new Uint8Array([0xaa, 0xbb, 0xcc]);

        const ima = buildSyntheticFat12Image([
            { name8: 'WORLD', ext3: 'MAP', clusters: [2, 3], data: mapPayload },
            { name8: 'GAME', ext3: 'PA$', clusters: [4, 5, 6], data: buildTscompEntry('GAME.PAK', pakPayload) },
            { name8: 'AUDIO', ext3: 'SN$', clusters: [7], data: buildTscompEntry('AUDIO.SND', sndPayload) },
        ]);
        const zip = zipSync({ 'DISK1.IMA': ima });
        const expectedSha = await sha256Hex(zip);

        const game = defineGamePackage({
            id: 'space-quest-mini',
            title: 'Space Quest Mini',
            version: '1.0',
            resources: {
                map: 'WORLD.MAP',
                archive: 'GAME.PAK',
                archiveSpec: {
                    expectedZipSha256: expectedSha,
                    rawEntries: ['WORLD.MAP'],
                    compressedEntries: [
                        { archiveName: 'GAME.PA$', outputName: 'GAME.PAK' },
                        { archiveName: 'AUDIO.SN$', outputName: 'AUDIO.SND' },
                    ],
                },
            },
            audio: {
                archive: 'AUDIO.SND',
                sampleOffsets: [-1],
            },
        });

        const stages: string[] = [];
        const outputs = await extractArchiveToIndexedDB({
            buffer: zip,
            filename: 'space-quest.zip',
            game,
            onProgress: (stage) => stages.push(stage),
            dbName: 'CustomGameDB',
        });

        expect(new Uint8Array(outputs['WORLD.MAP']!)).toEqual(mapPayload);
        expect(new Uint8Array(outputs['GAME.PAK']!)).toEqual(pakPayload);
        expect(new Uint8Array(outputs['AUDIO.SND']!)).toEqual(sndPayload);
        expect(idbMocks.saveFiles).toHaveBeenCalledTimes(1);
        expect(idbMocks.saveFiles).toHaveBeenCalledWith(
            expect.arrayContaining([
                ['WORLD.MAP', expect.any(ArrayBuffer)],
                ['GAME.PAK', expect.any(ArrayBuffer)],
                ['AUDIO.SND', expect.any(ArrayBuffer)],
            ]),
            { dbName: 'CustomGameDB' },
        );
        expect(idbMocks.saveFiles.mock.calls[0]![0]).toHaveLength(3);
        expect(stages.at(-1)).toBe('Done!');
    });

    it('derives raw archive entries from game.resources and game.audio when archiveSpec is omitted and warns on hash mismatch', async () => {
        const { mapBytes: mapPayload, archiveBytes: pakPayload } = buildDgdsPair('CUSTOM.001');
        const ima = buildSyntheticFat12Image([
            { name8: 'CUSTOM', ext3: 'MAP', clusters: [2], data: mapPayload },
            { name8: 'CUSTOM', ext3: '001', clusters: [3, 4], data: pakPayload },
        ]);
        const zip = zipSync({ 'FLOPPY.IMG': ima });

        const game = defineGamePackage({
            id: 'uncompressed-title',
            title: 'Uncompressed Title',
            version: '1.0',
            resources: {
                map: 'CUSTOM.MAP',
                archive: 'CUSTOM.001',
                archiveSpec: {
                    expectedZipSha256: '0'.repeat(64),
                    rawEntries: ['CUSTOM.MAP', 'CUSTOM.001'],
                    compressedEntries: [],
                },
            },
        });
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        await extractArchiveToIndexedDB({
            buffer: zip,
            filename: 'uncompressed.zip',
            game,
        });

        expect(warnSpy).toHaveBeenCalledOnce();
        expect(idbMocks.saveFiles).toHaveBeenCalledTimes(1);
        expect(idbMocks.saveFiles).toHaveBeenCalledWith(
            expect.arrayContaining([
                ['CUSTOM.MAP', expect.any(ArrayBuffer)],
                ['CUSTOM.001', expect.any(ArrayBuffer)],
            ]),
            { dbName: 'BottleDGDS:uncompressed-title' },
        );

        const defaultSpec = buildArchiveSpec(
            defineGamePackage({
                id: 'raw-fallback',
                title: 'Raw Fallback',
                version: '1.0',
                resources: { map: 'A.MAP', archive: 'A.PAK' },
                audio: { archive: 'A.SND', sampleOffsets: [] },
            }),
        );
        expect(defaultSpec).toEqual({
            strictHash: false,
            rawEntries: ['A.MAP', 'A.PAK', 'A.SND'],
            compressedEntries: [],
        });
    });

    it('aborts cleanly before persistence and propagates signal to saveFiles when aborted', async () => {
        const { mapBytes, archiveBytes } = buildDgdsPair('CUSTOM.001');
        const ima = buildSyntheticFat12Image([
            { name8: 'CUSTOM', ext3: 'MAP', clusters: [2], data: mapBytes },
            { name8: 'CUSTOM', ext3: '001', clusters: [3, 4], data: archiveBytes },
        ]);
        const zip = zipSync({ 'FLOPPY.IMG': ima });
        const game = defineGamePackage({
            id: 'abort-test',
            title: 'Abort Test',
            version: '1.0',
            resources: {
                map: 'CUSTOM.MAP',
                archive: 'CUSTOM.001',
                archiveSpec: { rawEntries: ['CUSTOM.MAP', 'CUSTOM.001'], compressedEntries: [] },
            },
        });

        const preAborted = new AbortController();
        preAborted.abort(new DOMException('Cancelled early', 'AbortError'));
        await expect(
            extractArchiveToIndexedDB({
                buffer: zip,
                filename: 'abort.zip',
                game,
                signal: preAborted.signal,
            }),
        ).rejects.toThrow('Cancelled early');
        expect(idbMocks.saveFiles).not.toHaveBeenCalled();

        const midController = new AbortController();
        const stages: string[] = [];
        await expect(
            extractArchiveToIndexedDB({
                buffer: zip,
                filename: 'abort.zip',
                game,
                signal: midController.signal,
                onProgress: (stage) => {
                    stages.push(stage);
                    midController.abort(new DOMException('Cancelled during extract', 'AbortError'));
                },
            }),
        ).rejects.toThrow('Cancelled during extract');
        expect(idbMocks.saveFiles).not.toHaveBeenCalled();
        expect(stages).toHaveLength(1);
    });

    it('rejects corrupted resource entries during import before writing anything to IndexedDB', async () => {
        const { mapBytes, archiveBytes } = buildDgdsPair('GAME.PAK', { corruptBmp: true });
        const ima = buildSyntheticFat12Image([
            { name8: 'WORLD', ext3: 'MAP', clusters: [2], data: mapBytes },
            { name8: 'GAME', ext3: 'PAK', clusters: [3, 4], data: archiveBytes },
        ]);
        const zip = zipSync({ 'CORRUPT.IMA': ima });
        const game = defineGamePackage({
            id: 'corrupt-resource-test',
            title: 'Corrupt Resource Test',
            version: '1.0',
            resources: {
                map: 'WORLD.MAP',
                archive: 'GAME.PAK',
                archiveSpec: { rawEntries: ['WORLD.MAP', 'GAME.PAK'], compressedEntries: [] },
            },
        });

        await expect(
            extractArchiveToIndexedDB({
                buffer: zip,
                filename: 'corrupt.zip',
                game,
            }),
        ).rejects.toThrow(/Corrupted game resource BAD\.BMP/i);
        expect(idbMocks.saveFiles).not.toHaveBeenCalled();
    });

    it('rejects 0x0 INTRO.SCR, truncated LZW scripts, and corrupt audio archives before writing to IndexedDB', async () => {
        // 1. 0x0 INTRO.SCR
        {
            const { mapBytes, archiveBytes } = buildDgdsPairFromEntries('GAME.PAK', [
                { name: 'INTRO.SCR', payload: buildScr({ width: 0, height: 0 }) },
            ]);
            const ima = buildSyntheticFat12Image([
                { name8: 'WORLD', ext3: 'MAP', clusters: [2], data: mapBytes },
                { name8: 'GAME', ext3: 'PAK', clusters: [3], data: archiveBytes },
            ]);
            const zip = zipSync({ 'BADINTRO.IMA': ima });
            const game = defineGamePackage({
                id: 'bad-intro',
                title: 'Bad Intro',
                version: '1.0',
                resources: {
                    map: 'WORLD.MAP',
                    archive: 'GAME.PAK',
                    intro: 'INTRO.SCR',
                    archiveSpec: { rawEntries: ['WORLD.MAP', 'GAME.PAK'], compressedEntries: [] },
                },
            });
            await expect(extractArchiveToIndexedDB({ buffer: zip, filename: 'badintro.zip', game })).rejects.toThrow(
                /Invalid SCR dimensions 0x0/i,
            );
            expect(idbMocks.saveFiles).not.toHaveBeenCalled();
        }

        // 2. Truncated LZW TTM
        {
            const { mapBytes, archiveBytes } = buildDgdsPairFromEntries('GAME.PAK', [
                { name: 'TRUNC.TTM', payload: buildTruncatedLzwTtm() },
            ]);
            const ima = buildSyntheticFat12Image([
                { name8: 'WORLD', ext3: 'MAP', clusters: [2], data: mapBytes },
                { name8: 'GAME', ext3: 'PAK', clusters: [3], data: archiveBytes },
            ]);
            const zip = zipSync({ 'BADTTM.IMA': ima });
            const game = defineGamePackage({
                id: 'bad-ttm',
                title: 'Bad TTM',
                version: '1.0',
                resources: {
                    map: 'WORLD.MAP',
                    archive: 'GAME.PAK',
                    archiveSpec: { rawEntries: ['WORLD.MAP', 'GAME.PAK'], compressedEntries: [] },
                },
            });
            await expect(extractArchiveToIndexedDB({ buffer: zip, filename: 'badttm.zip', game })).rejects.toThrow(
                /Truncated TT3 script data/i,
            );
            expect(idbMocks.saveFiles).not.toHaveBeenCalled();
        }

        // 3. Corrupt audio archive when active sampleOffsets are configured
        {
            const { mapBytes, archiveBytes } = buildDgdsPair('GAME.PAK');
            const badSnd = new Uint8Array(64); // Missing RIFF/WAVE header at offset 16
            const ima = buildSyntheticFat12Image([
                { name8: 'WORLD', ext3: 'MAP', clusters: [2], data: mapBytes },
                { name8: 'GAME', ext3: 'PAK', clusters: [3, 4], data: archiveBytes },
                { name8: 'AUDIO', ext3: 'SND', clusters: [5], data: badSnd },
            ]);
            const zip = zipSync({ 'BADSND.IMA': ima });
            const game = defineGamePackage({
                id: 'bad-snd',
                title: 'Bad Sound',
                version: '1.0',
                resources: {
                    map: 'WORLD.MAP',
                    archive: 'GAME.PAK',
                    archiveSpec: { rawEntries: ['WORLD.MAP', 'GAME.PAK', 'AUDIO.SND'], compressedEntries: [] },
                },
                audio: { archive: 'AUDIO.SND', sampleOffsets: [-1, 16] },
            });
            await expect(extractArchiveToIndexedDB({ buffer: zip, filename: 'badsnd.zip', game })).rejects.toThrow(
                /Corrupted audio archive AUDIO\.SND/i,
            );
            expect(idbMocks.saveFiles).not.toHaveBeenCalled();
        }
    });

    it('rejects incomplete packages missing audio or declared activity before writing to IndexedDB, and accepts complete ones', async () => {
        const buildValidScr = (): Uint8Array => {
            const out = new Uint8Array(34);
            const view = new DataView(out.buffer);
            writeAscii(out, 0, 'SCR\0');
            view.setUint16(4, 1, true);
            writeAscii(out, 8, 'DIM\0');
            view.setUint32(12, 4, true);
            view.setUint16(16, 1, true);
            view.setUint16(18, 1, true);
            writeAscii(out, 20, 'BIN\0');
            view.setUint32(24, 6, true);
            out[28] = 0;
            view.setUint32(29, 1, true);
            return out;
        };
        const buildMinimalAds = (): Uint8Array => {
            const out = new Uint8Array(56);
            const view = new DataView(out.buffer);
            writeAscii(out, 0, 'VER\0');
            view.setUint32(4, 5, true);
            writeAscii(out, 8, '4.09\0');
            writeAscii(out, 13, 'ADS\0');
            writeAscii(out, 21, 'RES\0');
            writeAscii(out, 31, 'SCR\0');
            view.setUint32(35, 7, true);
            view.setUint32(40, 2, true);
            view.setUint16(44, 0xffff, true);
            writeAscii(out, 46, 'TAG\0');
            return out;
        };

        // 1. Missing declared audio.archive due to partial custom archiveSpec
        {
            const { mapBytes, archiveBytes } = buildDgdsPairFromEntries('GAME.PAK', [
                { name: 'INTRO.SCR', payload: buildValidScr() },
            ]);
            const ima = buildSyntheticFat12Image([
                { name8: 'WORLD', ext3: 'MAP', clusters: [2], data: mapBytes },
                { name8: 'GAME', ext3: 'PAK', clusters: [3], data: archiveBytes },
            ]);
            const zip = zipSync({ 'NOAUDIO.IMA': ima });
            const game = defineGamePackage({
                id: 'missing-audio-pkg',
                title: 'Missing Audio',
                version: '1.0',
                resources: {
                    map: 'WORLD.MAP',
                    archive: 'GAME.PAK',
                    intro: 'INTRO.SCR',
                    archiveSpec: { rawEntries: ['WORLD.MAP', 'GAME.PAK'], compressedEntries: [] },
                },
                audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
            });
            await expect(extractArchiveToIndexedDB({ buffer: zip, filename: 'noaudio.zip', game })).rejects.toThrow(
                /missing required file\(s\): AUDIO\.SND/i,
            );
            expect(idbMocks.saveFiles).not.toHaveBeenCalled();
        }

        // 2. Missing declared resources.activity entry inside the archive
        {
            const { mapBytes, archiveBytes } = buildDgdsPairFromEntries('GAME.PAK', [
                { name: 'INTRO.SCR', payload: buildValidScr() },
            ]);
            const ima = buildSyntheticFat12Image([
                { name8: 'WORLD', ext3: 'MAP', clusters: [2], data: mapBytes },
                { name8: 'GAME', ext3: 'PAK', clusters: [3], data: archiveBytes },
                { name8: 'AUDIO', ext3: 'SND', clusters: [4], data: new Uint8Array([1, 2, 3]) },
            ]);
            const zip = zipSync({ 'NOACT.IMA': ima });
            const game = defineGamePackage({
                id: 'missing-activity-pkg',
                title: 'Missing Activity',
                version: '1.0',
                resources: {
                    map: 'WORLD.MAP',
                    archive: 'GAME.PAK',
                    intro: 'INTRO.SCR',
                    activity: 'ACTIVITY.ADS',
                    archiveSpec: { rawEntries: ['WORLD.MAP', 'GAME.PAK', 'AUDIO.SND'], compressedEntries: [] },
                },
                audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
            });
            await expect(extractArchiveToIndexedDB({ buffer: zip, filename: 'noact.zip', game })).rejects.toThrow(
                /missing ACTIVITY\.ADS/i,
            );
            expect(idbMocks.saveFiles).not.toHaveBeenCalled();
        }

        // 3. Complete package with valid intro, activity, and audio succeeds and persists
        {
            const { mapBytes, archiveBytes } = buildDgdsPairFromEntries('GAME.PAK', [
                { name: 'INTRO.SCR', payload: buildValidScr() },
                { name: 'ACTIVITY.ADS', payload: buildMinimalAds() },
            ]);
            const ima = buildSyntheticFat12Image([
                { name8: 'WORLD', ext3: 'MAP', clusters: [2], data: mapBytes },
                { name8: 'GAME', ext3: 'PAK', clusters: [3, 4], data: archiveBytes },
                { name8: 'AUDIO', ext3: 'SND', clusters: [5], data: new Uint8Array([1, 2, 3]) },
            ]);
            const zip = zipSync({ 'COMPLETE.IMA': ima });
            const game = defineGamePackage({
                id: 'complete-pkg',
                title: 'Complete Package',
                version: '1.0',
                resources: {
                    map: 'WORLD.MAP',
                    archive: 'GAME.PAK',
                    intro: 'INTRO.SCR',
                    activity: 'ACTIVITY.ADS',
                    archiveSpec: { rawEntries: ['WORLD.MAP', 'GAME.PAK', 'AUDIO.SND'], compressedEntries: [] },
                },
                audio: { archive: 'AUDIO.SND', sampleOffsets: [-1] },
            });
            const outputs = await extractArchiveToIndexedDB({ buffer: zip, filename: 'complete.zip', game });
            expect(Object.keys(outputs)).toEqual(['WORLD.MAP', 'GAME.PAK', 'AUDIO.SND']);
            expect(idbMocks.saveFiles).toHaveBeenCalledOnce();
        }
    });
});
