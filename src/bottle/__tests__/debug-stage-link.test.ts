import { describe, expect, it } from 'vitest';
import { formatDebugStageHash, parseDebugStageHash } from '../debug-stage-link.ts';

describe('debug stage links', () => {
    it('round-trips a selected stage', () => {
        const stage = { script: 'ACTIVITY.ADS', tagId: 11, storyDay: 1, mode: 'preview' as const };
        expect(parseDebugStageHash(formatDebugStageHash(stage))).toEqual(stage);
    });

    it('carries an optional time of day, and ignores a malformed one', () => {
        const stage = { script: 'ACTIVITY.ADS', tagId: 11, storyDay: 3, mode: 'preview' as const, band: 'night' };
        expect(formatDebugStageHash(stage)).toBe('#stage=ACTIVITY.ADS:11&day=3&mode=preview&time=night');
        expect(parseDebugStageHash(formatDebugStageHash(stage))).toEqual(stage);
        expect(parseDebugStageHash('#stage=ACTIVITY.ADS:11&time=<b>')).toEqual({
            script: 'ACTIVITY.ADS',
            tagId: 11,
            storyDay: 1,
            mode: 'preview',
        });
    });

    it('rejects malformed or out-of-range stage state', () => {
        expect(parseDebugStageHash('#stage=ACTIVITY.ADS:nope')).toBeNull();
        expect(parseDebugStageHash('#stage=ACTIVITY.ADS:11&day=12', { dayCount: 11 })).toBeNull();
    });

    it('supports parameterized dayCount and script extensions', () => {
        expect(
            parseDebugStageHash('#stage=SPACE.SCN:4&day=18&mode=sequence', { dayCount: 25, extensions: ['.SCN'] }),
        ).toEqual({
            script: 'SPACE.SCN',
            tagId: 4,
            storyDay: 18,
            mode: 'sequence',
        });
        expect(parseDebugStageHash('#stage=SPACE.SCN:4&day=26', { dayCount: 25, extensions: ['.SCN'] })).toBeNull();
        expect(parseDebugStageHash('#stage=ACTIVITY.ADS:4&day=2', { dayCount: 25, extensions: ['.SCN'] })).toBeNull();
        expect(parseDebugStageHash('#stage=NOEXT:4&day=2')).toBeNull();
    });

    it('rejects explicit empty extensions and empty-basename script names', () => {
        expect(parseDebugStageHash('#stage=FOO.BAR:1&day=1', { extensions: [] })).toBeNull();
        expect(parseDebugStageHash('#stage=.SCN:1&day=1', { extensions: ['.SCN'] })).toBeNull();
        expect(parseDebugStageHash('#stage=.SCN:1&day=1')).toBeNull();
    });
});
