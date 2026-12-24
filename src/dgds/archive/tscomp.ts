import * as fflate from 'fflate';
import { DEFAULT_MAX_DECOMPRESSED_BYTES } from '../compression/limits.ts';
import { explodePkware } from '../compression/pkware.ts';

interface TscompCompressedEntry {
    readonly archiveName: string;
    readonly outputName: string;
}

export interface TscompArchiveSpec {
    readonly expectedZipSha256?: string;
    /** Other known-good packagings of the same floppy image, accepted like `expectedZipSha256`. */
    readonly alternateZipSha256?: readonly string[];
    readonly expectedOutputSha256?: Readonly<Record<string, string>>;
    readonly strictHash: boolean;
    readonly rawEntries: readonly string[];
    readonly compressedEntries: readonly TscompCompressedEntry[];
}

interface ExtractTscompHooks {
    readonly onProgress?: (stage: string) => void;
    readonly onHashWarning?: (expected: string, actual: string) => void;
    readonly onOutputHashWarning?: (entryName: string, expected: string, actual: string) => void;
}

export class ZipHashMismatchError extends Error {
    readonly expected: string;
    readonly actual: string;

    constructor(expected: string, actual: string) {
        super(`Unsupported or corrupted ZIP file. Expected SHA-256 ${expected}, got ${actual}.`);
        this.name = 'ZipHashMismatchError';
        this.expected = expected;
        this.actual = actual;
    }
}

export class ArchiveOutputHashMismatchError extends Error {
    readonly entryName: string;
    readonly expected: string;
    readonly actual: string;

    constructor(entryName: string, expected: string, actual: string) {
        super(`Unverified or corrupted extracted file ${entryName}. Expected SHA-256 ${expected}, got ${actual}.`);
        this.name = 'ArchiveOutputHashMismatchError';
        this.entryName = entryName;
        this.expected = expected;
        this.actual = actual;
    }
}

/** Copy any buffer view or cross-realm ArrayBuffer into a standalone ArrayBuffer so pooled Node Buffers never leak extra bytes. */
export const toArrayBuffer = (input: ArrayBuffer | ArrayBufferView): ArrayBuffer => {
    if (ArrayBuffer.isView(input)) {
        const view = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
        return view.slice().buffer;
    }
    if (input instanceof ArrayBuffer) return input;
    if (Object.prototype.toString.call(input) === '[object ArrayBuffer]') {
        return new Uint8Array(input).slice().buffer;
    }
    throw new TypeError('Expected an ArrayBuffer or ArrayBufferView');
};

export const sha256Hex = async (buffer: ArrayBuffer | ArrayBufferView): Promise<string> => {
    const hashBuffer = await crypto.subtle.digest('SHA-256', toArrayBuffer(buffer));
    return Array.from(new Uint8Array(hashBuffer), (b) => b.toString(16).padStart(2, '0')).join('');
};

interface Fat12Layout {
    bytesPerSector: number;
    sectorsPerCluster: number;
    reservedSectors: number;
    numFats: number;
    rootEntries: number;
    sectorsPerFat: number;
    fatOffset: number;
    fatEnd: number;
    rootDirOffset: number;
    dataOffset: number;
    clusterSize: number;
    maxCluster: number;
}

const DEFAULT_BYTES_PER_SECTOR = 512;
const DEFAULT_SECTORS_PER_CLUSTER = 1;
const DEFAULT_RESERVED_SECTORS = 1;
const DEFAULT_NUM_FATS = 2;
const DEFAULT_ROOT_ENTRIES = 224;
const DEFAULT_SECTORS_PER_FAT = 9;
const DIR_ENTRY_SIZE = 32;

const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;

const readUint16LE = (bytes: Uint8Array, offset: number): number =>
    (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);

const readUint32LE = (bytes: Uint8Array, offset: number): number =>
    ((bytes[offset] ?? 0) |
        ((bytes[offset + 1] ?? 0) << 8) |
        ((bytes[offset + 2] ?? 0) << 16) |
        ((bytes[offset + 3] ?? 0) << 24)) >>>
    0;

