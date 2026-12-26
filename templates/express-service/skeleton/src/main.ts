import { createApp } from './app.js';
import { createTokenVerifier } from './auth/jwt.js';
import { loadConfig } from './config.js';
import { connectDatabase } from './db.js';
import { createLogger } from './logger.js';

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);
const db = connectDatabase(config.DATABASE_URL);

const app = createApp({
  db,
  logger,
  docsSignIn: config.DOCS_SIGN_IN
    ? { issuerUrl: config.OIDC_ISSUER_URL, clientId: config.OIDC_AUDIENCE }
    : undefined,
  verifyToken: createTokenVerifier({
    issuerUrl: config.OIDC_ISSUER_URL,
    audience: config.OIDC_AUDIENCE,
  }),
});

const server = app.listen(config.PORT, (error) => {
  if (error) throw error;
  logger.info({ port: config.PORT }, 'listening');
});

function shutdown(signal: NodeJS.Signals) {
  logger.info({ signal }, 'shutting down');
  server.close(() => {
    void db.close().finally(() => process.exit(0));
  });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
