import ConnectorCache from '../Cache/ConnectorCache';
import { ICachePolicy } from '../Cache/ICachePolicy';
import ACommonNode from '../Commons/ACommonNode';
import ProcessDto from '../Utils/ProcessDto';
import ACommonConnector from './ACommonConnector';

export default abstract class AConnector extends ACommonConnector implements ACommonNode {

    private connectorCache?: ConnectorCache;

    public abstract processAction(dto: ProcessDto): ProcessDto | Promise<ProcessDto>;

    /**
     * Opt-in cache of the whole `processAction()` result. Return a policy only from read connectors;
     * `undefined` (default) = no cache for this message.
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    public getCachePolicy(dto: ProcessDto): ICachePolicy | undefined {
        return undefined;
    }

    public setConnectorCache(connectorCache: ConnectorCache): this {
        this.connectorCache = connectorCache;

        return this;
    }

    /**
     * Runs `processAction()` through the connector cache when a policy and a cache are present.
     */
    public async processActionWithCache(dto: ProcessDto): Promise<ProcessDto> {
        if (!this.connectorCache) {
            return this.processAction(dto);
        }

        return this.connectorCache.process(this, dto);
    }

    /**
     * Invalidates cached entries of this application and installation by tags. Call it from write
     * connectors after a successful write.
     */
    protected async invalidateCache(dto: ProcessDto, tags: string[]): Promise<void> {
        await this.connectorCache?.invalidate(this, dto, tags);
    }

}
