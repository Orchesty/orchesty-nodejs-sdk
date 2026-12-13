import CryptManager from '../../Crypt/CryptManager';
import WindWalkerCrypt from '../../Crypt/Impl/WindWalkerCrypt';
import { CACHE_AGE, CACHE_HIT, CACHE_NEGATIVE, RESULT_CODE, USER } from '../../Utils/Headers';
import ProcessDto from '../../Utils/ProcessDto';
import ResultCode from '../../Utils/ResultCode';
import ConnectorCache, { ICacheableConnector } from '../ConnectorCache';
import { ICachePolicy } from '../ICachePolicy';
import { ICacheStore } from '../Store/ICacheStore';
import MemoryCacheStore from '../Store/MemoryCacheStore';

class FakeConnector implements ICacheableConnector {

    public calls = 0;

    public policy?: ICachePolicy = { ttl: 60 };

    public fail = false;

    public notFound = false;

    public delayMs = 0;

    public getName(): string {
        return 'fake-connector';
    }

    public getApplicationName(): string {
        return 'fake-app';
    }

    public getCachePolicy(): ICachePolicy | undefined {
        return this.policy;
    }

    public async processAction(dto: ProcessDto): Promise<ProcessDto> {
        this.calls += 1;
        if (this.delayMs) {
            await new Promise((resolve) => {
                setTimeout(resolve, this.delayMs);
            });
        }
        if (this.fail) {
            throw new Error('API down');
        }
        if (this.notFound) {
            dto.setCacheNegative();
        }
        dto.setJsonData({ call: this.calls });
        dto.addHeader('x-custom', `v${this.calls}`);

        return dto;
    }

}

function createDto(body: unknown = { gln: '123' }, user = 'user-a'): ProcessDto {
    const dto = new ProcessDto();
    dto.setJsonData(body);
    dto.addHeader(USER, user);

    return dto;
}

function setNow(ms: number): void {
    jest.spyOn(Date, 'now').mockReturnValue(ms);
}

