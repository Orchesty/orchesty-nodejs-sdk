import { ICacheStore } from './ICacheStore';

interface IMemoryEntry {
    value: string;
    expiresAt: number;
    tags: string[];
}

/**
 * Process-local LRU store. Data is lost on restart and is not shared between worker replicas.
 */
export default class MemoryCacheStore implements ICacheStore {

    private readonly entries = new Map<string, IMemoryEntry>();

    private readonly locks = new Map<string, number>();

    public constructor(private readonly maxEntries = 10000) {
    }

    public async get(key: string): Promise<string | null> {
        const entry = this.entries.get(key);
        if (!entry) {
            return Promise.resolve(null);
        }
        if (entry.expiresAt <= Date.now()) {
            this.entries.delete(key);
            return Promise.resolve(null);
        }
        // Refresh LRU position
        this.entries.delete(key);
        this.entries.set(key, entry);

        return Promise.resolve(entry.value);
    }

    public async set(key: string, value: string, expiresInSeconds: number, tags: string[]): Promise<void> {
        this.entries.delete(key);
        this.entries.set(key, { value, expiresAt: Date.now() + (expiresInSeconds * 1000), tags });
        while (this.entries.size > this.maxEntries) {
            const oldest = this.entries.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.entries.delete(oldest);
        }

        return Promise.resolve();
    }

    public async invalidateTags(tags: string[]): Promise<void> {
        this.entries.forEach((entry, key) => {
            if (entry.tags.some((tag) => tags.includes(tag))) {
                this.entries.delete(key);
            }
        });

        return Promise.resolve();
    }

    public async acquireLock(key: string, expiresInMs: number): Promise<boolean> {
        const now = Date.now();
        const lockedUntil = this.locks.get(key);
        if (lockedUntil && lockedUntil > now) {
            return Promise.resolve(false);
        }
        this.locks.set(key, now + expiresInMs);

        return Promise.resolve(true);
    }

    public async releaseLock(key: string): Promise<void> {
        this.locks.delete(key);

        return Promise.resolve();
    }

}
