import { describe, expect, it } from 'vitest';
import { createMemoryStorage } from '../memory-storage.ts';

describe('createMemoryStorage', () => {
    it('returns null for missing keys and stores/removes entries in isolation', () => {
        const storage = createMemoryStorage();
        expect(storage.getItem('missing')).toBeNull();

        storage.setItem('theme', 'dark');
        expect(storage.getItem('theme')).toBe('dark');

        storage.removeItem('theme');
        expect(storage.getItem('theme')).toBeNull();

        storage.removeItem('never-set');
        expect(storage.getItem('never-set')).toBeNull();
    });

    it('seeds initial entries without mutating the initial record and coerces values to strings', () => {
        const initial: Record<string, string> = { day: '3', count: 5 as unknown as string };
        const storage = createMemoryStorage(initial);
        expect(storage.getItem('day')).toBe('3');
        expect(storage.getItem('count')).toBe('5');

        storage.setItem('day', '7');
        expect(initial.day).toBe('3');
        expect(storage.getItem('day')).toBe('7');

        storage.setItem('numeric', 42 as unknown as string);
        expect(storage.getItem('numeric')).toBe('42');
    });
});
