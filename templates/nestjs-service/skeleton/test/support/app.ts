import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CONFIG } from '../../src/config.module.js';
import { loadConfig } from '../../src/config.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { createTokenVerifier } from '../../src/auth/jwt.js';
import { TOKEN_VERIFIER } from '../../src/auth/roles.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { createFakePrisma } from './fake-prisma.js';
import { audience, createTestIssuer, issuerUrl } from './tokens.js';

/** The real application with an in-memory database and a local token issuer. */
export async function createTestApp({ docsSignIn = false } = {}) {
  const issuer = await createTestIssuer();
  const prisma = createFakePrisma();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CONFIG)
    .useValue({ ...loadConfig(), DOCS_SIGN_IN: docsSignIn })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .overrideProvider(TOKEN_VERIFIER)
    .useValue(createTokenVerifier({ issuerUrl, audience, keys: issuer.keys }))
    .compile();

  const app: INestApplication = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.init();
  return { app, server: app.getHttpServer() as never, prisma, issuer };
}
