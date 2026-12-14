import Redis from '../../Storage/Redis/Redis';
import RedisCacheStore from '../Store/RedisCacheStore';

let redis: Redis;
let store: RedisCacheStore;

describe('RedisCacheStore', () => {
    beforeAll(() => {
        redis = new Redis(process.env.REDIS_DSN ?? '');
        store = new RedisCacheStore(redis);
    });

    afterEach(async () => {
        await redis.removeMany(['rcs:a', 'rcs:b', 'rcs:lock', 'cache-tag:rcs-t1', 'cache-tag:rcs-t2']);
    });

    afterAll(async () => {
        await redis.close();
    });

    it('stores and invalidates by tags', async () => {
        await store.set('rcs:a', '1', 60, ['rcs-t1']);
        await store.set('rcs:b', '2', 60, ['rcs-t2']);

        expect(await store.get('rcs:a')).toBe('1');

        await store.invalidateTags(['rcs-t1']);

        expect(await store.get('rcs:a')).toBeNull();
        expect(await store.get('rcs:b')).toBe('2');
    });

    it('handles locks', async () => {
        expect(await store.acquireLock('rcs:lock', 1000)).toBe(true);
        expect(await store.acquireLock('rcs:lock', 1000)).toBe(false);

        await store.releaseLock('rcs:lock');

        expect(await store.acquireLock('rcs:lock', 1000)).toBe(true);
    });
});
