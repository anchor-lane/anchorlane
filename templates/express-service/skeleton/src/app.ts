import { STATUS_CODES } from 'node:http';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import type { TokenVerifier } from './auth/jwt.js';
import { docsHeaders, swaggerOAuth } from './auth/oauth.js';
import type { Database } from './db.js';
import { HttpError } from './http-error.js';
import { itemsRouter } from './items/router.js';
import { httpLoggerOptions } from './logger.js';
import { httpMetrics, registry } from './metrics.js';
import { openApiDocument } from './openapi.js';

export interface AppDeps {
  db: Pick<Database, 'items' | 'ping'>;
  verifyToken: TokenVerifier;
  logger: Logger;
  /** Turns on "Sign in with Keycloak" on /docs: OIDC_ISSUER_URL and OIDC_AUDIENCE. */
  docsSignIn?: { issuerUrl: string; clientId: string };
}

export function createApp({ db, verifyToken, logger, docsSignIn }: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(httpMetrics);
  app.use(pinoHttp(httpLoggerOptions(logger)));
  app.use(express.json());

  // Probes and metrics (service contract, "Runtime"); unauthenticated.
  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/readyz', async (req, res) => {
    try {
      await db.ping();
      res.json({ status: 'ok' });
    } catch (error) {
      req.log.warn({ err: error }, 'readiness check failed');
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.get('/metrics', async (_req, res) => {
    res.type(registry.contentType).send(await registry.metrics());
  });

  const spec = openApiDocument(docsSignIn?.issuerUrl);
  app.get('/openapi.json', (_req, res) => {
    res.json(spec);
  });
  const docsOptions = docsSignIn && {
    swaggerOptions: { oauth: swaggerOAuth(docsSignIn.clientId) },
  };
  // /docs redirects to /docs/ (static files), so Swagger UI's OAuth2 redirect URL, built from the
  // page path, is /docs/oauth2-redirect.html.
  app.use(
    '/docs',
    docsHeaders,
    swaggerUi.serveFiles(spec, docsOptions),
    swaggerUi.setup(spec, docsOptions),
  );

  app.use(itemsRouter(db.items, verifyToken));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

const notFound: RequestHandler = (req) => {
  throw new HttpError(404, `Cannot ${req.method} ${req.path}`);
};

/** Errors as JSON in the same shape NestJS uses: { statusCode, error, message }. */
const errorHandler: ErrorRequestHandler = (error: unknown, req, res, _next) => {
  const status = statusOf(error);
  if (status >= 500) req.log.error({ err: error }, 'request failed');
  const message =
    error instanceof HttpError || (status < 500 && error instanceof Error)
      ? (error as Error & { details?: unknown }).details ?? error.message
      : 'Internal server error';
  res.status(status).json({ statusCode: status, error: STATUS_CODES[status], message });
};

function statusOf(error: unknown): number {
  if (error instanceof HttpError) return error.status;
  // Errors from body-parser and other http-errors carry a 4xx status.
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 600 ? status : 500;
}
