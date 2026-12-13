import { createHash } from 'crypto';
import CryptManager from '../Crypt/CryptManager';
import logger from '../Logger/Logger';
import { CACHE_AGE, CACHE_HIT, CACHE_NEGATIVE, IHttpHeaders, RESULT_CODE } from '../Utils/Headers';
import ProcessDto from '../Utils/ProcessDto';
import { ICachePolicy } from './ICachePolicy';
import { ICacheStore } from './Store/ICacheStore';

export interface ICacheableConnector {
    getName(): string;
    getApplicationName(): string;
    getCachePolicy(dto: ProcessDto): ICachePolicy | undefined;
    processAction(dto: ProcessDto): Promise<ProcessDto> | ProcessDto;
}

export interface IConnectorCacheOptions {
    /** How long a refresh lock is held at most. */
    lockTimeoutMs?: number;
    /** Poll interval of a message waiting for another one's refresh. */
    lockPollMs?: number;
}

interface ICacheEntry {
    data: string;
    headers: IHttpHeaders;
    storedAt: number;
    negative?: boolean;
}

const IGNORED_HEADERS = [CACHE_HIT, CACHE_AGE, CACHE_NEGATIVE];

async function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

/**
 * Wraps a connector's `processAction()` with the cache policy it declares.
 * Store failures never fail the process: they are logged and the connector is called directly.
 */
export default class ConnectorCache {

    private readonly lockTimeoutMs: number;

    private readonly lockPollMs: number;

    public constructor(
        private readonly store: ICacheStore,
        private readonly cryptManager?: CryptManager,
        options: IConnectorCacheOptions = {},
    ) {
        this.lockTimeoutMs = options.lockTimeoutMs ?? 10000;
        this.lockPollMs = options.lockPollMs ?? 50;
    }

    public static buildTag(connector: Pick<ICacheableConnector, 'getApplicationName'>, dto: ProcessDto, tag: string): string {
        return `${connector.getApplicationName()}:${dto.getUser() ?? ''}:${tag}`;
    }

    public async invalidate(
        connector: Pick<ICacheableConnector, 'getApplicationName'>,
        dto: ProcessDto,
        tags: string[],
    ): Promise<void> {
        await this.safe(
            async () => this.store.invalidateTags(tags.map((tag) => ConnectorCache.buildTag(connector, dto, tag))),
            undefined,
            dto,
        );
    }

    public async process(connector: ICacheableConnector, dto: ProcessDto): Promise<ProcessDto> {
        const policy = connector.getCachePolicy(dto);
        if (!policy) {
            return connector.processAction(dto);
        }

        const key = this.buildKey(connector, dto, policy);
        const lockKey = `${key}:lock`;
        const staleIfError = policy.staleIfError ?? 0;
        const entry = policy.mode === 'refresh' ? null : await this.read(key, dto);

        if (entry && this.age(entry) < this.freshFor(entry, policy)) {
            return this.apply(dto, entry);
        }

        let locked = await this.safe(async () => this.store.acquireLock(lockKey, this.lockTimeoutMs), true, dto);
        if (!locked) {
            if (entry && this.age(entry) < policy.ttl + staleIfError) {
                return this.apply(dto, entry);
            }
            const fresh = await this.waitForRefresh(key, dto, policy);
            if (fresh) {
                return this.apply(dto, fresh);
            }
            locked = await this.safe(async () => this.store.acquireLock(lockKey, this.lockTimeoutMs), true, dto);
        }

        const inputHeaders = { ...dto.getHeaders() };
        try {
            const result = await connector.processAction(dto);
            await this.storeResult(key, result, inputHeaders, policy, connector);

            return this.markMiss(result);
        } catch (e) {
            if (entry && this.age(entry) < policy.ttl + staleIfError) {
                logger.warn(`Connector [${connector.getName()}] failed, serving stale cache: ${(e as Error).message}`, dto);
                dto.setHeaders(inputHeaders);
                return this.apply(dto, entry);
            }
            throw e;
        } finally {
            if (locked) {
                await this.safe(async () => this.store.releaseLock(lockKey), undefined, dto);
            }
        }
    }