const parseFat12Layout = (ima: Uint8Array): Fat12Layout => {
    const bpbBytesPerSector = ima.length >= 24 ? readUint16LE(ima, 11) : 0;
    const bpbSectorsPerCluster = ima.length >= 24 ? (ima[13] ?? 0) : 0;
    const bpbReservedSectors = ima.length >= 24 ? readUint16LE(ima, 14) : 0;
    const bpbNumFats = ima.length >= 24 ? (ima[16] ?? 0) : 0;
    const bpbRootEntries = ima.length >= 24 ? readUint16LE(ima, 17) : 0;
    const bpbSectorsPerFat = ima.length >= 24 ? readUint16LE(ima, 22) : 0;

    const validBpb =
        bpbBytesPerSector >= 128 &&
        bpbBytesPerSector <= 4096 &&
        isPowerOfTwo(bpbBytesPerSector) &&
        bpbSectorsPerCluster >= 1 &&
        bpbReservedSectors >= 1 &&
        bpbNumFats >= 1 &&
        bpbRootEntries >= 1 &&
        bpbSectorsPerFat >= 1;

    const bytesPerSector = validBpb ? bpbBytesPerSector : DEFAULT_BYTES_PER_SECTOR;
    const sectorsPerCluster = validBpb ? bpbSectorsPerCluster : DEFAULT_SECTORS_PER_CLUSTER;
    const reservedSectors = validBpb ? bpbReservedSectors : DEFAULT_RESERVED_SECTORS;
    const numFats = validBpb ? bpbNumFats : DEFAULT_NUM_FATS;
    const rootEntries = validBpb ? bpbRootEntries : DEFAULT_ROOT_ENTRIES;
    const sectorsPerFat = validBpb ? bpbSectorsPerFat : DEFAULT_SECTORS_PER_FAT;

    const fatOffset = reservedSectors * bytesPerSector;
    const fatEnd = fatOffset + sectorsPerFat * bytesPerSector;
    const rootDirOffset = fatOffset + numFats * sectorsPerFat * bytesPerSector;
    const rootDirSectors = Math.ceil((rootEntries * DIR_ENTRY_SIZE) / bytesPerSector);
    const dataOffset = rootDirOffset + rootDirSectors * bytesPerSector;
    const clusterSize = bytesPerSector * sectorsPerCluster;
    const effectiveFatBytes = Math.max(0, Math.min(fatEnd, ima.length) - fatOffset);
    const maxFatCluster = Math.floor((effectiveFatBytes * 2) / 3) - 1;
    const dataClusterCount = ima.length > dataOffset ? Math.floor((ima.length - dataOffset) / clusterSize) : 0;
    const maxDataCluster = dataClusterCount > 0 ? 1 + dataClusterCount : 1;
    const maxCluster = Math.min(0xfef, maxDataCluster, maxFatCluster);

    return {
        bytesPerSector,
        sectorsPerCluster,
        reservedSectors,
        numFats,
        rootEntries,
        sectorsPerFat,
        fatOffset,
        fatEnd,
        rootDirOffset,
        dataOffset,
        clusterSize,
        maxCluster,
    };
};

const readFat12Entry = (ima: Uint8Array, fatOffset: number, fatEnd: number, cluster: number): number => {
    const entryByte = fatOffset + Math.floor((cluster * 3) / 2);
    const fatLimit = Math.min(fatEnd, ima.length);
    if (entryByte < fatOffset || entryByte + 1 >= fatLimit) {
        throw new Error(`FAT12 table out of bounds reading cluster ${cluster}`);
    }
    const word = readUint16LE(ima, entryByte);
    return (cluster & 1) === 0 ? word & 0x0fff : word >> 4;
};

const assertValidFat12Layout = (ima: Uint8Array, layout: Fat12Layout, detail: string): void => {
    if (
        layout.fatEnd > layout.rootDirOffset ||
        layout.fatEnd > ima.length ||
        layout.rootDirOffset > layout.dataOffset ||
        layout.dataOffset > ima.length
    ) {
        throw new Error(`Invalid FAT12 layout bounds${detail}`);
    }
};

