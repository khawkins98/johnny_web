import { expect, it } from 'vitest';
import { decompressLZW } from '../lzw.ts';
it('decodes streams long enough to need 12-bit codes', () => {
    const source = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7) & 0xff);
    const bytes: number[] = [];
    let bit = 0,
        width = 9,
        free = 257;
    source.forEach((code, i) => {
        for (let b = 0; b < width; b++, bit++)
            bytes[bit >> 3] = (bytes[bit >> 3] ?? 0) | (((code >> b) & 1) << (bit & 7));
        if (i > 0 && free < 4096 && ++free >= 1 << width && width < 12) width++;
    });
    const packed = Uint8Array.from([...bytes, 0]);
    const out = decompressLZW(new DataView(packed.buffer), 0, packed.length);
    expect(out.subarray(0, source.length)).toEqual(source);
});
