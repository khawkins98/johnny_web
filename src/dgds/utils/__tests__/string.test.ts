import { describe, it, expect } from 'vitest';
import { getString } from '../../utils/string.ts';

const dv = (...bytes: number[]) => new DataView(new Uint8Array(bytes).buffer);

describe('getString', () => {
    it('reads a null-terminated string from the start of a buffer', () => {
        const data = dv(0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0xff, 0xff);
        expect(getString(data, 0)).toBe('Hello');
    });

    it('stops at the first null byte even when more data follows', () => {
        const data = dv(0x41, 0x42, 0x00, 0x43, 0x44);
        expect(getString(data, 0, 5)).toBe('AB');
    });

    it('returns empty string when first byte is null', () => {
        const data = dv(0x00, 0x41, 0x42);
        expect(getString(data, 0, 3)).toBe('');
    });

    it('reads from a non-zero offset', () => {
        const data = dv(0x58, 0x58, 0x41, 0x42, 0x43, 0x00);
        expect(getString(data, 2, 4)).toBe('ABC');
    });

    it('uses default length of 100 when no length argument is given', () => {
        const bytes: number[] = [];
        for (let i = 0; i < 50; i++) bytes.push(0x41);
        bytes.push(0x00);
        const data = new DataView(new Uint8Array(bytes).buffer);
        expect(getString(data, 0)).toBe('A'.repeat(50));
    });

    it('returns exactly `length` chars when there is no null byte within the limit', () => {
        const data = dv(0x41, 0x42, 0x43, 0x44, 0x45);
        expect(getString(data, 0, 3)).toBe('ABC');
    });

    it('handles a string that fills exactly `length` characters with no null', () => {
        const data = dv(0x58, 0x59, 0x5a, 0x00);
        expect(getString(data, 0, 3)).toBe('XYZ');
    });

    it('returns empty string for negative offsets without reading before DataView byteOffset', () => {
        const backing = new Uint8Array([0x41, 0x42, 0x43, 0x44, 0x00]);
        const subView = new DataView(backing.buffer, 2, 3);
        expect(getString(subView, -2)).toBe('');
        expect(getString(subView, 3)).toBe('');
        expect(getString(subView, 0)).toBe('CD');
    });

    it('decodes high-bit DOS bytes 1:1 as Latin-1 so str.length matches raw byte length', () => {
        const data = dv(0xc3, 0xa9, 0x80, 0xff, 0x00);
        const decoded = getString(data, 0);
        expect(decoded.length).toBe(4);
        expect(decoded.charCodeAt(0)).toBe(0xc3);
        expect(decoded.charCodeAt(1)).toBe(0xa9);
        expect(decoded.charCodeAt(3)).toBe(0xff);
    });
});
