import { Collection } from 'mongodb';
import { MongoDb } from '../../Storage/Mongo/MongoDb';
import { ICacheStore } from './ICacheStore';

interface ICacheDocument {
    _id: string;
    expireAt: Date;
    value?: string;
    tags?: string[];
}

const DUPLICATE_KEY = 11000;

/**
 * MongoDB store. Expired documents are removed by a TTL index; reads also check `expireAt`
 * because the TTL monitor runs only once a minute.
 */
export default class MongoCacheStore implements ICacheStore {

    private initialized?: Promise<void>;

    public constructor(private readonly mongo: MongoDb, private readonly collectionName = 'connector_cache') {
    }

    public async get(key: string): Promise<string | null> {
        const doc = await (await this.collection()).findOne({ _id: key, expireAt: { $gt: new Date() } });

        return doc?.value ?? null;
    }

    public async set(key: string, value: string, expiresInSeconds: number, tags: string[]): Promise<void> {
        await (await this.collection()).updateOne(
            { _id: key },
            { $set: { value, tags, expireAt: new Date(Date.now() + (expiresInSeconds * 1000)) } },
            { upsert: true },
        );
    }

    public async invalidateTags(tags: string[]): Promise<void> {
        await (await this.collection()).deleteMany({ tags: { $in: tags } });
    }

    public async acquireLock(key: string, expiresInMs: number): Promise<boolean> {
        const collection = await this.collection();
        await collection.deleteOne({ _id: key, expireAt: { $lte: new Date() } });
        try {
            await collection.insertOne({ _id: key, expireAt: new Date(Date.now() + expiresInMs) });
            return true;
        } catch (e) {
            if ((e as { code?: number }).code === DUPLICATE_KEY) {
                return false;
            }
            throw e;
        }
    }

    public async releaseLock(key: string): Promise<void> {
        await (await this.collection()).deleteOne({ _id: key });
    }

    private async collection(): Promise<Collection<ICacheDocument>> {
        const collection = this.mongo.getCollection(this.collectionName) as unknown as Collection<ICacheDocument>;
        this.initialized ??= (async () => {
            await this.mongo.connect();
            await collection.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }, {});
            await collection.createIndex({ tags: 1 }, {}, {});
        })();
        await this.initialized;

        return collection;
    }

}
