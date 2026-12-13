export interface ICacheStore {

    get(key: string): Promise<string | null>;

    /** Stores the value for `expiresInSeconds` and registers the key under the given tags. */
    set(key: string, value: string, expiresInSeconds: number, tags: string[]): Promise<void>;

    /** Removes every key registered under any of the tags. */
    invalidateTags(tags: string[]): Promise<void>;

    /** Tries to take a lock; returns false when somebody else holds it. */
    acquireLock(key: string, expiresInMs: number): Promise<boolean>;

    releaseLock(key: string): Promise<void>;

}
