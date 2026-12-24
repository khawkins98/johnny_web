/**
 * Johnny Castaway v1.01 (International, 1993-04) game package.
 *
 * This module contains title/version knowledge. Generic DGDS parsers, runtime,
 * and host adapters must receive these values rather than importing them.
 */
import { defineGamePackage } from '../../bottle/game-package.ts';
import { resolveJohnnyBackgroundState } from './title-state.ts';
import { johnnyWaveCadence } from './wave-cadence.ts';

const HIGH_TIDE_STATIC_LAYERS = Object.freeze([]);
const HIGH_TIDE_WAVES = Object.freeze([
    Object.freeze({ source: 'bkgRes', frames: Object.freeze([3, 4, 5]), x: -18, y: 306 }),
    Object.freeze({ source: 'bkgRes', frames: Object.freeze([6, 7, 8]), x: 76, y: 319 }),
    Object.freeze({ source: 'bkgRes', frames: Object.freeze([9, 10, 11]), x: 230, y: 303 }),
]);
const LOW_TIDE_STATIC_LAYERS = Object.freeze([
    Object.freeze({ source: 'bkgRes', frame: 1, x: -39, y: 303 }),
    Object.freeze({ source: 'bkgRes', frame: 2, x: -138, y: 328 }),
]);
const LOW_TIDE_WAVES = Object.freeze([
    Object.freeze({ source: 'bkgRes', frames: Object.freeze([30, 31, 32]), x: -55, y: 323 }),
    Object.freeze({ source: 'bkgRes', frames: Object.freeze([33, 34, 35]), x: 79, y: 356 }),
    Object.freeze({ source: 'bkgRes', frames: Object.freeze([36, 37, 38]), x: 270, y: 323 }),
    Object.freeze({ source: 'bkgRes', frames: Object.freeze([39, 40, 41]), x: -159, y: 340 }),
]);

export const johnnyCastaway = defineGamePackage({
    id: 'johnny-castaway',
    title: 'Johnny Castaway',
    version: '1.01-international',
    resources: Object.freeze({
        map: 'RESOURCE.MAP',
        archive: 'RESOURCE.001',
        intro: 'INTRO.SCR',
        activity: 'ACTIVITY.ADS',
        storageDbName: 'BottleDGDS',
        aliases: Object.freeze({
            'FLAME.BMP': 'FIRE1.BMP',
            'FLURRY.BMP': 'FIRE1.BMP',
        }),
        archiveSpec: Object.freeze({
            expectedZipSha256: 'e084d527921708642a79724e9f0210da659bbc0905c6ce9a3a1f416e4628091c',
            // The Internet Archive now serves a TorrentZipped repack; its extracted files match the hashes below.
            alternateZipSha256: Object.freeze(['bd608243e310d34dd51a522d8aaf8306416406135bc2b460f27908d15cf2be9a']),
            expectedOutputSha256: Object.freeze({
                'RESOURCE.MAP': '3d9ec330aab96bbe5a44ce34f5945703862e82b195088590b7adfef5d7345da7',
                'RESOURCE.001': 'df9c2213f7c0abacf4e302cb53a476f9f220579c07ba350b167e351eed548eae',
                'SCRANTIC.SCR': '7811b526b36bba2f08326d7a680f2f063190b4278e5a36393fde5a02080b0262',
            }),
            rawEntries: Object.freeze(['RESOURCE.MAP']),
            compressedEntries: Object.freeze([
                Object.freeze({ archiveName: 'SCRANTIC.SC$', outputName: 'SCRANTIC.SCR' }),
                Object.freeze({ archiveName: 'RESOURCE.00$', outputName: 'RESOURCE.001' }),
            ]),
        }),
    }),
    background: Object.freeze({
        screens: Object.freeze({
            'ISLETEMP.SCR': 1,
            'ISLAND2.SCR': 2,
            'SUZBEACH.SCR': 0,
            'JOFFICE.SCR': 0,
            'THEEND.SCR': 0,
            'INTRO.SCR': 0,
        }),
        assets: Object.freeze([
            Object.freeze({ stateKey: 'bkgRes', name: 'BACKGRND.BMP' }),
            Object.freeze({ stateKey: 'bkgRaft', name: 'MRAFT.BMP' }),
        ]),
        oceans: Object.freeze(['OCEAN00.SCR', 'OCEAN01.SCR', 'OCEAN02.SCR', 'NIGHT.SCR']),
        // Island layer 0 sits at the binary's fixed bases 0x121 / 0x11 (FUN_1010_1b00)
        // plus the world origin titleState.x (30c6). Every layer, wave and raft offset
        // below is relative to this base. TTM sprites are offset by 30c6 + 1, so they
        // land 288 px left of layer 0 (story-controller sceneOffset).
        layouts: Object.freeze({
            1: Object.freeze({ x: 289 }),
            2: Object.freeze({ x: 17 }),
        }),
        driftingSprite: Object.freeze({
            source: 'bkgRes',
            frames: Object.freeze([15, 16, 17]),
        }),
        layers: Object.freeze([
            Object.freeze({ source: 'bkgRes', frame: 0, x: 0, y: 279 }),
            Object.freeze({ source: 'bkgRes', frame: 13, x: 154, y: 148 }),
            Object.freeze({ source: 'bkgRes', frame: 12, x: 77, y: 122 }),
            Object.freeze({ source: 'bkgRes', frame: 14, x: 108, y: 279 }),
        ]),
        // The raft prop, placed per tide variant.
        prop: Object.freeze({
            source: 'bkgRaft',
            positions: Object.freeze({
                high: Object.freeze({ x: 224, y: 266 }),
                low: Object.freeze({ x: 241, y: 281 }),
            }),
        }),
        // Tide variants, keyed by the resolved BackgroundRenderState.variant.
        variants: Object.freeze({
            high: Object.freeze({ staticLayers: HIGH_TIDE_STATIC_LAYERS, animatedLayers: HIGH_TIDE_WAVES }),
            low: Object.freeze({ staticLayers: LOW_TIDE_STATIC_LAYERS, animatedLayers: LOW_TIDE_WAVES }),
        }),
        // The same tide layers in the shape the faithfulness-oracle tools read.
        tides: Object.freeze({
            high: Object.freeze({ staticLayers: HIGH_TIDE_STATIC_LAYERS, waves: HIGH_TIDE_WAVES }),
            low: Object.freeze({ staticLayers: LOW_TIDE_STATIC_LAYERS, waves: LOW_TIDE_WAVES }),
        }),
        animatedLayerCadence: johnnyWaveCadence,
        settings: Object.freeze({
            driftingSprites: 'jc-clouds',
            animatedLayers: 'jc-waves',
            time: 'jc-time',
        }),
        // Maps JohnnyTitleState (tide, raft, clouds, island layout) onto the
        // generic background renderer input.
        resolveState: resolveJohnnyBackgroundState,
    }),
    audio: Object.freeze({
        archive: 'SCRANTIC.SCR',
        sampleOffsets: Object.freeze([
            -1, 0x1dc00, 0x20800, 0x20e00, 0x22c00, 0x24000, 0x24c00, 0x28a00, 0x2c600, 0x2d000, 0x2de00, -1, 0x34400,
            0x32e00, 0x39c00, 0x43400, 0x37200, 0x37e00, 0x45a00, 0x3ae00, 0x3e600, 0x3f400, 0x41200, 0x42600, 0x42c00,
            0x43400,
        ]),
    }),
    debug: Object.freeze({
        dayCount: 11,
        scriptExtensions: Object.freeze(['.ADS']),
    }),
});
