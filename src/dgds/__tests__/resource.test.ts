import { describe, expect, it } from 'vitest';
import { loadResources } from '../resource.ts';

class ByteWriter {
    private readonly bytes: number[] = [];

    pushFixedAscii(text: string, len: number): void {
        for (let i = 0; i < len; i += 1) {
            this.bytes.push(i < text.length ? text.charCodeAt(i) & 0xff : 0);
        }
    }

    pushU8(v: number): void {
        this.bytes.push(v & 0xff);
    }

    pushU16(v: number): void {
        this.bytes.push(v & 0xff, (v >>> 8) & 0xff);
    }

    pushU32(v: number): void {
        this.bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
    }

    pushBytes(data: Uint8Array): void {
        for (const b of data) this.bytes.push(b);
    }

    toArrayBuffer(): ArrayBuffer {
        return new Uint8Array(this.bytes).buffer;
    }
}

describe('loadResources', () => {
    it('advances outer map offset across multiple resource archives (numResources > 1)', () => {
        const resBuf = new ByteWriter();
        const entry0Offset = 0;
        const payload0 = new Uint8Array([0x01, 0x02, 0x03]);
        resBuf.pushFixedAscii('FIRST.BIN', 13);
        resBuf.pushU32(payload0.length);
        resBuf.pushBytes(payload0);

        const entry1Offset = 17 + payload0.length;
        const payload1 = new Uint8Array([0x0a, 0x0b, 0x0c, 0x0d]);
        resBuf.pushFixedAscii('SECOND.BIN', 13);
        resBuf.pushU32(payload1.length);
        resBuf.pushBytes(payload1);

        const mapBuf = new ByteWriter();
        // 6-byte header: unk0..unk3, numResources = 2, unk5
        mapBuf.pushU8(0);
        mapBuf.pushU8(0);
        mapBuf.pushU8(0);
        mapBuf.pushU8(0);
        mapBuf.pushU8(2);
        mapBuf.pushU8(0);

        // Archive 0: RES0.001 (1 entry)
        mapBuf.pushFixedAscii('RES0.001', 13);
        mapBuf.pushU16(1);
        mapBuf.pushU16(payload0.length);
        mapBuf.pushU16(0);
        mapBuf.pushU32(entry0Offset);

        // Archive 1: RES1.001 (1 entry)
        mapBuf.pushFixedAscii('RES1.001', 13);
        mapBuf.pushU16(1);
        mapBuf.pushU16(payload1.length);
        mapBuf.pushU16(0);
        mapBuf.pushU32(entry1Offset);

        const index = loadResources(mapBuf.toArrayBuffer(), resBuf.toArrayBuffer());
        expect(index.resources.map((r) => r.name)).toEqual(['RES0.001', 'RES1.001']);
        expect(index.getResource('RES0.001')?.getEntry('FIRST.BIN')?.compressedSize).toBe(3);
        expect(index.getResource('RES1.001')?.getEntry('SECOND.BIN')?.compressedSize).toBe(4);
        expect(new Uint8Array(index.getResource('RES1.001')!.getEntry('SECOND.BIN')!.buffer)).toEqual(payload1);
    });

    it('rejects overlapping map entries that amplify aggregate indexed bytes beyond archive budget', () => {
        const resBuf = new ByteWriter();
        const bigPayload = new Uint8Array(300 * 1024);
        resBuf.pushFixedAscii('SHARED.BIN', 13);
        resBuf.pushU32(bigPayload.length);
        resBuf.pushBytes(bigPayload);
        // Pad archive to 512 KiB so budget = max(1 MiB, 512 KiB * 2) = 1 MiB.
        resBuf.pushBytes(new Uint8Array(512 * 1024 - 17 - bigPayload.length));

        const entryCount = 5; // 5 * 300 KiB = 1.5 MiB > 1 MiB budget
        const mapBuf = new ByteWriter();
        for (let i = 0; i < 4; i++) mapBuf.pushU8(0);
        mapBuf.pushU8(1);
        mapBuf.pushU8(0);
        mapBuf.pushFixedAscii('OVER.001', 13);
        mapBuf.pushU16(entryCount);
        for (let e = 0; e < entryCount; e++) {
            mapBuf.pushU16(0xffff);
            mapBuf.pushU16(0);
            mapBuf.pushU32(0); // All point to offset 0
        }

        expect(() => loadResources(mapBuf.toArrayBuffer(), resBuf.toArrayBuffer())).toThrow(RangeError);
        expect(() => loadResources(mapBuf.toArrayBuffer(), resBuf.toArrayBuffer())).toThrow(/exceeds budget/i);
    });

    it('rejects truncated map headers and out-of-bounds entry slices with RangeError', () => {
        expect(() => loadResources(new ArrayBuffer(3), new ArrayBuffer(0))).toThrow(RangeError);

        const resBuf = new Uint8Array(32);
        const mapBuf = new ByteWriter();
        for (let i = 0; i < 4; i++) mapBuf.pushU8(0);
        mapBuf.pushU8(1);
        mapBuf.pushU8(0);
        mapBuf.pushFixedAscii('BAD.001', 13);
        mapBuf.pushU16(1);
        mapBuf.pushU16(10);
        mapBuf.pushU16(0);
        mapBuf.pushU32(100); // outside 32-byte archive

        expect(() => loadResources(mapBuf.toArrayBuffer(), resBuf.buffer)).toThrow(RangeError);
        expect(() => loadResources(mapBuf.toArrayBuffer(), resBuf.buffer)).toThrow(/exceeds BAD\.001 size/i);
    });
});
