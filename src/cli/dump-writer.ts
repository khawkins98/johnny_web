import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { loadResourceEntry } from '../dgds/resource.ts';
import type { ResourceIndex } from '../dgds/resource.ts';
import { TTMCommandByOpcode, ADSCommandByOpcode } from '../dgds/data/scripting.ts';

const sanitizeEntryName = (name: string): string | null => {
    const safeName = path.basename(name.replace(/\\/g, '/'));
    if (!safeName || safeName === '.' || safeName === '..') return null;
    return safeName;
};

export const dumpSamples = (filepath: string, scrbuffer: ArrayBuffer, sampleOffsets: readonly number[]): void => {
    const dumppath = path.join(filepath, 'dump', 'riffs');
    fs.mkdirSync(dumppath, { recursive: true });
    const data = new DataView(scrbuffer);
    for (let index = 0; index < sampleOffsets.length; index += 1) {
        const offset = sampleOffsets[index];
        if (offset === undefined || offset < 0 || offset + 8 > data.byteLength) {
            continue;
        }
        const chunkSize = data.getInt32(offset + 4, true);
        if (chunkSize < 0 || offset + 8 + chunkSize > data.byteLength) {
            continue;
        }
        const buffer = data.buffer.slice(offset, offset + 8 + chunkSize);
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
    const res = resindex.resources[0];
    if (!res) return;
    for (let e = 0; e < res.numEntries; e += 1) {
        const entry = res.entries[e];
        if (!entry) continue;
        const safeName = sanitizeEntryName(entry.name);
        if (!safeName) continue;
        fs.writeFileSync(path.join(dumppath, safeName), Buffer.from(entry.buffer));
    }
};

export const dumpAvailableTypes = (filepath: string, resindex: ResourceIndex): void => {
    const types: string[] = [];
    const res = resindex.resources[0];
    if (!res) return;
    for (let e = 0; e < res.numEntries; e += 1) {
        const entry = res.entries[e];
        if (entry && !types.includes(entry.type)) {
            types.push(entry.type);
        }
    }
    const dumppath = path.join(filepath, 'dump');
    fs.mkdirSync(dumppath, { recursive: true });
    fs.writeFileSync(path.join(dumppath, 'restypes.json'), JSON.stringify({ types }, null, 2), 'utf-8');
};

export const dumpImages = (filepath: string, resindex: ResourceIndex): void => {
    const dumppath = path.join(filepath, 'dump', 'images');
    fs.mkdirSync(dumppath, { recursive: true });
    const res = resindex.resources[0];
    if (!res) return;
    for (let j = 0; j < res.numEntries; j += 1) {
        const entry = res.entries[j];
        if (entry?.type === 'BMP') {
            const loaded = loadResourceEntry(entry);
            if (!loaded || !('images' in loaded)) continue;
            const safeName = sanitizeEntryName(loaded.name);
            if (!safeName) continue;
            for (let i = 0; i < loaded.numImages; i += 1) {
                const img = loaded.images[i];
                if (!img) continue;
                fs.writeFileSync(
                    path.join(dumppath, `${safeName}_img_${i}.json`),
                    JSON.stringify(img, null, 2),
                    'utf-8',
                );
                if (img.buffer) {
                    fs.writeFileSync(path.join(dumppath, `${safeName}_img_${i}.raw`), Buffer.from(img.buffer));
                }
            }
        }
    }
};

export const dumpMovieScripts = (filepath: string, resindex: ResourceIndex): void => {
    const dumppath = path.join(filepath, 'dump', 'scripts');
    fs.mkdirSync(dumppath, { recursive: true });
    const res = resindex.resources[0];
    if (!res) return;
    for (let j = 0; j < res.numEntries; j += 1) {
        const entry = res.entries[j];
        if (entry?.type === 'TTM') {
            const loaded = loadResourceEntry(entry);
            if (!loaded || !('scripts' in loaded) || !('tags' in loaded)) continue;
            const safeName = sanitizeEntryName(loaded.name);
            if (!safeName) continue;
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
        }
    }
};

export const dumpADSScripts = (filepath: string, resindex: ResourceIndex): void => {
    const dumppath = path.join(filepath, 'dump', 'scripts');
    fs.mkdirSync(dumppath, { recursive: true });

    const res = resindex.resources[0];
    if (!res) return;
    for (let idx = 0; idx < res.numEntries; idx += 1) {
        const entry = res.entries[idx];
        if (entry?.type === 'ADS') {
            const loaded = loadResourceEntry(entry);
            if (!loaded || !('resources' in loaded) || !('scripts' in loaded)) continue;
            const safeName = sanitizeEntryName(loaded.name);
            if (!safeName) continue;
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
        }
    }
};
