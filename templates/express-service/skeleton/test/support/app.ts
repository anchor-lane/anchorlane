import { createApp } from '../../src/app.js';
import { createTokenVerifier } from '../../src/auth/jwt.js';
import { createLogger } from '../../src/logger.js';
import { createMemoryDatabase } from './memory-store.js';
import { audience, createTestIssuer, issuerUrl } from './tokens.js';

/** The real application with an in-memory database and a local token issuer. */
export async function createTestApp({ docsSignIn = false, logger = createLogger('silent') } = {}) {
  const issuer = await createTestIssuer();
  const db = createMemoryDatabase();
  const server = createApp({
    db,
    logger,
    docsSignIn: docsSignIn ? { issuerUrl, clientId: audience } : undefined,
    verifyToken: createTokenVerifier({ issuerUrl, audience, keys: issuer.keys }),
  });
  return { server, db, issuer };
}
