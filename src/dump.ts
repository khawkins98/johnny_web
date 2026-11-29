#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    dumpResourceIndex,
    dumpResourceEntriesCompressed,
    dumpAvailableTypes,
    dumpImages,
    dumpMovieScripts,
    dumpADSScripts,
    dumpSamples,
} from './cli/dump-writer.ts';

import { loadResources } from './dgds/resource.ts';
import { toArrayBuffer } from './dgds/archive/tscomp.ts';
import { johnnyCastaway } from './games/johnny/manifest.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataPath = process.env.JOHNNY_DATA_DIR
    ? path.resolve(process.env.JOHNNY_DATA_DIR)
    : path.join(root, 'public', 'data');
const dumpPath = process.env.JOHNNY_DUMP_DIR ? path.resolve(process.env.JOHNNY_DUMP_DIR) : path.join(root, 'dumps');

const buffer = toArrayBuffer(fs.readFileSync(path.join(dataPath, johnnyCastaway.resources.map)));
const resbuffer = toArrayBuffer(fs.readFileSync(path.join(dataPath, johnnyCastaway.resources.archive)));
const scrbuffer = toArrayBuffer(fs.readFileSync(path.join(dataPath, johnnyCastaway.audio.archive)));

const resindex = loadResources(buffer, resbuffer);

// Export Wave files
dumpSamples(dumpPath, scrbuffer, johnnyCastaway.audio.sampleOffsets);

// Export Resource Index in JSON file
dumpResourceIndex(dumpPath, resindex);
dumpResourceEntriesCompressed(dumpPath, resindex);
dumpAvailableTypes(dumpPath, resindex);
dumpImages(dumpPath, resindex);
dumpMovieScripts(dumpPath, resindex);
dumpADSScripts(dumpPath, resindex);

console.log('Dump Complete!!');
