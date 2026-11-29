import { describe, expect, it } from 'vitest';
import { defineGamePackage, getRequiredPackageFiles } from '../game-package.ts';

const validPackage = () => ({
    id: 'test-title',
    title: 'Test Title',
    version: '1.0',
    resources: {
        map: 'RESOURCE.MAP',
        archive: 'RESOURCE.001',
        intro: 'INTRO.SCR',
        activity: 'ACTIVITY.ADS',
    },
    background: {},
    audio: {
        archive: 'SAMPLES.SCR',
        sampleOffsets: [-1],
    },
});

describe('Bottle game package', () => {
    it('validates and deeply freezes consumed title metadata', () => {
        const game = defineGamePackage(validPackage());

        expect(game.id).toBe('test-title');
        expect(Object.isFrozen(game)).toBe(true);
        expect(Object.isFrozen(game.resources)).toBe(true);
        expect(Object.isFrozen(game.audio!.sampleOffsets)).toBe(true);
    });

    it('reports a missing required field by package path', () => {
        const game = validPackage() as {
            resources: { archive?: string; map: string; intro?: string; activity?: string };
            [key: string]: unknown;
        };
        delete game.resources.archive;

        expect(() => defineGamePackage(game as never)).toThrow('resources.archive');
    });

    it('does not require browser-presentation capabilities', () => {
        const game = validPackage() as Record<string, unknown> & {
            resources: { intro?: string; activity?: string; map: string; archive: string };
        };
        delete game.resources.intro;
        delete game.resources.activity;
        delete game.background;
        delete game.audio;

        expect(() => defineGamePackage(game as never)).not.toThrow();
    });

    it('handles pre-frozen shared metadata and self-referential extra fields without overflowing', () => {
        const shared = Object.freeze({ nested: Object.freeze([1, 2]) });
        const game = validPackage() as Record<string, unknown>;
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        game.background = { shared, cyclic };

        const defined = defineGamePackage(game as never);
        expect(Object.isFrozen(defined)).toBe(true);
        expect(Object.isFrozen(shared)).toBe(true);
        expect(Object.isFrozen(cyclic)).toBe(true);
    });

    it('deduplicates required package filenames when map, archive, or audio archive coincide', () => {
        const singleArchiveGame = defineGamePackage({
            id: 'shared-files',
            title: 'Shared Files',
            version: '1.0',
            resources: { map: 'WORLD.DAT', archive: 'WORLD.DAT' },
            audio: { archive: 'WORLD.DAT', sampleOffsets: [] },
        });
        expect(getRequiredPackageFiles(singleArchiveGame)).toEqual(['WORLD.DAT']);

        const sharedAudioGame = defineGamePackage({
            id: 'shared-audio',
            title: 'Shared Audio',
            version: '1.0',
            resources: { map: 'WORLD.MAP', archive: 'WORLD.PAK' },
            audio: { archive: 'WORLD.PAK', sampleOffsets: [] },
        });
        expect(getRequiredPackageFiles(sharedAudioGame)).toEqual(['WORLD.MAP', 'WORLD.PAK']);
    });
});
