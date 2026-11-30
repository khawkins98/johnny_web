import { describe, expect, it } from 'vitest';
import { JOHNNY_SCENES, PickClass, SceneFlags, describeScene, findScene, hasAll } from '../scene-catalogue.ts';

describe('scene-catalogue', () => {
    it('exports frozen SceneFlags with distinct power-of-two bits and frozen PickClass', () => {
        expect(Object.isFrozen(SceneFlags)).toBe(true);
        expect(SceneFlags).toEqual({
            FINAL: 0x01,
            FIRST: 0x02,
            ISLAND: 0x04,
            LEFT_ISLAND: 0x08,
            VARPOS_OK: 0x10,
            NORAFT: 0x40,
            HOLIDAY_NOK: 0x80,
            POSE: 0x100,
        });
        const flagBits = Object.values(SceneFlags);
        expect(new Set(flagBits).size).toBe(flagBits.length);
        for (const bit of flagBits) {
            expect(bit).toBeGreaterThan(0);
            expect(bit & (bit - 1)).toBe(0);
        }

        expect(Object.isFrozen(PickClass)).toBe(true);
        expect(PickClass).toEqual({
            FIRST: 0x01,
            INTERMEDIATE: 0x02,
            ENDING: 0x04,
            REPEAT: 0x08,
            KEYFRAME: 0x80,
        });
    });

    it('exports a frozen 79-record catalogue (14 POSE + 65 ADS) with unique keys', () => {
        expect(Object.isFrozen(JOHNNY_SCENES)).toBe(true);
        expect(JOHNNY_SCENES).toHaveLength(79);
        for (const record of JOHNNY_SCENES) {
            expect(Object.isFrozen(record)).toBe(true);
        }

        const poses = JOHNNY_SCENES.filter((record) => record.script === 'POSE');
        const ads = JOHNNY_SCENES.filter((record) => record.script !== 'POSE');
        expect(poses).toHaveLength(14);
        expect(ads).toHaveLength(65);

        expect(new Set(JOHNNY_SCENES.map((record) => record.script))).toEqual(
            new Set([
                'ACTIVITY.ADS',
                'BUILDING.ADS',
                'FISHING.ADS',
                'JOHNNY.ADS',
                'MARY.ADS',
                'MISCGAG.ADS',
                'STAND.ADS',
                'SUZY.ADS',
                'VISITOR.ADS',
                'WALKSTUF.ADS',
                'POSE',
            ]),
        );

        const keys = JOHNNY_SCENES.map((record) =>
            record.script === 'POSE'
                ? `POSE@${record.startSpot},${record.startHeading}`
                : `${record.script}#${record.tagId}`,
        );
        expect(new Set(keys).size).toBe(79);
    });

    it('preserves derived metrics, flag sets, and day-locked 1..11 coverage across all 79 records', () => {
        for (const record of JOHNNY_SCENES) {
            expect(record.width).toBeGreaterThan(0);
            expect(record.weight).toBeGreaterThan(0);
            expect(record.tideMin).toBeGreaterThanOrEqual(0);
            expect(record.tideMin).toBeLessThan(record.tideMax);
            expect(record.tideMax).toBeLessThanOrEqual(16);

            if (record.script === 'POSE') {
                expect(record.width).toBe(5);
                expect(record.weight).toBe(1);
                expect(record.repeat).toBe(true);
                expect(record.classBits).toBe(0x0b);
            } else {
                expect(record.repeat).toBe(false);
            }
        }

        expect(findScene('ACTIVITY.ADS', 8)?.classBits).toBe(PickClass.FIRST);
        expect(JOHNNY_SCENES.filter((record) => record.forceLayout0)).toHaveLength(17);
        expect(JOHNNY_SCENES.filter((record) => record.forceNight).map((r) => `${r.script}#${r.tagId}`)).toEqual([
            'MARY.ADS#1',
        ]);
        expect(JOHNNY_SCENES.filter((record) => record.wavesOff)).toHaveLength(5);
        expect(JOHNNY_SCENES.filter((record) => record.flagsD !== 0)).toHaveLength(18);

        const dayLocked = JOHNNY_SCENES.filter((record) => record.day !== 0).map((record) => record.day);
        expect(dayLocked).toHaveLength(11);
        expect(dayLocked.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    });

    it('supports hasAll, findScene, and describeScene', () => {
        expect(hasAll(SceneFlags.FINAL | SceneFlags.FIRST, SceneFlags.FINAL)).toBe(true);
        expect(hasAll(SceneFlags.FINAL, SceneFlags.FINAL | SceneFlags.FIRST)).toBe(false);

        expect(findScene('JOHNNY.ADS', '1')).toMatchObject({ script: 'JOHNNY.ADS', tagId: 1, day: 11 });
        expect(findScene('MISSING.ADS', 99)).toBeUndefined();

        expect(describeScene('JOHNNY.ADS', 1)).toEqual({
            script: 'JOHNNY.ADS',
            tagId: 1,
            fixedDay: 11,
            final: true,
            first: true,
            action: 'solo-finale',
        });
        expect(describeScene('FISHING.ADS', 3)).toEqual({
            script: 'FISHING.ADS',
            tagId: 3,
            fixedDay: null,
            final: true,
            first: false,
            action: 'ending-finale',
        });
        expect(describeScene('STAND.ADS', 1)).toEqual({
            script: 'STAND.ADS',
            tagId: 1,
            fixedDay: null,
            final: false,
            first: false,
            action: 'starting-event',
        });
        expect(describeScene('MISSING.ADS', 1)).toBeNull();
    });
});
