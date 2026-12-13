import Redis from '../../Storage/Redis/Redis';
import { ICacheStore } from './ICacheStore';

const TAG_PREFIX = 'cache-tag:';

export default class RedisCacheStore implements ICacheStore {

    public constructor(private readonly redis: Redis) {
    }

    public async get(key: string): Promise<string | null> {
        return this.redis.get(key);
    }

    public async set(key: string, value: string, expiresInSeconds: number, tags: string[]): Promise<void> {
        await this.redis.set(key, value, expiresInSeconds);
        await Promise.all(tags.map(async (tag) => this.redis.addToSet(`${TAG_PREFIX}${tag}`, key)));
    }

    public async invalidateTags(tags: string[]): Promise<void> {
        await Promise.all(tags.map(async (tag) => {
            const tagKey = `${TAG_PREFIX}${tag}`;
            const keys = await this.redis.getSetMembers(tagKey);
            await this.redis.removeMany([...keys, tagKey]);
        }));
    }

    public async acquireLock(key: string, expiresInMs: number): Promise<boolean> {
        return this.redis.acquireLock(key, expiresInMs);
    }

    public async releaseLock(key: string): Promise<void> {
        await this.redis.remove(key);
    }

}
