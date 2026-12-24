import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Extracted game data: JOHNNY_DATA_DIR when set, otherwise public/data. */
export const dataDir = process.env.JOHNNY_DATA_DIR
    ? path.resolve(process.env.JOHNNY_DATA_DIR)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../public/data');