const readClusterChain = (
    ima: Uint8Array,
    layout: Fat12Layout,
    startCluster: number,
    fileSize: number,
    name: string,
): Uint8Array => {
    if (fileSize === 0) return new Uint8Array(0);
    assertValidFat12Layout(ima, layout, ` for ${name}`);
    const maxPayloadBytes = Math.max(0, ima.length - layout.dataOffset);
    if (fileSize < 0 || fileSize > maxPayloadBytes) {
        throw new Error(`FAT12 file size ${fileSize} exceeds image data capacity (${maxPayloadBytes}) for ${name}`);
    }
    if (startCluster < 2 || startCluster > layout.maxCluster) {
        throw new Error(`Invalid FAT12 start cluster ${startCluster} for ${name}`);
    }

    const output = new Uint8Array(fileSize);
    const visited = new Set<number>();
    let cluster = startCluster;
    let written = 0;

    while (written < fileSize) {
        if (visited.has(cluster)) {
            throw new Error(`FAT12 cluster cycle detected at cluster ${cluster} for ${name}`);
        }
        visited.add(cluster);

        const clusterOffset = layout.dataOffset + (cluster - 2) * layout.clusterSize;
        if (clusterOffset < layout.dataOffset || clusterOffset + layout.clusterSize > ima.length) {
            throw new Error(`FAT12 cluster ${cluster} out of bounds for ${name}`);
        }

        const chunkLen = Math.min(layout.clusterSize, fileSize - written);
        output.set(ima.subarray(clusterOffset, clusterOffset + chunkLen), written);
        written += chunkLen;

        if (written >= fileSize) break;

        const next = readFat12Entry(ima, layout.fatOffset, layout.fatEnd, cluster);
        if (next >= 0xff8) {
            throw new Error(`FAT12 cluster chain ended prematurely for ${name} (${written}/${fileSize} bytes)`);
        }
        if (next === 0x000 || next === 0xff7 || (next >= 0xff0 && next <= 0xff6) || next < 2) {
            throw new Error(`Invalid FAT12 cluster link 0x${next.toString(16)} for ${name}`);
        }
        if (next > layout.maxCluster) {
            throw new Error(`FAT12 cluster ${next} out of bounds for ${name}`);
        }
        cluster = next;
    }

    return output;
};

export const MAX_ARCHIVE_INPUT_BYTES = 16 * 1024 * 1024;
export const MAX_TSCOMP_ENTRY_BYTES = DEFAULT_MAX_DECOMPRESSED_BYTES;
export const MAX_ARCHIVE_OUTPUT_BYTES = 32 * 1024 * 1024;
const MAX_FLOPPY_IMAGE_BYTES = 4 * 1024 * 1024;
const ZIP_STREAM_CHUNK_BYTES = 4096;

export const extractFromFat12 = (
    imaInput: ArrayBuffer | ArrayBufferView,
    wantedNames?: readonly string[],
    maxTotalOutputBytes = MAX_ARCHIVE_OUTPUT_BYTES,
): Record<string, Uint8Array> => {
    const ima = new Uint8Array(toArrayBuffer(imaInput));
    const layout = parseFat12Layout(ima);
    assertValidFat12Layout(ima, layout, ': truncated or corrupt floppy image');
    const maxPayloadBytes = Math.max(0, ima.length - layout.dataOffset);
    const wanted = wantedNames ? new Set(wantedNames.map((n) => n.toUpperCase())) : null;
    const files: Record<string, Uint8Array> = Object.create(null);
    let totalExtractedBytes = 0;

    for (let i = 0; i < layout.rootEntries; i++) {
        const entryOffset = layout.rootDirOffset + i * DIR_ENTRY_SIZE;
        if (entryOffset + DIR_ENTRY_SIZE > ima.length) break;

        const firstByte = ima[entryOffset] ?? 0;
        if (firstByte === 0x00) break;
        if (firstByte === 0xe5) continue;

        const attr = ima[entryOffset + 11] ?? 0;
        if (attr & 0x08 || attr & 0x10) continue;

        let name = '';
        for (let j = 0; j < 8; j++) name += String.fromCharCode(ima[entryOffset + j] ?? 0);
        let ext = '';
        for (let j = 0; j < 3; j++) ext += String.fromCharCode(ima[entryOffset + 8 + j] ?? 0);
        const cleanName = name.replace(/[\s\0]+$/g, '').replace(/^[\s\0]+/g, '');
        const cleanExt = ext.replace(/[\s\0]+$/g, '').replace(/^[\s\0]+/g, '');
        const fullName = cleanExt ? `${cleanName}.${cleanExt}` : cleanName;
        const normalized = fullName.toUpperCase();

        if (
            !normalized ||
            normalized === '.' ||
            normalized === '..' ||
            normalized.includes('/') ||
            normalized.includes('\\') ||
            normalized.includes('\0')
        ) {
            continue;
        }
        if (wanted && !wanted.has(normalized)) continue;

        const startCluster = readUint16LE(ima, entryOffset + 26);
        const fileSize = readUint32LE(ima, entryOffset + 28);
        if (fileSize <= maxPayloadBytes && totalExtractedBytes + fileSize > maxTotalOutputBytes) {
            throw new RangeError(
                `FAT12 extracted size ${totalExtractedBytes + fileSize} exceeds maximum allowed size (${maxTotalOutputBytes} bytes) at ${normalized}.`,
            );
        }
        const extracted = readClusterChain(ima, layout, startCluster, fileSize, normalized);
        totalExtractedBytes += extracted.byteLength;
        files[normalized] = extracted;
    }

    return files;
};

