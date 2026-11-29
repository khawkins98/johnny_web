interface MemoryStorageAdapter {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
    removeItem: (key: string) => void;
}

export const createMemoryStorage = (initial: Record<string, string> = {}): MemoryStorageAdapter => {
    const entries = new Map<string, string>(Object.entries(initial).map(([key, value]) => [key, String(value)]));
    return {
        getItem: (key) => entries.get(key) ?? null,
        setItem: (key, value) => {
            entries.set(key, String(value));
        },
        removeItem: (key) => {
            entries.delete(key);
        },
    };
};
