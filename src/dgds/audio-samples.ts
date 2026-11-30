/**
 * Helpers for validating and slicing RIFF audio chunks out of DGDS sound archives.
 */
import { getString } from './utils/string.ts';

export interface ExtractRiffSampleOptions {
    /** Verify `'RIFF'` / `'WAVE'` container tags in addition to chunk bounds. */
    readonly requireWaveHeader?: boolean;
    /** Optional zero-based sample index for contextual error messages. */
    readonly sampleIndex?: number;
    /** Optional archive filename for contextual error messages. */
    readonly archiveName?: string;
}

const formatSampleLabel = ({ sampleIndex, archiveName }: ExtractRiffSampleOptions): string => {
    const samplePart = sampleIndex !== undefined ? `Audio sample ${sampleIndex}` : 'Audio sample';
    return archiveName ? `${samplePart} in ${archiveName}` : samplePart;
};

/** Validate a single length-prefixed RIFF chunk at `offset` and return its exclusive end offset. */
const validateRiffSampleBounds = (
    archiveBuffer: ArrayBuffer,
    offset: number,
    options: ExtractRiffSampleOptions = {},
    view = new DataView(archiveBuffer),
): number => {
    const label = formatSampleLabel(options);
    if (!Number.isInteger(offset) || offset < 0 || offset + 8 > archiveBuffer.byteLength) {
        throw new RangeError(`${label} offset ${offset} is outside buffer bounds (${archiveBuffer.byteLength})`);
    }
    const chunkSize = view.getInt32(offset + 4, true);
    const totalSize = chunkSize + 8;
    if (chunkSize < 0 || offset + totalSize > archiveBuffer.byteLength) {
        throw new RangeError(
            `${label} size ${totalSize} at offset ${offset} is outside buffer bounds (${archiveBuffer.byteLength})`,
        );
    }
    if (options.requireWaveHeader) {
        if (chunkSize < 4 || offset + 12 > archiveBuffer.byteLength) {
            throw new RangeError(`${label} at offset ${offset} is truncated before WAVE header`);
        }
        const chunkTag = getString(view, offset, 4);
        const waveTag = getString(view, offset + 8, 4);
        if (chunkTag !== 'RIFF' || waveTag !== 'WAVE') {
            throw new RangeError(`${label} at offset ${offset} does not start with a RIFF/WAVE header`);
        }
    }
    return offset + totalSize;
};

/** Extract a single length-prefixed RIFF chunk slice after validating archive bounds. */
export const extractRiffSampleSlice = (
    archiveBuffer: ArrayBuffer,
    offset: number,
    options: ExtractRiffSampleOptions = {},
): ArrayBuffer => {
    const endOffset = validateRiffSampleBounds(archiveBuffer, offset, options);
    return archiveBuffer.slice(offset, endOffset);
};

/** Validate all non-sentinel sample offsets in a sound archive against buffer bounds and RIFF/WAVE headers. */
export const validateRiffSampleArchive = (
    archiveBuffer: ArrayBuffer,
    sampleOffsets: readonly number[],
    archiveName = 'audio archive',
): void => {
    const view = new DataView(archiveBuffer);
    for (let index = 0; index < sampleOffsets.length; index += 1) {
        const offset = sampleOffsets[index];
        if (offset === -1) continue;
        if (offset === undefined || !Number.isInteger(offset) || offset < 0) {
            throw new RangeError(`Audio sample ${index} in ${archiveName} has invalid offset ${String(offset)}`);
        }
        validateRiffSampleBounds(
            archiveBuffer,
            offset,
            {
                requireWaveHeader: true,
                sampleIndex: index,
                archiveName,
            },
            view,
        );
    }
};