/**
 * Decompress a TSComp-wrapped PKWARE-implode file with an output byte cap.
 *
 * TSComp header (magic 65 5D 13 8C):
 *   0-3   magic
 *   4-7   version/flags
 *   8-11  file count (LE uint32)
 *   12-27 per-archive metadata (unused here)
 *   28    original filename length
 *   29..  filename (ASCII) + null terminator
 *   data  start of PKWARE implode compressed stream
 */
export const decompressTscomp = (
    input: ArrayBuffer | ArrayBufferView,
    maxOutputBytes = MAX_TSCOMP_ENTRY_BYTES,
): { data: ArrayBuffer; originalName: string } => {
    const bytes = new Uint8Array(toArrayBuffer(input));
    if (bytes.length < 30) {
        throw new Error('Invalid TSComp archive: header too short');
    }
    if (bytes[0] !== 0x65 || bytes[1] !== 0x5d || bytes[2] !== 0x13 || bytes[3] !== 0x8c) {
        throw new Error('Invalid TSComp archive: invalid magic');
    }
    const nameLen = bytes[28] ?? 0;
    const nulOffset = 29 + nameLen;
    const dataStart = nulOffset + 1;
    if (dataStart > bytes.length) {
        throw new Error('Invalid TSComp archive: filename exceeds buffer length');
    }
    if (bytes[nulOffset] !== 0) {
        throw new Error('Invalid TSComp archive: missing filename null terminator');
    }
    if (dataStart >= bytes.length) {
        throw new Error('Invalid TSComp archive: missing compressed payload');
    }

    let originalName = '';
    for (let i = 29; i < 29 + nameLen; i++) {
        originalName += String.fromCharCode(bytes[i] ?? 0);
    }

    const compressed = bytes.subarray(dataStart);
    let data: ArrayBuffer;
    try {
        data = explodePkware(compressed, maxOutputBytes).buffer;
    } catch (err) {
        if (err instanceof RangeError) {
            throw new RangeError(`Decompression failed for ${originalName || 'archive entry'}: ${err.message}`, {
                cause: err,
            });
        }
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(
            `Decompression failed for ${originalName || 'archive entry'}. The floppy image may be corrupted or fragmented (${detail}).`,
            { cause: err },
        );
    }
    return { data, originalName };
};

export const hasZipMagic = (input: ArrayBuffer | ArrayBufferView): boolean => {
    const view = ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, Math.min(4, input.byteLength))
        : new Uint8Array(input, 0, Math.min(4, input.byteLength));
    return (
        view.length >= 4 &&
        view[0] === 0x50 &&
        view[1] === 0x4b &&
        ((view[2] === 0x03 && view[3] === 0x04) || (view[2] === 0x05 && view[3] === 0x06))
    );
};

const isFloppyZipEntry = (entryName: string): boolean => {
    if (entryName.endsWith('/')) return false;
    const normalizedPath = entryName.replace(/\\/g, '/');
    const segments = normalizedPath.split('/');
    const baseName = segments[segments.length - 1] ?? '';
    if (segments.some((seg) => seg.toUpperCase() === '__MACOSX') || baseName.startsWith('._')) {
        return false;
    }
    const lower = normalizedPath.toLowerCase();
    return lower.endsWith('.ima') || lower.endsWith('.img');
};

