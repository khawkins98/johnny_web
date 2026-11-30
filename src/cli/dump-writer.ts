import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { extractRiffSampleSlice } from '../dgds/audio-samples.ts';
import { loadResourceEntry } from '../dgds/resource.ts';
import type { ResourceEntry, ResourceIndex } from '../dgds/resource.ts';
import { spritePixelReader } from '../dgds/resources/pixel-unpack.ts';
import { TTMCommandByOpcode, ADSCommandByOpcode } from '../dgds/data/scripting.ts';

const sanitizeEntryName = (name: string): string | null => {
    const safeName = path.basename(name.replace(/\\/g, '/'));
    if (!safeName || safeName === '.' || safeName === '..') return null;
    return safeName;
};

const forEachPrimaryArchiveEntry = (
    resindex: ResourceIndex,
    callback: (entry: ResourceEntry) => void,
    entryType?: string,
): void => {
    const res = resindex.resources[0];
    if (!res) return;
    for (let i = 0; i < res.numEntries; i += 1) {
        const entry = res.entries[i];
        if (!entry) continue;
        if (entryType !== undefined && entry.type !== entryType) continue;
        callback(entry);
    }
};

export const dumpSamples = (filepath: string, scrbuffer: ArrayBuffer, sampleOffsets: readonly number[]): void => {
    const dumppath = path.join(filepath, 'dump', 'riffs');
    fs.mkdirSync(dumppath, { recursive: true });
    for (let index = 0; index < sampleOffsets.length; index += 1) {
        const offset = sampleOffsets[index];
        if (offset === undefined || offset < 0) continue;
        let buffer: ArrayBuffer;
        try {
            buffer = extractRiffSampleSlice(scrbuffer, offset, { sampleIndex: index });
        } catch (error) {
            // Preserve historical dump parity by skipping out-of-range or truncated RIFF offsets while failing on I/O errors.
            if (error instanceof RangeError) continue;
            throw error;
        }
        fs.writeFileSync(path.join(dumppath, `sample${index}.wav`), Buffer.from(buffer));
    }
};

export const dumpResourceIndex = (filepath: string, resindex: ResourceIndex): void => {
    const dumppath = path.join(filepath, 'dump');
    fs.mkdirSync(dumppath, { recursive: true });
    fs.writeFileSync(path.join(dumppath, 'resindex.json'), JSON.stringify(resindex, null, 2), 'utf-8');
};

export const dumpResourceEntriesCompressed = (filepath: string, resindex: ResourceIndex): void => {
    const dumppath = path.join(filepath, 'dump', 'compressed');
    fs.mkdirSync(dumppath, { recursive: true });
    forEachPrimaryArchiveEntry(resindex, (entry) => {
        const safeName = sanitizeEntryName(entry.name);
        if (!safeName) return;
        fs.writeFileSync(path.join(dumppath, safeName), Buffer.from(entry.buffer));
    });
};

export const dumpAvailableTypes = (filepath: string, resindex: ResourceIndex): void => {
    if (!resindex.resources[0]) return;
    const types: string[] = [];
    forEachPrimaryArchiveEntry(resindex, (entry) => {
        if (!types.includes(entry.type)) {
            types.push(entry.type);
        }
    });
    const dumppath = path.join(filepath, 'dump');
    fs.mkdirSync(dumppath, { recursive: true });
    fs.writeFileSync(path.join(dumppath, 'restypes.json'), JSON.stringify({ types }, null, 2), 'utf-8');
};

export const dumpImages = (filepath: string, resindex: ResourceIndex): void => {
    const dumppath = path.join(filepath, 'dump', 'images');
    fs.mkdirSync(dumppath, { recursive: true });
    forEachPrimaryArchiveEntry(
        resindex,
        (entry) => {
            const loaded = loadResourceEntry(entry);
            if (!loaded || !('images' in loaded)) return;
            const safeName = sanitizeEntryName(loaded.name);
            if (!safeName) return;
            for (let i = 0; i < loaded.numImages; i += 1) {
                const img = loaded.images[i];
                if (!img) continue;
                const readPixel = spritePixelReader(img);
                const dump = {
                    width: img.width,
                    height: img.height,
                    pixels: Array.from(img.buffer, (_, index) => readPixel(index)),
                    buffer: Array.from(img.buffer),
                };
                fs.writeFileSync(
                    path.join(dumppath, `${safeName}_img_${i}.json`),
                    JSON.stringify(dump, null, 2),
                    'utf-8',
                );
                if (img.buffer) {
                    fs.writeFileSync(path.join(dumppath, `${safeName}_img_${i}.raw`), Buffer.from(img.buffer));
                }
            }
        },
        'BMP',
    );
};

