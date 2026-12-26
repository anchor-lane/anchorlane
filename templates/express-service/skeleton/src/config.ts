import { z } from 'zod';

/** Environment variables from the service contract. Invalid values stop the process at startup. */
const Env = z.object({
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  OIDC_ISSUER_URL: z.url().transform((url) => url.replace(/\/+$/, '')),
  OIDC_AUDIENCE: z.string().min(1),
  // "Sign in with Keycloak" on /docs. The chart turns it on in dev only (ADR 0022).
  DOCS_SIGN_IN: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  // Absent when the chart runs with database.enabled=false.
  DATABASE_URL: z.string().min(1).optional(),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = Env.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
