import MemoryCacheStore from '../Store/MemoryCacheStore';

describe('MemoryCacheStore', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('expires values', async () => {
        const store = new MemoryCacheStore();
        jest.spyOn(Date, 'now').mockReturnValue(1000);
        await store.set('a', '1', 10, []);

        expect(await store.get('a')).toBe('1');

        jest.spyOn(Date, 'now').mockReturnValue(11_001);

        expect(await store.get('a')).toBeNull();
    });

    it('evicts the least recently used entry', async () => {
        const store = new MemoryCacheStore(2);
        await store.set('a', '1', 60, []);
        await store.set('b', '2', 60, []);
        await store.get('a');
        await store.set('c', '3', 60, []);

        expect(await store.get('a')).toBe('1');
        expect(await store.get('b')).toBeNull();
        expect(await store.get('c')).toBe('3');
    });

    it('invalidates by tags and handles locks', async () => {
        const store = new MemoryCacheStore();
        await store.set('a', '1', 60, ['t1']);
        await store.set('b', '2', 60, ['t2']);
        await store.invalidateTags(['t1']);

        expect(await store.get('a')).toBeNull();
        expect(await store.get('b')).toBe('2');

        expect(await store.acquireLock('l', 1000)).toBe(true);
        expect(await store.acquireLock('l', 1000)).toBe(false);

        await store.releaseLock('l');

        expect(await store.acquireLock('l', 1000)).toBe(true);
    });
});