describe('ConnectorCache', () => {
    let store: MemoryCacheStore;
    let cache: ConnectorCache;
    let connector: FakeConnector;

    beforeEach(() => {
        store = new MemoryCacheStore();
        cache = new ConnectorCache(store, undefined, { lockTimeoutMs: 200, lockPollMs: 5 });
        connector = new FakeConnector();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('without policy calls the connector and adds no cache headers', async () => {
        connector.policy = undefined;
        const dto = await cache.process(connector, createDto());

        expect(connector.calls).toBe(1);
        expect(dto.getHeader(CACHE_HIT)).toBeUndefined();
    });

    it('stores on miss and serves the second call from cache', async () => {
        const first = await cache.process(connector, createDto());

        expect(first.getHeader(CACHE_HIT)).toBe('0');

        const second = await cache.process(connector, createDto());

        expect(connector.calls).toBe(1);
        expect(second.getJsonData()).toEqual({ call: 1 });
        expect(second.getHeader('x-custom')).toBe('v1');
        expect(second.getHeader(CACHE_HIT)).toBe('1');
        expect(second.getHeader(CACHE_AGE)).toBe('0');
    });

    it('shares entries between connectors with the same namespace', async () => {
        connector.policy = { ttl: 60, namespace: 'shared' };
        const other: FakeConnector = Object.assign(new FakeConnector(), { getName: () => 'other-connector' });
        other.policy = { ttl: 60, namespace: 'shared', mode: 'refresh' };
        await cache.process(connector, createDto());
        await cache.process(other, createDto());
        connector.calls = 0;
        const dto = await cache.process(connector, createDto());

        expect(connector.calls).toBe(0);
        expect(dto.getJsonData()).toEqual({ call: 1 });
        expect(other.calls).toBe(1);
    });

    it('separates entries by key, installation and body', async () => {
        await cache.process(connector, createDto({ gln: '1' }));
        await cache.process(connector, createDto({ gln: '2' }));
        await cache.process(connector, createDto({ gln: '1' }, 'user-b'));

        expect(connector.calls).toBe(3);
    });

    it('uses explicit key instead of body hash', async () => {
        connector.policy = { ttl: 60, key: 'same' };
        await cache.process(connector, createDto({ gln: '1' }));
        await cache.process(connector, createDto({ gln: '2' }));

        expect(connector.calls).toBe(1);
    });

    it('calls the connector again after ttl', async () => {
        setNow(1_000_000);
        await cache.process(connector, createDto());
        setNow(1_000_000 + 61_000);
        const dto = await cache.process(connector, createDto());

        expect(connector.calls).toBe(2);
        expect(dto.getHeader(CACHE_HIT)).toBe('0');
    });

    it('serves stale data when the connector fails within staleIfError', async () => {
        connector.policy = { ttl: 60, staleIfError: 600 };
        setNow(1_000_000);
        await cache.process(connector, createDto());
        setNow(1_000_000 + 120_000);
        connector.fail = true;
        const dto = await cache.process(connector, createDto());

        expect(dto.getJsonData()).toEqual({ call: 1 });
        expect(dto.getHeader(CACHE_HIT)).toBe('1');
        expect(dto.getHeader(CACHE_AGE)).toBe('120');
    });

    it('rethrows when stale data is too old', async () => {
        connector.policy = { ttl: 60, staleIfError: 10 };
        setNow(1_000_000);
        await cache.process(connector, createDto());
        setNow(1_000_000 + 120_000);
        connector.fail = true;

        await expect(cache.process(connector, createDto())).rejects.toThrow('API down');
    });

    it('refresh mode always calls the connector and updates the cache', async () => {
        await cache.process(connector, createDto());
        connector.policy = { ttl: 60, mode: 'refresh' };
        await cache.process(connector, createDto());
        connector.policy = { ttl: 60 };
        const dto = await cache.process(connector, createDto());

        expect(connector.calls).toBe(2);
        expect(dto.getJsonData()).toEqual({ call: 2 });
    });

    it('does not store unsuccessful results', async () => {
        const failing: FakeConnector = Object.assign(new FakeConnector(), {
            processAction: async (dto: ProcessDto) => {
                failing.calls += 1;
                return Promise.resolve(dto.setStopProcess(ResultCode.DO_NOT_CONTINUE, 'stop'));
            },
        });
        await cache.process(failing, createDto());
        await cache.process(failing, createDto());

        expect(failing.calls).toBe(2);
    });

    it('does not cache negative results without negativeTtl', async () => {
        connector.notFound = true;
        const dto = await cache.process(connector, createDto());
        await cache.process(connector, createDto());

        expect(connector.calls).toBe(2);
        expect(dto.getHeader(CACHE_NEGATIVE)).toBeUndefined();
    });

    it('caches negative results with negativeTtl', async () => {
        connector.notFound = true;
        connector.policy = { ttl: 3600, negativeTtl: 30 };
        setNow(1_000_000);
        await cache.process(connector, createDto());
        await cache.process(connector, createDto());

        expect(connector.calls).toBe(1);

        setNow(1_000_000 + 31_000);
        await cache.process(connector, createDto());

        expect(connector.calls).toBe(2);
    });

    it('calls the connector only once for concurrent messages with the same key', async () => {
        connector.delayMs = 30;
        const results = await Promise.all([1, 2, 3, 4, 5].map(async () => cache.process(connector, createDto())));

        expect(connector.calls).toBe(1);

        results.forEach((dto) => {
            expect(dto.getJsonData()).toEqual({ call: 1 });
        });
    });

    it('invalidates entries by tag only for the same installation', async () => {
        connector.policy = { ttl: 60, tags: ['firms'] };
        await cache.process(connector, createDto());
        await cache.process(connector, createDto({ gln: '123' }, 'user-b'));

        await cache.invalidate(connector, createDto(), ['firms']);
        await cache.process(connector, createDto());
        await cache.process(connector, createDto({ gln: '123' }, 'user-b'));

        expect(connector.calls).toBe(3);
    });

    it('encrypts stored values on request', async () => {
        const crypt = new CryptManager([new WindWalkerCrypt('ThisIsNotSoSecret')]);
        cache = new ConnectorCache(store, crypt);
        connector.policy = { ttl: 60, encrypt: true, key: 'k' };
        await cache.process(connector, createDto());

        const raw = await store.get('cache:fake-app:user-a:fake-connector:k');

        expect(raw).not.toContain('call');

        const dto = await cache.process(connector, createDto());

        expect(dto.getJsonData()).toEqual({ call: 1 });
        expect(connector.calls).toBe(1);
    });

    it('falls back to the connector when the store is unavailable', async () => {
        const broken: ICacheStore = {
            get: async () => Promise.reject(new Error('down')),
            set: async () => Promise.reject(new Error('down')),
            invalidateTags: async () => Promise.reject(new Error('down')),
            acquireLock: async () => Promise.reject(new Error('down')),
            releaseLock: async () => Promise.reject(new Error('down')),
        };
        cache = new ConnectorCache(broken);
        const dto = await cache.process(connector, createDto());
        await cache.invalidate(connector, createDto(), ['firms']);

        expect(dto.getJsonData()).toEqual({ call: 1 });
        expect(dto.getHeader(RESULT_CODE)).toBeUndefined();
    });
});
