import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOHNNY_SCENES, SceneFlags, type JohnnySceneRecord } from '../story-controller.ts';
import { decodeJohnnyCatalogue, type DecodedJohnnyRecord } from './catalogue-decoder.ts';

// The shipped catalogue is a hand-maintained port of the binary's 79-record scene
// table. This oracle decodes the binary and asserts the hand array matches it on the
// unambiguous fields (script/tag, spots, headings, day, tide window, pose). The
// selection FLAGS (FINAL/FIRST/ISLAND/...) are a derived abstraction, not a bit-copy
// of the binary flagsB, so they are validated by behavior tests, not here.
//
// SCRANTIC.SCR is the proprietary, gitignored game archive — present locally, absent
// in CI. This oracle therefore validates during local development and SKIPS in CI,
// exactly like the golden render harness. Keep JOHNNY_SCENES correct by running the
// full suite locally (with the data extracted) before pushing catalogue changes.
const archivePath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../public/data',
    'SCRANTIC.SCR',
);
const hasData = existsSync(archivePath);
const decoded: DecodedJohnnyRecord[] = hasData
    ? decodeJohnnyCatalogue(
          ((b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)(
              readFileSync(archivePath),
          ),
      )
    : [];

const isPose = (s: JohnnySceneRecord): boolean => (s.flags & SceneFlags.POSE) !== 0;
// Match key: non-pose scenes by script+tag; poses (all binary adsTag 1) by position.
const key = (s: JohnnySceneRecord | DecodedJohnnyRecord): string =>
    s.script === 'POSE' || ('pose' in s ? s.pose : isPose(s))
        ? `POSE@${s.startSpot},${s.startHeading}`
        : `${s.script}#${'tagId' in s ? s.tagId : s.adsTag}`;

describe.skipIf(!hasData)('catalogue matches the binary 79-record table', () => {
    it('decodes exactly 79 real records from SCRANTIC.SCR', () => {
        expect(decoded).toHaveLength(79);
    });

    it('JOHNNY_SCENES has 79 records', () => {
        expect(JOHNNY_SCENES).toHaveLength(79);
    });

    const jsByKey = new Map(JOHNNY_SCENES.map((s) => [key(s), s]));

    for (const rec of decoded) {
        const label = rec.pose ? `POSE@${rec.startSpot},${rec.startHeading}` : `${rec.script}#${rec.adsTag}`;
        it(`matches ${label}`, () => {
            const js = jsByKey.get(key(rec));
            expect(js, `no JOHNNY_SCENES record for ${label}`).toBeDefined();
            if (!js) return;
            expect(isPose(js)).toBe(rec.pose);
            if (!rec.pose) {
                expect(js.script).toBe(rec.script);
                expect(js.tagId).toBe(rec.adsTag);
            }
            expect(js.startSpot ?? null).toBe(rec.startSpot);
            expect(js.endSpot ?? null).toBe(rec.endSpot);
            // Headings are only meaningful when a spot exists.
            if (rec.startSpot !== null) expect(js.startHeading).toBe(rec.startHeading);
            if (rec.endSpot !== null) expect(js.endHeading).toBe(rec.endHeading);
            expect(js.day).toBe(rec.day);
            expect(js.tideMin).toBe(rec.tideMin);
            expect(js.tideMax).toBe(rec.tideMax);
            // Budget metrics (byte@0x07 width, byte@0x02 weight) must match the binary too.
            expect(js.width).toBe(rec.width);
            expect(js.weight).toBe(rec.weight);
            expect(js.forceLayout0).toBe((rec.flagsB & 0x0200) !== 0);
            // 0x800 bakes NIGHT.SCR (30b4 = 1); 0x1000 stills the waves (30b2 = 1).
            expect(js.forceNight).toBe((rec.flagsB & 0x0800) !== 0);
            expect(js.wavesOff).toBe((rec.flagsB & 0x1000) !== 0);
            // Island layout word (+0xd): fixed layouts 0x10/0x20 and quadrant bits 1/2/4/8.
            expect(js.flagsD).toBe(rec.flagsD);
            // Ending status: the derived F.FINAL flag must track the binary's ending
            // bit (flagsB & 0x4). This closes the flags blind spot that let JOHNNY#2 be
            // mis-flagged FINAL. (Poses are never endings.)
            if (!rec.pose) {
                expect((js.flags & SceneFlags.FINAL) !== 0).toBe((rec.flagsB & 0x4) !== 0);
            }
            // The picker classes (FUN_1018_0d76 masks 1/2/4 and the 0x8 repeat bit) are
            // the binary's flagsB low nibble, carried verbatim.
            expect(js.classBits).toBe(rec.flagsB & 0x0f);
        });
    }
});
