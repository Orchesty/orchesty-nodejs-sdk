import axios, { AxiosError, AxiosRequestConfig, AxiosResponse } from 'axios';
import OnRepeatException from '../../Exception/OnRepeatException';
import OnStopAndFailException from '../../Exception/OnStopAndFailException';
import logger from '../../Logger/Logger';
import Metrics, { IStartMetrics } from '../../Metrics/Metrics';
import { getCorrelationId, getNodeId, getNodeName, getTopologyId, getUserId } from '../../Utils/Headers';
import { tryJsonParse } from '../../Utils/Json';
import RequestDto from './RequestDto';
import ResponseDto from './ResponseDto';
import { defaultRanges, inRange, IResultRanges, StatusRange } from './ResultCodeRange';

const SENSITIVE_HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key'];

export default class CurlSender {

    public constructor(private readonly metrics: Metrics) {
    }

    /**
     * Default range:
     *
     *     {
     *         success: '<300',
     *         stopAndFail: ['300-408', '409-500'],
     *         repeat: [408, '>=500'],
     *     }
     *
     * When a single range is sent, it's parsed as success states
     * '200-300' - left inclusive
     * [200, 201] - specific codes
     * '>=400' - allowed prefixes '>=', '<=', '>', '<'
     * 200 - single number
     * [200, '>=400'] - mix of different types in array
     */
    public async send<JsonBody = unknown>(
        dto: RequestDto,
        codeRanges: IResultRanges | StatusRange | null = defaultRanges,
        sec = 60,
        hops = 10,
        // eslint-disable-next-line @typescript-eslint/require-await
        logMessageCallback = async (res: AxiosResponse, body: string) => `status: ${res.status}, body: ${body}`,
    ): Promise<ResponseDto<JsonBody>> {
        const startTime = Metrics.getCurrentMetrics();
        try {
            const req = CurlSender.createInitFromDto(dto);
            const response = await axios(dto.getUrl(), req);
            const buffer = await response.data;
            const body = buffer?.toString() ?? '';
            CurlSender.log(dto, req, response, body);
            await this.sendMetrics(dto, startTime, response.status, response.status >= 300 ? body : undefined);

            if (codeRanges) {
                return await this.handleByResultCode(
                    response,
                    body,
                    buffer,
                    codeRanges,
                    logMessageCallback,
                    sec,
                    hops,
                );
            }

            return this.returnResponseDto(body, response, buffer);
        } catch (e) {
            if (e instanceof Error) {
                logger.error(e.message, dto.getDebugInfo());
            }

            if (e instanceof AxiosError) {
                if (e.message.includes('timeout')) {
                    await this.sendMetrics(dto, startTime, 408, 'Timeout error');
                    throw new OnRepeatException(sec, hops, e.message);
                }
            }

            if (!(e instanceof OnStopAndFailException) && !(e instanceof OnRepeatException)) {
                await this.sendMetrics(dto, startTime, 500, 'Unknown error');
            }

            throw e;
        }
    }

    public returnResponseDto<JsonBody>(body: string, response: AxiosResponse, buffer: Buffer): ResponseDto<JsonBody> {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-assignment
        return new ResponseDto(body, response.status, response.headers, buffer, response.statusText);
    }

    public async handleByResultCode<JsonBody = unknown>(
        response: AxiosResponse,
        body: string,
        buffer: Buffer,
        codeRanges: IResultRanges | StatusRange,
        logMessageCallback: (res: AxiosResponse, body: string) => Promise<string>,
        sec?: number,
        hops?: number,
    ): Promise<ResponseDto<JsonBody>> {
        const { status } = response;
        if (!Array.isArray(codeRanges) && typeof codeRanges === 'object') {
            const ranges = codeRanges;
            if (ranges.success && inRange(status, ranges.success)) {
                return this.returnResponseDto(body, response, buffer);
            }
            if (ranges.stopAndFail && inRange(status, ranges.stopAndFail)) {
                throw new OnStopAndFailException(await logMessageCallback(response, body));
            }
            if (ranges.repeat && inRange(status, ranges.repeat)) {
                throw new OnRepeatException(sec, hops, await logMessageCallback(response, body));
            }
        } else if (inRange(status, codeRanges)) {
            return this.returnResponseDto(body, response, buffer);
        }

        if (status < 300) {
            return this.returnResponseDto(body, response, buffer);
        }

        throw new OnRepeatException(sec, hops, await logMessageCallback(response, body));
    }

    private static createInitFromDto(dto: RequestDto): AxiosRequestConfig {
        const req: AxiosRequestConfig = {
            method: dto.getMethod(),
            headers: dto.getHeaders(),
            timeout: dto.getTimeout(),
            responseType: 'arraybuffer',
            validateStatus: () => true,
        };

        if (dto.getBody() !== undefined) {
            req.data = dto.getBody();
        }

        if (dto.getAuth() !== undefined) {
            req.auth = dto.getAuth();
        }

        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        req.validateStatus = function(status: number) {
            return true; // do not validate status in axios
        };

        return req;
    }

    private static maskSensitiveHeaders(headers?: object): object | undefined {
        if (!headers || typeof headers !== 'object') {
            return headers;
        }

        return Object.fromEntries(
            Object.entries(headers).map(([key, value]) => [
                key,
                SENSITIVE_HEADERS.includes(key.toLowerCase()) ? '***' : value,
            ]),
        );
    }

    private static log<T = unknown>(
        requestDto: RequestDto,
        request: AxiosRequestConfig,
        response: AxiosResponse<T>,
        body: string,
    ): void {
        const message = `Method: ${request.method},
       Url: ${request.url},
       Response: 
       Code: ${response.status},
       Reason: ${response.statusText}`;

        const ctx = logger.createCtx(
            requestDto.getDebugInfo(),
            CurlSender.maskSensitiveHeaders(request.headers),
            request.data,
            response.headers,
            tryJsonParse(body) ?? body,
        );

        if (response.status > 300) {
            logger.error(`Request failed. ${message}`, ctx);
        } else {
            logger.info(`Request success. ${message}`, ctx);
        }
    }

    private async sendMetrics(
        dto: RequestDto,
        startTimes: IStartMetrics,
        responseCode: number,
        responseBody?: string,
    ): Promise<void> {
        const info = dto.getDebugInfo();
        const times = Metrics.getTimes(startTimes);
        await this.metrics.sendCurlMetrics(
            times,
            responseCode,
            getUserId(info.getHeaders()),
            getNodeId(info.getHeaders()),
            getNodeName(info.getHeaders()),
            getTopologyId(info.getHeaders()) ?? '',
            info.getCurrentApp(),
            getCorrelationId(info.getHeaders()),
            dto.getUrl(),
            responseBody,
        ).catch(
            (e: unknown) => logger.error(
                (e as { message: string })?.message ?? 'Metrics: unknown error',
                info,
                false,
                e as Error,
            ),
        );
    }

}
