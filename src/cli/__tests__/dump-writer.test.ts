import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempSandbox, cleanupAllSandboxes } from '../../../test/e2e/support/cli-sandbox.ts';
import type { ResourceEntry, ResourceIndex } from '../../dgds/resource.ts';
import {
    dumpADSScripts,
    dumpImages,
    dumpMovieScripts,
    dumpResourceEntriesCompressed,
    dumpSamples,
} from '../dump-writer.ts';

function ws(arr: Uint8Array, off: number, str: string) {
    for (let i = 0; i < str.length; i++) arr[off + i] = str.charCodeAt(i);
}
function u16(arr: Uint8Array, off: number, val: number) {
    arr[off] = val & 0xff;
    arr[off + 1] = (val >> 8) & 0xff;
}
function u32(arr: Uint8Array, off: number, val: number) {
    arr[off] = val & 0xff;
    arr[off + 1] = (val >> 8) & 0xff;
    arr[off + 2] = (val >> 16) & 0xff;
    arr[off + 3] = (val >> 24) & 0xff;
}

const makeBmp = (name: string): ResourceEntry => {
    const arr = new Uint8Array(40);
    ws(arr, 0, 'BMP');
    ws(arr, 8, 'INF');
    u16(arr, 16, 1);
    u16(arr, 18, 2);
    u16(arr, 20, 1);
    ws(arr, 22, 'BIN');
    u32(arr, 26, 6);
    arr[30] = 0;
    u32(arr, 31, 1);
    arr[35] = 0x12;
    return {
        name,
        type: 'BMP',
        size: arr.byteLength,
        offset: 0,
        compressedSize: arr.byteLength,
        data: new DataView(arr.buffer),
        buffer: arr.buffer,
    };
};

const makeTtm = (name: string): ResourceEntry => {
    const arr = new Uint8Array(59);
    ws(arr, 0, 'VER');
    u32(arr, 4, 5);
    ws(arr, 8, '4.09');
    ws(arr, 13, 'PAG');
    u32(arr, 17, 1);
    ws(arr, 23, 'TT3');
    u32(arr, 27, 7);
    arr[31] = 0;
    u32(arr, 32, 2);
    u16(arr, 36, 0x0ff0);
    ws(arr, 38, 'TTI');
    ws(arr, 46, 'TAG');
    u16(arr, 54, 0);
    return {
        name,
        type: 'TTM',
        size: arr.byteLength,
        offset: 0,
        compressedSize: arr.byteLength,
        data: new DataView(arr.buffer),
        buffer: arr.buffer,
    };
};

const makeAds = (name: string): ResourceEntry => {
    const arr = new Uint8Array(56);
    ws(arr, 0, 'VER');
    u32(arr, 4, 5);
    ws(arr, 8, '4.09');
    ws(arr, 13, 'ADS');
    ws(arr, 21, 'RES');
    u16(arr, 29, 0);
    ws(arr, 31, 'SCR');
    u32(arr, 35, 7);
    arr[39] = 0;
    u32(arr, 40, 2);
    u16(arr, 44, 0xffff);
    ws(arr, 46, 'TAG');
    return {
        name,
        type: 'ADS',
        size: arr.byteLength,
        offset: 0,
        compressedSize: arr.byteLength,
        data: new DataView(arr.buffer),
        buffer: arr.buffer,
    };
};

describe('dump-writer path sanitization & bounds checks', () => {
    afterEach(() => {
        cleanupAllSandboxes();
    });

    it('keeps traversal entry names confined inside dump subdirectories across all dumpers', () => {
        const sandbox = createTempSandbox('dump-sanitize-');
        const entries = [makeBmp('../ESCAPED.BMP'), makeTtm('..\\ESCAPED.TTM'), makeAds('sub/../../ESCAPED.ADS')];
        const resindex: ResourceIndex = {
            header: { unk0: 0, unk1: 0, unk2: 0, unk3: 0, numResources: 1, unk5: 0 },
            resources: [
                {
                    name: 'RESOURCE.001',
                    size: 0,
                    numEntries: entries.length,
                    entries,
                    getEntry: () => undefined,
                    loadEntry: () => {
                        throw new Error('unused');
                    },
                },
            ],
            getResource: () => undefined,
        };

        dumpResourceEntriesCompressed(sandbox.dir, resindex);
        dumpImages(sandbox.dir, resindex);
        dumpMovieScripts(sandbox.dir, resindex);
        dumpADSScripts(sandbox.dir, resindex);

        expect(fs.existsSync(path.join(sandbox.dir, 'dump', 'ESCAPED.BMP_img_0.json'))).toBe(false);
        expect(fs.existsSync(path.join(sandbox.dir, 'dump', 'ESCAPED.TTM_script.txt'))).toBe(false);
        expect(fs.existsSync(path.join(sandbox.dir, 'ESCAPED.ADS_script.txt'))).toBe(false);

        expect(sandbox.exists('dump/compressed/ESCAPED.BMP')).toBe(true);
        expect(sandbox.exists('dump/images/ESCAPED.BMP_img_0.json')).toBe(true);
        expect(sandbox.exists('dump/images/ESCAPED.BMP_img_0.raw')).toBe(true);
        expect(sandbox.exists('dump/scripts/ESCAPED.TTM_script.txt')).toBe(true);
        expect(sandbox.exists('dump/scripts/ESCAPED.ADS_script.txt')).toBe(true);
    });

    it('skips out-of-bounds, negative, or truncated RIFF offsets in dumpSamples without throwing', () => {
        const sandbox = createTempSandbox('dump-samples-');
        const validRiff = new Uint8Array(12);
        ws(validRiff, 0, 'RIFF');
        u32(validRiff, 4, 4); // chunkSize = 4 -> total 12 bytes
        ws(validRiff, 8, 'WAVE');

        dumpSamples(sandbox.dir, validRiff.buffer, [-1, 0, 100, 8]);

        expect(sandbox.exists('dump/riffs/sample1.wav')).toBe(true);
        expect(sandbox.exists('dump/riffs/sample0.wav')).toBe(false);
        expect(sandbox.exists('dump/riffs/sample2.wav')).toBe(false);
        expect(sandbox.exists('dump/riffs/sample3.wav')).toBe(false);
    });

    it('propagates filesystem write errors when dumpSamples cannot write a valid sample file', () => {
        const sandbox = createTempSandbox('dump-samples-write-err-');
        const validRiff = new Uint8Array(12);
        ws(validRiff, 0, 'RIFF');
        u32(validRiff, 4, 4);
        ws(validRiff, 8, 'WAVE');

        fs.mkdirSync(sandbox.path('dump/riffs/sample1.wav'), { recursive: true });

        expect(() => dumpSamples(sandbox.dir, validRiff.buffer, [-1, 0])).toThrow(/EISDIR|illegal operation/i);
    });
});
