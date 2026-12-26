import type { IncomingMessage } from 'node:http';
import { pino, stdTimeFunctions, type DestinationStream, type Logger } from 'pino';
import type { Options } from 'pino-http';

const quietPaths = new Set(['/healthz', '/readyz', '/metrics']);

/** JSON lines with level, msg, time (ISO 8601) and trace_id when the request carries one. */
export function createLogger(level: string, destination?: DestinationStream): Logger {
  const options = {
    level,
    messageKey: 'msg',
    timestamp: stdTimeFunctions.isoTime,
    base: undefined,
    formatters: { level: (label: string) => ({ level: label }) },
    redact: ['req.headers.authorization', 'req.headers.cookie'],
  };
  return destination ? pino(options, destination) : pino(options);
}

/** The trace ID from a W3C `traceparent` header (00-<trace id>-<span id>-<flags>). */
export function traceIdOf(req: IncomingMessage): string | undefined {
  const header = req.headers.traceparent;
  if (typeof header !== 'string') return undefined;
  return /^[\da-f]{2}-([\da-f]{32})-[\da-f]{16}-[\da-f]{2}$/.exec(header)?.[1];
}

const withoutQuery = (url: unknown) => (typeof url === 'string' ? url.split('?', 1)[0] : undefined);

/**
 * Request logging: one line per request, trace_id on every line logged for it. Query strings are
 * left out: they can carry secrets, such as the sign-in code on /docs/oauth2-redirect.html, and a
 * redirect repeats them in its Location header.
 */
export function httpLoggerOptions(logger: Logger): Options {
  return {
    logger,
    customProps: (req) => {
      const traceId = traceIdOf(req);
      return traceId ? { trace_id: traceId } : {};
    },
    serializers: {
      req: (req: { url?: unknown; headers?: Record<string, unknown> }) => ({
        ...req,
        url: withoutQuery(req.url),
        query: undefined,
        headers: { ...req.headers, referer: withoutQuery(req.headers?.referer) },
      }),
      res: (res: { headers?: Record<string, unknown> }) => ({
        ...res,
        headers: {
          ...res.headers,
          location: withoutQuery(res.headers?.location),
          'set-cookie': undefined,
        },
      }),
    },
    autoLogging: { ignore: (req) => quietPaths.has(req.url ?? '') },
  };
}
