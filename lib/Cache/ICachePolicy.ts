export type CacheMode = 'read' | 'refresh';

/**
 * Cache policy returned by `AConnector.getCachePolicy()`.
 * The SDK caches the whole `processAction()` result of a read connector.
 */
export interface ICachePolicy {
    /** How long the stored result is fresh, in seconds. */
    ttl: number;
    /** Key within the connector. Default: sha256 of the input body. */
    key?: string;
    /**
     * Shared part of the cache key. Default: the connector name. Set it in a base connector
     * so derived connectors (e.g. a `refresh` variant) read and write the same entries.
     */
    namespace?: string;
    /** How long after `ttl` the stale result may be returned when the connector fails, in seconds. Default 0. */
    staleIfError?: number;
    /** TTL for a result marked with `dto.setCacheNegative()` (e.g. "not found"), in seconds. Default 0 = not cached. */
    negativeTtl?: number;
    /** Groups of entries a write connector can invalidate with `invalidateCache()`. */
    tags?: string[];
    /** `read` serves from cache, `refresh` always calls the connector and stores the result. Default `read`. */
    mode?: CacheMode;
    /** Encrypt the stored value with the worker's CRYPT_SECRET. Default false. */
    encrypt?: boolean;
}
