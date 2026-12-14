import { MongoDb } from '../../Storage/Mongo/MongoDb';
import Redis from '../../Storage/Redis/Redis';
import { ICacheStore } from './ICacheStore';
import MemoryCacheStore from './MemoryCacheStore';
import MongoCacheStore from './MongoCacheStore';
import RedisCacheStore from './RedisCacheStore';

/**
 * Picks the store by DSN: empty = process memory, redis(s):// = Redis, mongodb(+srv):// = MongoDB.
 */
export function createCacheStore(dsn: string, memoryMaxEntries = 10000): ICacheStore {
    if (!dsn) {
        return new MemoryCacheStore(memoryMaxEntries);
    }
    if (dsn.startsWith('redis://') || dsn.startsWith('rediss://')) {
        return new RedisCacheStore(new Redis(dsn));
    }
    if (dsn.startsWith('mongodb://') || dsn.startsWith('mongodb+srv://')) {
        return new MongoCacheStore(new MongoDb(dsn));
    }

    throw new Error(`Unsupported CACHE_DSN [${dsn}].`);
}
