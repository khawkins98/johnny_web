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

describe('bottle archive extractor', () => {
    afterEach(() => {
        vi.clearAllMocks();
        vi.restoreAllMocks();
    });

    it('extracts and saves arbitrary non-Johnny entries driven by game.resources.archiveSpec', async () => {
        const mapPayload = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
        const pakPayload = new Uint8Array([0x55, 0x66, 0x77, 0x88, 0x99]);
        const sndPayload = new Uint8Array([0xaa, 0xbb, 0xcc]);

        const ima = buildSyntheticFat12Image([
            { name8: 'WORLD', ext3: 'MAP', clusters: [2], data: mapPayload },
            { name8: 'GAME', ext3: 'PA$', clusters: [3], data: buildTscompEntry('GAME.PAK', pakPayload) },
            { name8: 'AUDIO', ext3: 'SN$', clusters: [4], data: buildTscompEntry('AUDIO.SND', sndPayload) },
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
        const mapPayload = new Uint8Array([1, 2, 3]);
        const pakPayload = new Uint8Array([4, 5, 6]);
        const ima = buildSyntheticFat12Image([
            { name8: 'CUSTOM', ext3: 'MAP', clusters: [2], data: mapPayload },
            { name8: 'CUSTOM', ext3: '001', clusters: [3], data: pakPayload },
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
        const ima = buildSyntheticFat12Image([
            { name8: 'CUSTOM', ext3: 'MAP', clusters: [2], data: new Uint8Array([1]) },
        ]);
        const zip = zipSync({ 'FLOPPY.IMG': ima });
        const game = defineGamePackage({
            id: 'abort-test',
            title: 'Abort Test',
            version: '1.0',
            resources: {
                map: 'CUSTOM.MAP',
                archive: 'CUSTOM.MAP',
                archiveSpec: { rawEntries: ['CUSTOM.MAP'], compressedEntries: [] },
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
});