export const dumpMovieScripts = (filepath: string, resindex: ResourceIndex): void => {
    const dumppath = path.join(filepath, 'dump', 'scripts');
    fs.mkdirSync(dumppath, { recursive: true });
    forEachPrimaryArchiveEntry(
        resindex,
        (entry) => {
            const loaded = loadResourceEntry(entry);
            if (!loaded || !('scripts' in loaded) || !('tags' in loaded)) return;
            const safeName = sanitizeEntryName(loaded.name);
            if (!safeName) return;
            fs.writeFileSync(path.join(dumppath, `${safeName}_script.raw`), Buffer.from(entry.buffer));

            const chunks: string[] = [`[TAGS]:${os.EOL}`];
            for (const t of loaded.tags) {
                chunks.push(`${t.id} ${t.description} ${os.EOL}`);
            }

            chunks.push(`${os.EOL}[SCRIPTS]:${os.EOL}`);
            for (const c of loaded.scripts) {
                const type = TTMCommandByOpcode.get(c.opcode);
                let command = '';
                if (type !== undefined) {
                    if (type.command === 'SET_SCENE') {
                        command += os.EOL;
                    }
                    command += `${type.command} `;
                    if (type.command === 'SET_SCENE' && 'name' in c && c.name) {
                        command += c.name;
                    }
                } else {
                    command = 'UNKNOWN ';
                }
                for (const param of c.params ?? []) {
                    command += `${param} `;
                }
                command += os.EOL;
                chunks.push(command);
            }
            fs.writeFileSync(path.join(dumppath, `${safeName}_script.txt`), chunks.join(''), 'utf-8');
        },
        'TTM',
    );
};

export const dumpADSScripts = (filepath: string, resindex: ResourceIndex): void => {
    const dumppath = path.join(filepath, 'dump', 'scripts');
    fs.mkdirSync(dumppath, { recursive: true });

    forEachPrimaryArchiveEntry(
        resindex,
        (entry) => {
            const loaded = loadResourceEntry(entry);
            if (!loaded || !('resources' in loaded) || !('scripts' in loaded)) return;
            const safeName = sanitizeEntryName(loaded.name);
            if (!safeName) return;
            fs.writeFileSync(path.join(dumppath, `${safeName}_script.raw`), Buffer.from(entry.buffer));

            const chunks: string[] = [`[RESOURCES]: ${os.EOL}`];
            for (const r of loaded.resources) {
                chunks.push(`${r.id} ${r.name} ${os.EOL}`);
            }
            chunks.push(`${os.EOL}[TAGS]:${os.EOL}`);
            for (const t of loaded.tags) {
                chunks.push(`${t.id} ${t.description} ${os.EOL}`);
            }

            chunks.push(`${os.EOL}[SCRIPTS]:${os.EOL}`);

            for (const c of loaded.scripts) {
                let command = '';
                if (c.opcode > 0x100) {
                    const type = ADSCommandByOpcode.get(c.opcode);
                    command = command.padStart((c.indent ?? 0) * 2, ' ');
                    if (type !== undefined) {
                        command += `${type.command} `;
                    }
                    for (const param of c.params ?? []) {
                        command += `${param} `;
                    }
                    command += os.EOL;
                    if (type?.command === 'END') {
                        command += os.EOL;
                    }
                } else {
                    command += `${c.opcode}:${c.tag?.description ?? ''}`;
                    command += os.EOL;
                }
                chunks.push(command);
            }
            fs.writeFileSync(path.join(dumppath, `${safeName}_script.txt`), chunks.join(''), 'utf-8');
        },
        'ADS',
    );
};
