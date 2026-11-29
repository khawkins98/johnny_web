// Decode as single-byte latin1 (windows-1252) so string length equals raw byte count for `offset += name.length + 1` in ADS/TTM parsers.
const LATIN1_DECODER = new TextDecoder('latin1');

/**
 * Converts byte sequence numbers into String
 */
export const getString = (buffer: DataView, offset: number, length = 100): string => {
    if (offset < 0 || offset >= buffer.byteLength || length <= 0) return '';
    const remaining = buffer.byteLength - offset;
    const actualLength = Math.min(length, remaining);
    if (actualLength <= 0) return '';
    const slice = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, actualLength);
    let nullIdx = slice.indexOf(0);
    if (nullIdx === -1) nullIdx = actualLength;
    return LATIN1_DECODER.decode(slice.subarray(0, nullIdx));
};
