/** Default upper bound (16 MiB) for decompressed DGDS resource streams. */
export const DEFAULT_MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

export const assertValidDecompressionLimit = (maxOutputBytes: number, codec: string): void => {
    if (!Number.isFinite(maxOutputBytes) || maxOutputBytes < 0) {
        throw new RangeError(`Invalid ${codec} output limit: ${maxOutputBytes}`);
    }
};

export const assertDecompressedLimit = (nextLength: number, maxOutputBytes: number, codec: string): void => {
    assertValidDecompressionLimit(maxOutputBytes, codec);
    if (nextLength > maxOutputBytes) {
        throw new RangeError(`${codec} decompressed size ${nextLength} exceeds limit of ${maxOutputBytes} bytes`);
    }
};
