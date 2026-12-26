import { z } from 'zod';
import { authorizationCodeFlow } from './auth/oauth.js';
import { Item, ItemInput } from './items/schema.js';
import { service } from './service.js';

/** JSON Schema (2020-12, as OpenAPI 3.1 uses) for the zod schemas given an `id` with .meta(). */
function componentSchemas(...schemas: z.ZodType[]): Record<string, unknown> {
  const registry = z.registry<{ id: string }>();
  for (const schema of schemas) {
    const id = z.globalRegistry.get(schema)?.id;
    if (id) registry.add(schema, { id });
  }
  const { schemas: generated } = z.toJSONSchema(registry, {
    uri: (id) => `#/components/schemas/${id}`,
  });
  return Object.fromEntries(
    Object.entries(generated).map(([id, { $schema: _dialect, $id: _id, ...rest }]) => [id, rest]),
  );
}

const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` });
const json = (schema: object) => ({ 'application/json': { schema } });
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
const authErrors = {
  401: { description: 'Missing or invalid token' },
  403: { description: 'Token lacks the required role' },
};
const notFound = { 404: { description: 'Not found' } };
const body = { required: true, content: json(ref('ItemInput')) };

/**
 * The OpenAPI document served at /openapi.json. Keep it in step with src/items/router.ts.
 * `signInIssuer` adds the OAuth2 scheme for "Sign in with Keycloak" on /docs.
 */
export function openApiDocument(signInIssuer?: string) {
  return {
    openapi: '3.1.0',
    info: { title: service.name, description: service.description, version: service.version },
    tags: [{ name: 'items' }],
    paths: {
      '/items': {
        get: {
          operationId: 'listItems',
          tags: ['items'],
          responses: {
            200: { description: 'Items, oldest first', content: json({ type: 'array', items: ref('Item') }) },
            ...authErrors,
          },
        },
        post: {
          operationId: 'createItem',
          tags: ['items'],
          requestBody: body,
          responses: {
            201: { description: 'Created', content: json(ref('Item')) },
            400: { description: 'Invalid body' },
            ...authErrors,
          },
        },
      },
      '/items/{id}': {
        parameters: [idParam],
        get: {
          operationId: 'getItem',
          tags: ['items'],
          responses: { 200: { description: 'The item', content: json(ref('Item')) }, ...authErrors, ...notFound },
        },
        put: {
          operationId: 'updateItem',
          tags: ['items'],
          requestBody: body,
          responses: {
            200: { description: 'Updated', content: json(ref('Item')) },
            400: { description: 'Invalid body' },
            ...authErrors,
            ...notFound,
          },
        },
        delete: {
          operationId: 'deleteItem',
          tags: ['items'],
          responses: { 204: { description: 'Deleted' }, ...authErrors, ...notFound },
        },
      },
    },
    security: [{ bearer: [] }, ...(signInIssuer ? [{ oauth2: [] }] : [])],
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        ...(signInIssuer && {
          oauth2: {
            type: 'oauth2',
            flows: { authorizationCode: authorizationCodeFlow(signInIssuer) },
          },
        }),
      },
      schemas: componentSchemas(Item, ItemInput),
    },
  };
}