const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//;

const normalizeArchiveFilename = (filename: string): string => {
    if (!URL_SCHEME_PATTERN.test(filename)) return filename;
    try {
        return new URL(filename).pathname;
    } catch {
        return filename.split(/[?#]/, 1)[0] ?? filename;
    }
};

const extractFloppyEntryFromZip = (zipBytes: Uint8Array): Uint8Array => {
    let selectedEntryName: string | null = null;
    // Pass 1: validate central directory integrity and reject declared sizes exceeding cap before inflating.
    fflate.unzipSync(zipBytes, {
        filter: (file) => {
            if (!isFloppyZipEntry(file.name) || selectedEntryName !== null) return false;
            if (file.size > MAX_FLOPPY_IMAGE_BYTES || file.originalSize > MAX_FLOPPY_IMAGE_BYTES) {
                throw new RangeError(
                    `Floppy image ${file.name} inside ZIP exceeds maximum allowed size (${MAX_FLOPPY_IMAGE_BYTES} bytes).`,
                );
            }
            selectedEntryName = file.name;
            return false;
        },
    });
    if (selectedEntryName === null) {
        throw new Error('No .ima/.img floppy image found inside ZIP.');
    }

    // Pass 2: stream the selected entry in small chunks so spoofed headers abort immediately upon exceeding cap.
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let matched = false;
    let completed = false;
    let streamError: unknown = null;

    const unzipper = new fflate.Unzip((file) => {
        if (matched || file.name !== selectedEntryName) return;
        if (
            (typeof file.size === 'number' && file.size > MAX_FLOPPY_IMAGE_BYTES) ||
            (typeof file.originalSize === 'number' && file.originalSize > MAX_FLOPPY_IMAGE_BYTES)
        ) {
            const capError = new RangeError(
                `Floppy image ${selectedEntryName} inside ZIP exceeds maximum allowed size (${MAX_FLOPPY_IMAGE_BYTES} bytes).`,
            );
            if (!streamError) streamError = capError;
            throw capError;
        }
        matched = true;
        file.ondata = (err, data, final) => {
            // Check err before data because fflate UnzipInflate passes null data when re-invoking ondata after a throw.
            if (err) {
                if (!streamError) streamError = err;
                throw streamError;
            }
            if (data.byteLength > 0) {
                totalBytes += data.byteLength;
                if (totalBytes > MAX_FLOPPY_IMAGE_BYTES) {
                    const capError = new RangeError(
                        `Floppy image ${selectedEntryName} inside ZIP exceeds maximum allowed size (${MAX_FLOPPY_IMAGE_BYTES} bytes).`,
                    );
                    if (!streamError) streamError = capError;
                    throw capError;
                }
                chunks.push(data);
            }
            if (final) {
                completed = true;
            }
        };
        file.start();
    });
    unzipper.register(fflate.UnzipPassThrough);
    unzipper.register(fflate.UnzipInflate);

    for (let offset = 0; offset < zipBytes.byteLength; offset += ZIP_STREAM_CHUNK_BYTES) {
        const end = Math.min(offset + ZIP_STREAM_CHUNK_BYTES, zipBytes.byteLength);
        unzipper.push(zipBytes.subarray(offset, end), end >= zipBytes.byteLength);
        if (streamError) throw streamError;
        if (completed) break;
    }
    if (streamError) throw streamError;
    if (!matched || !completed) {
        throw new Error(`Could not extract floppy image ${selectedEntryName} from ZIP.`);
    }

    const result = new Uint8Array(totalBytes);
    let writeOffset = 0;
    for (const chunk of chunks) {
        result.set(chunk, writeOffset);
        writeOffset += chunk.byteLength;
    }
    return result;
};

export const extractTscompArchive = async (
    buffer: ArrayBuffer | ArrayBufferView,
    filename: string,
    spec: TscompArchiveSpec,
    hooks: ExtractTscompHooks = {},
): Promise<Record<string, ArrayBuffer>> => {
    const { onProgress, onHashWarning, onOutputHashWarning } = hooks;
    if (buffer && typeof buffer.byteLength === 'number' && buffer.byteLength > MAX_ARCHIVE_INPUT_BYTES) {
        throw new RangeError(
            `Archive input size ${buffer.byteLength} exceeds maximum allowed size (${MAX_ARCHIVE_INPUT_BYTES} bytes).`,
        );
    }
    const inputBuffer = toArrayBuffer(buffer);

    let imaBuffer: ArrayBuffer | ArrayBufferView | null = null;
    const cleanFilename = normalizeArchiveFilename(filename);
    const isZip = cleanFilename.toLowerCase().endsWith('.zip') || hasZipMagic(inputBuffer);

    if (isZip) {
        if (spec.expectedZipSha256) {
            onProgress?.('Verifying ZIP hash...');
            const actualHash = await sha256Hex(inputBuffer);
            if (actualHash !== spec.expectedZipSha256 && !spec.alternateZipSha256?.includes(actualHash)) {
                if (spec.strictHash) {
                    throw new ZipHashMismatchError(spec.expectedZipSha256, actualHash);
                }
                onHashWarning?.(spec.expectedZipSha256, actualHash);
            }
        }

        onProgress?.('Extracting floppy image from ZIP...');
        imaBuffer = extractFloppyEntryFromZip(new Uint8Array(inputBuffer));
    } else {
        if (inputBuffer.byteLength > MAX_FLOPPY_IMAGE_BYTES) {
            throw new RangeError(
                `Floppy image ${filename} exceeds maximum allowed size (${MAX_FLOPPY_IMAGE_BYTES} bytes).`,
            );
        }
        imaBuffer = inputBuffer;
    }

    onProgress?.('Parsing FAT12 floppy image...');
    const wantedNames = [...spec.rawEntries, ...spec.compressedEntries.map((entry) => entry.archiveName)];
    const fatFiles = extractFromFat12(imaBuffer, wantedNames);

    for (const required of wantedNames) {
        if (!fatFiles[required.toUpperCase()]) {
            throw new Error(`Could not find required file ${required} inside floppy image.`);
        }
    }

    const outputs: Record<string, ArrayBuffer> = {};
    let totalOutputBytes = 0;

    for (const rawName of spec.rawEntries) {
        onProgress?.(`Extracting ${rawName}...`);
        const raw = fatFiles[rawName.toUpperCase()];
        if (!raw) {
            throw new Error(`Missing raw entry ${rawName}`);
        }
        totalOutputBytes += raw.byteLength;
        if (totalOutputBytes > MAX_ARCHIVE_OUTPUT_BYTES) {
            throw new RangeError(
                `Archive output size ${totalOutputBytes} exceeds maximum allowed size (${MAX_ARCHIVE_OUTPUT_BYTES} bytes).`,
            );
        }
        outputs[rawName] = toArrayBuffer(raw);
    }

    for (const compressed of spec.compressedEntries) {
        onProgress?.(`Decompressing ${compressed.outputName}...`);
        const raw = fatFiles[compressed.archiveName.toUpperCase()];
        if (!raw) {
            throw new Error(`Missing compressed entry ${compressed.archiveName}`);
        }
        const entryBudget = Math.min(MAX_TSCOMP_ENTRY_BYTES, MAX_ARCHIVE_OUTPUT_BYTES - totalOutputBytes);
        const { data } = decompressTscomp(raw, entryBudget);
        totalOutputBytes += data.byteLength;
        outputs[compressed.outputName] = data;
    }

    if (spec.expectedOutputSha256 && Object.keys(spec.expectedOutputSha256).length > 0) {
        onProgress?.('Verifying extracted files...');
        for (const [name, expectedHash] of Object.entries(spec.expectedOutputSha256)) {
            const output = outputs[name];
            if (!output) {
                throw new Error(`Expected output file ${name} was not produced for hash verification.`);
            }
            const actualHash = await sha256Hex(output);
            if (actualHash !== expectedHash) {
                if (spec.strictHash) {
                    throw new ArchiveOutputHashMismatchError(name, expectedHash, actualHash);
                }
                onOutputHashWarning?.(name, expectedHash, actualHash);
            }
        }
    }

    onProgress?.('Done!');
    return outputs;
};
