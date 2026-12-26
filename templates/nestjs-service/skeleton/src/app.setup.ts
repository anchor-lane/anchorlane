import { StandardSchemaValidationPipe, type INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
import { authorizationCodeFlow, docsHeaders, swaggerOAuth } from './auth/oauth.js';
import { CONFIG } from './config.module.js';
import type { Config } from './config.js';
import { httpMetrics } from './metrics.js';
import { service } from './service.js';

/**
 * Sends /docs to /docs/. Swagger UI builds its OAuth2 redirect URL from the page path, and only
 * with the slash is it /docs/oauth2-redirect.html, which the Keycloak client allows.
 */
function docsTrailingSlash(req: Request, res: Response, next: NextFunction): void {
  const [path, ...query] = req.originalUrl.split('?');
  if (path !== req.baseUrl) return next();
  res.redirect(301, [`${req.baseUrl}/`, ...query].join('?'));
}

/** Offers "Sign in with Keycloak" next to the bearer token on every operation that takes one. */
function addSignIn(document: OpenAPIObject, issuerUrl: string): void {
  document.components ??= {};
  document.components.securitySchemes = {
    ...document.components.securitySchemes,
    oauth2: { type: 'oauth2', flows: { authorizationCode: authorizationCodeFlow(issuerUrl) } },
  };
  for (const { get, post, put, patch, delete: del } of Object.values(document.paths)) {
    for (const operation of [get, post, put, patch, del]) {
      if (operation?.security?.some((scheme) => 'bearer' in scheme)) {
        operation.security.push({ oauth2: [] });
      }
    }
  }
}

/** HTTP setup shared by main.ts and the tests: metrics, validation, OpenAPI. */
export function configureApp(app: INestApplication): void {
  const { DOCS_SIGN_IN, OIDC_ISSUER_URL, OIDC_AUDIENCE } = app.get<Config>(CONFIG);
  app.use(httpMetrics);
  app.useGlobalPipes(new StandardSchemaValidationPipe());

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle(service.name)
      .setDescription(service.description)
      .setVersion(service.version)
      .addBearerAuth()
      .build(),
  );
  if (DOCS_SIGN_IN) addSignIn(document, OIDC_ISSUER_URL);
  app.use('/docs', docsHeaders, docsTrailingSlash);
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'openapi.json',
    swaggerOptions: DOCS_SIGN_IN ? { initOAuth: swaggerOAuth(OIDC_AUDIENCE) } : undefined,
  });
}
