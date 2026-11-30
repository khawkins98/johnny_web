import { describe, expect, it } from 'vitest';
import { johnnyCastaway } from '../../../games/johnny/manifest.ts';
import { buildSyntheticAds, buildSyntheticDgds } from '../../../../test/e2e/fixtures/synthetic-dgds.ts';
import { loadResources } from '../../resource.ts';
import { getRequiredPackageFiles, validateExtractedPackageData } from '../validate-package.ts';

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const validOutputs = (options?: Parameters<typeof buildSyntheticDgds>[0]): Record<string, ArrayBuffer> => {
    const dgds = buildSyntheticDgds(options);
    return {
        'RESOURCE.MAP': toArrayBuffer(dgds.resourceMap),
        'RESOURCE.001': toArrayBuffer(dgds.resource001),
        'SCRANTIC.SCR': toArrayBuffer(dgds.scranticScr),
    };
};

describe('validateExtractedPackageData', () => {
    it('accepts a valid synthetic package and emits validation progress', () => {
        const stages: string[] = [];
        expect(() =>
            validateExtractedPackageData(validOutputs(), johnnyCastaway, {
                onProgress: (stage) => stages.push(stage),
            }),
        ).not.toThrow();
        expect(stages).toEqual(['Validating game data...']);
    });

    it('rejects missing required files before parsing', () => {
        const outputs = validOutputs();
        delete outputs['SCRANTIC.SCR'];
        expect(() => validateExtractedPackageData(outputs, johnnyCastaway)).toThrow(
            /Invalid game data: missing required file\(s\): SCRANTIC\.SCR/,
        );
    });

    it('rejects a configured ADS activity with no scenes', () => {
        const outputs = validOutputs();
        const map = outputs['RESOURCE.MAP']!;
        const archive = outputs['RESOURCE.001']!;
        const entries = loadResources(map, archive).getResource('RESOURCE.001')!.entries;
        const index = entries.findIndex((entry) => entry.name === 'ACTIVITY.ADS');
        const { offset, data } = entries[index]!;
        const emptyActivity = buildSyntheticAds([]);
        new Uint8Array(archive).set(emptyActivity, data.byteOffset);
        new DataView(archive).setUint32(offset + 13, emptyActivity.length, true);
        new DataView(map).setUint16(21 + index * 8, emptyActivity.length, true);

        expect(() => validateExtractedPackageData(outputs, johnnyCastaway)).toThrow(
            /Invalid game data: ACTIVITY\.ADS is not a valid ADS activity script/,
        );
    });

    it('rejects packages missing configured intro resource or corrupting resource payloads', () => {
        expect(() => validateExtractedPackageData(validOutputs({ omitIntro: true }), johnnyCastaway)).toThrow(
            /Invalid game data: missing or empty INTRO\.SCR/,
        );

        const corrupted = validOutputs();
        const mapBytes = new Uint8Array(corrupted['RESOURCE.MAP']!);
        mapBytes.fill(0xff, 0, Math.min(32, mapBytes.byteLength));
        expect(() => validateExtractedPackageData(corrupted, johnnyCastaway)).toThrow(/Could not validate game data/);
    });

    it('rejects corrupted RIFF audio banks, deduplicates required files, and validates when map equals archive', () => {
        const badAudio = validOutputs();
        const sndBytes = new Uint8Array(badAudio['SCRANTIC.SCR']!);
        sndBytes.fill(0, 0x1dc00, 0x1dc10);
        expect(() => validateExtractedPackageData(badAudio, johnnyCastaway)).toThrow(
            /Corrupted audio archive SCRANTIC\.SCR/,
        );

        expect(getRequiredPackageFiles(johnnyCastaway)).toEqual(['RESOURCE.MAP', 'RESOURCE.001', 'SCRANTIC.SCR']);
        expect(
            getRequiredPackageFiles({
                resources: { map: 'BUNDLE.DAT', archive: 'BUNDLE.DAT' },
                audio: { archive: 'BUNDLE.DAT', sampleOffsets: [] },
            }),
        ).toEqual(['BUNDLE.DAT']);

        expect(() =>
            validateExtractedPackageData(
                { 'BUNDLE.DAT': new Uint8Array(32).fill(0xff).buffer },
                { resources: { map: 'BUNDLE.DAT', archive: 'BUNDLE.DAT' } },
            ),
        ).toThrow(/Could not validate game data/);
    });

    it('rejects configured intro or activity resources whose entry type is unsupported', () => {
        const patchEntryName = (outputs: Record<string, ArrayBuffer>, from: string, to: string): void => {
            const arcBytes = new Uint8Array(outputs['RESOURCE.001']!);
            const oldName = new TextEncoder().encode(from);
            const newName = new TextEncoder().encode(to);
            const start = arcBytes.findIndex((_, idx) => oldName.every((b, offset) => arcBytes[idx + offset] === b));
            expect(start).toBeGreaterThanOrEqual(0);
            arcBytes.set(newName, start);
        };

        const introOutputs = validOutputs();
        patchEntryName(introOutputs, 'INTRO.SCR', 'INTRO.VIN');
        expect(() =>
            validateExtractedPackageData(introOutputs, {
                ...johnnyCastaway,
                resources: { ...johnnyCastaway.resources, intro: 'INTRO.VIN' },
            }),
        ).toThrow(/Invalid game data: INTRO\.VIN has unsupported resource type VIN/);

        const activityOutputs = validOutputs();
        patchEntryName(activityOutputs, 'ACTIVITY.ADS', 'ACTIVITY.VIN');
        expect(() =>
            validateExtractedPackageData(activityOutputs, {
                ...johnnyCastaway,
                resources: { ...johnnyCastaway.resources, activity: 'ACTIVITY.VIN' },
            }),
        ).toThrow(/Invalid game data: ACTIVITY\.VIN has unsupported resource type VIN/);

        const nonAdsOutputs = validOutputs();
        expect(() =>
            validateExtractedPackageData(nonAdsOutputs, {
                ...johnnyCastaway,
                resources: { ...johnnyCastaway.resources, activity: 'INTRO.SCR' },
            }),
        ).toThrow(/Invalid game data: INTRO\.SCR is not a valid ADS activity script/);
    });
});
