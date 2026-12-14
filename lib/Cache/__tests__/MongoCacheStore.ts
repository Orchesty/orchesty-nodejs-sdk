import { MongoDb } from '../../Storage/Mongo/MongoDb';
import MongoCacheStore from '../Store/MongoCacheStore';

const COLLECTION = 'connector_cache_test';

let mongo: MongoDb;
let store: MongoCacheStore;

describe('MongoCacheStore', () => {
    beforeAll(() => {
        mongo = new MongoDb(process.env.MONGODB_DSN ?? '');
        store = new MongoCacheStore(mongo, COLLECTION);
    });

    afterEach(async () => {
        await mongo.getCollection(COLLECTION).deleteMany({});
    });

    afterAll(async () => {
        await mongo.getCollection(COLLECTION).drop();
        await mongo.disconnect();
    });

    it('stores, overwrites and misses', async () => {
        expect(await store.get('mcs:a')).toBeNull();

        await store.set('mcs:a', '1', 60, []);

        expect(await store.get('mcs:a')).toBe('1');

        await store.set('mcs:a', '2', 60, []);

        expect(await store.get('mcs:a')).toBe('2');
    });

    it('does not return an expired value before the TTL monitor removes it', async () => {
        await store.set('mcs:a', '1', 1, []);
        await new Promise((resolve) => {
            setTimeout(resolve, 1100);
        });

        expect(await store.get('mcs:a')).toBeNull();
        expect(await mongo.getCollection(COLLECTION).countDocuments({ _id: 'mcs:a' as never })).toBe(1);
    });

    it('invalidates by tags', async () => {
        await store.set('mcs:a', '1', 60, ['mcs-t1']);
        await store.set('mcs:b', '2', 60, ['mcs-t2']);
        await store.set('mcs:c', '3', 60, ['mcs-t1', 'mcs-t2']);

        await store.invalidateTags(['mcs-t1']);

        expect(await store.get('mcs:a')).toBeNull();
        expect(await store.get('mcs:b')).toBe('2');
        expect(await store.get('mcs:c')).toBeNull();
    });

    it('handles locks', async () => {
        expect(await store.acquireLock('mcs:lock', 1000)).toBe(true);
        expect(await store.acquireLock('mcs:lock', 1000)).toBe(false);

        await store.releaseLock('mcs:lock');

        expect(await store.acquireLock('mcs:lock', 1000)).toBe(true);
    });

    it('takes over an expired lock', async () => {
        expect(await store.acquireLock('mcs:lock', 50)).toBe(true);

        await new Promise((resolve) => {
            setTimeout(resolve, 100);
        });

        expect(await store.acquireLock('mcs:lock', 1000)).toBe(true);
    });

    it('creates the TTL and tag indexes', async () => {
        await store.get('mcs:a');

        const indexes = await mongo.getCollection(COLLECTION).indexes();
        const ttl = indexes.find((index) => index.key.expireAt === 1);

        expect(ttl?.expireAfterSeconds).toBe(0);
        expect(indexes.some((index) => index.key.tags === 1)).toBe(true);
    });
});