    private buildKey(connector: ICacheableConnector, dto: ProcessDto, policy: ICachePolicy): string {
        const key = policy.key ?? createHash('sha256').update(dto.getData()).digest('hex');

        return `cache:${connector.getApplicationName()}:${dto.getUser() ?? ''}:${policy.namespace ?? connector.getName()}:${key}`;
    }

    private freshFor(entry: ICacheEntry, policy: ICachePolicy): number {
        return entry.negative ? policy.negativeTtl ?? 0 : policy.ttl;
    }

    private age(entry: ICacheEntry): number {
        return (Date.now() - entry.storedAt) / 1000;
    }

    private async read(key: string, dto: ProcessDto): Promise<ICacheEntry | null> {
        const raw = await this.safe(async () => this.store.get(key), null, dto);
        if (!raw) {
            return null;
        }
        try {
            const decoded = raw.startsWith('{') ? raw : this.cryptManager?.decrypt(raw);
            return (typeof decoded === 'string' ? JSON.parse(decoded) : decoded) as ICacheEntry;
        } catch (e) {
            logger.warn(`Cache entry [${key}] could not be read: ${(e as Error).message}`, dto);
            return null;
        }
    }

    private async waitForRefresh(key: string, dto: ProcessDto, policy: ICachePolicy): Promise<ICacheEntry | null> {
        const deadline = Date.now() + this.lockTimeoutMs;
        while (Date.now() < deadline) {
            // eslint-disable-next-line no-await-in-loop
            await sleep(this.lockPollMs);
            // eslint-disable-next-line no-await-in-loop
            const entry = await this.read(key, dto);
            if (entry && this.age(entry) < this.freshFor(entry, policy)) {
                return entry;
            }
        }

        return null;
    }

    private async storeResult(
        key: string,
        result: ProcessDto,
        inputHeaders: IHttpHeaders,
        policy: ICachePolicy,
        connector: ICacheableConnector,
    ): Promise<void> {
        const negative = result.getHeader(CACHE_NEGATIVE) === '1';
        result.removeHeader(CACHE_NEGATIVE);
        if (result.getHeader(RESULT_CODE, '0') !== '0') {
            return;
        }
        const freshFor = negative ? policy.negativeTtl ?? 0 : policy.ttl;
        if (freshFor <= 0) {
            return;
        }

        const headers: IHttpHeaders = {};
        Object.entries(result.getHeaders()).forEach(([name, value]) => {
            if (!IGNORED_HEADERS.includes(name) && inputHeaders[name] !== value) {
                headers[name] = value;
            }
        });
        const entry: ICacheEntry = { data: result.getData(), headers, storedAt: Date.now(), negative };
        let value = JSON.stringify(entry);
        if (policy.encrypt) {
            if (!this.cryptManager) {
                throw new Error('Cache encryption requires CryptManager.');
            }
            value = this.cryptManager.encrypt(value);
        }
        const expiresIn = Math.ceil(freshFor + (negative ? 0 : policy.staleIfError ?? 0));
        await this.safe(async () => this.store.set(
            key,
            value,
            expiresIn,
            (policy.tags ?? []).map((tag) => ConnectorCache.buildTag(connector, result, tag)),
        ), undefined, result);
    }

    private apply(dto: ProcessDto, entry: ICacheEntry): ProcessDto {
        dto.setData(entry.data);
        Object.entries(entry.headers).forEach(([name, value]) => {
            if (value !== undefined) {
                dto.addHeader(name, String(value));
            }
        });
        dto.addHeader(CACHE_HIT, '1');
        dto.addHeader(CACHE_AGE, String(Math.floor(this.age(entry))));

        return dto;
    }

    private markMiss(dto: ProcessDto): ProcessDto {
        dto.addHeader(CACHE_HIT, '0');
        dto.addHeader(CACHE_AGE, '0');

        return dto;
    }

    private async safe<T>(fn: () => Promise<T>, fallback: T, dto: ProcessDto): Promise<T> {
        try {
            return await fn();
        } catch (e) {
            logger.warn(`Connector cache store is unavailable: ${(e as Error).message}`, dto);
            return fallback;
        }
    }

}
