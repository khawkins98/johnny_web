import { describe, expect, it, vi } from 'vitest';
import { johnnyCastaway } from '../../../games/johnny/manifest.ts';
import { buildSyntheticDgds } from '../../../../test/e2e/fixtures/synthetic-dgds.ts';
import { validateExtractedPackageData } from '../validate-package.ts';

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

    it('rejects packages missing configured intro resource or corrupting resource payloads', () => {
        expect(() => validateExtractedPackageData(validOutputs({ omitIntro: true }), johnnyCastaway)).toThrow(
            /Invalid game data: missing or empty INTRO\.SCR/,
        );

        const corrupted = validOutputs();
        const mapBytes = new Uint8Array(corrupted['RESOURCE.MAP']!);
        mapBytes.fill(0xff, 0, Math.min(32, mapBytes.byteLength));
        expect(() => validateExtractedPackageData(corrupted, johnnyCastaway)).toThrow(/Could not validate game data/);
    });

    it('rejects corrupted RIFF audio banks and honors AbortSignal', () => {
        const badAudio = validOutputs();
        const sndBytes = new Uint8Array(badAudio['SCRANTIC.SCR']!);
        sndBytes.fill(0, 0x1dc00, 0x1dc10);
        expect(() => validateExtractedPackageData(badAudio, johnnyCastaway)).toThrow(
            /Corrupted audio archive SCRANTIC\.SCR/,
        );

        const controller = new AbortController();
        const customReason = new Error('cancelled validation');
        controller.abort(customReason);
        const onProgress = vi.fn();
        expect(() =>
            validateExtractedPackageData(validOutputs(), johnnyCastaway, {
                signal: controller.signal,
                getAbortError: (sig) => sig.reason,
                onProgress,
            }),
        ).toThrow('cancelled validation');
        expect(onProgress).not.toHaveBeenCalled();
    });
});
