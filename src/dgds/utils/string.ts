/**
 * Converts byte sequence numbers into String
 */
export const getString = (buffer: DataView, offset: number, length = 100): string => {
    const remaining = buffer.byteLength - offset;
    const actualLength = Math.min(length, remaining);
    if (actualLength <= 0) return '';
    const slice = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, actualLength);
    let nullIdx = slice.indexOf(0);
    if (nullIdx === -1) nullIdx = actualLength;
    return new TextDecoder().decode(slice.subarray(0, nullIdx));
};
