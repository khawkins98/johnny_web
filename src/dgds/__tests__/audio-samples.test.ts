import { describe, expect, it, vi } from 'vitest';
import { extractRiffSampleSlice, validateRiffSampleArchive } from '../audio-samples.ts';

const buildRiffSampleArchive = (
    samples: ReadonlyArray<{ readonly offset: number; readonly pcmLen?: number }>,
): ArrayBuffer => {
    const totalLen = samples.reduce((max, s) => Math.max(max, s.offset + 44 + (s.pcmLen ?? 8)), 0);
    const bytes = new Uint8Array(Math.max(16, totalLen));
    const view = new DataView(bytes.buffer);
    const writeTag = (pos: number, text: string) => {
        for (let i = 0; i < text.length; i += 1) bytes[pos + i] = text.charCodeAt(i);
    };
    for (const { offset, pcmLen = 8 } of samples) {
        writeTag(offset, 'RIFF');
        view.setUint32(offset + 4, 36 + pcmLen, true);
        writeTag(offset + 8, 'WAVE');
        writeTag(offset + 12, 'fmt ');
        view.setUint32(offset + 16, 16, true);
        writeTag(offset + 36, 'data');
        view.setUint32(offset + 40, pcmLen, true);
    }
    return bytes.buffer;
};

describe('RIFF audio sample slicing and validation', () => {
    it('extracts valid RIFF/WAVE sample slices and skips -1 sentinels during archive validation', () => {
        const archive = buildRiffSampleArchive([
            { offset: 8, pcmLen: 4 },
            { offset: 64, pcmLen: 8 },
        ]);

        expect(() => validateRiffSampleArchive(archive, [-1, 8, -1, 64], 'SCRANTIC.SCR')).not.toThrow();
        const slice = extractRiffSampleSlice(archive, 8, {
            requireWaveHeader: true,
            sampleIndex: 1,
            archiveName: 'SCRANTIC.SCR',
        });
        expect(slice.byteLength).toBe(48);
    });

    it('rejects out-of-bounds offsets, negative or oversized chunks, and invalid RIFF/WAVE headers', () => {
        const archive = buildRiffSampleArchive([{ offset: 0, pcmLen: 8 }]);
        const badTag = new Uint8Array(archive.slice(0));
        badTag[8] = 'X'.charCodeAt(0);

        expect(() => validateRiffSampleArchive(archive, [4096], 'SCRANTIC.SCR')).toThrow(RangeError);
        expect(() => validateRiffSampleArchive(badTag.buffer, [0], 'SCRANTIC.SCR')).toThrow(/RIFF\/WAVE/);

        const negativeChunk = new Uint8Array(archive.slice(0));
        new DataView(negativeChunk.buffer).setInt32(4, -4, true);
        expect(() => extractRiffSampleSlice(negativeChunk.buffer, 0)).toThrow(RangeError);

        const oversizedChunk = new Uint8Array(archive.slice(0));
        new DataView(oversizedChunk.buffer).setInt32(4, 9999, true);
        expect(() => extractRiffSampleSlice(oversizedChunk.buffer, 0)).toThrow(RangeError);
    });

    it('validates sound archive offsets without copying sample slices', () => {
        const archive = buildRiffSampleArchive([
            { offset: 8, pcmLen: 4 },
            { offset: 64, pcmLen: 8 },
        ]);
        const sliceSpy = vi.spyOn(archive, 'slice');

        validateRiffSampleArchive(archive, [-1, 8, 64], 'SCRANTIC.SCR');
        expect(sliceSpy).not.toHaveBeenCalled();

        const extracted = extractRiffSampleSlice(archive, 8, { requireWaveHeader: true });
        expect(sliceSpy).toHaveBeenCalledOnce();
        expect(extracted.byteLength).toBe(48);
    });
});
