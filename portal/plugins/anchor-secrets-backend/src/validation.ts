import { InputError } from '@backstage/errors';
import { z } from 'zod';
import { Env, SecretTarget } from './types';

const DNS_1123_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DEFAULT_TEAM_PATTERN = '^[a-z][a-z0-9-]{1,40}$';

export interface Limits {
  maxKeys: number;
  maxBytes: number;
  maxKeyLength: number;
  teamPattern: RegExp;
}

export const DEFAULT_LIMITS: Limits = {
  maxKeys: 50,
  maxBytes: 64 * 1024,
  maxKeyLength: 128,
  teamPattern: new RegExp(DEFAULT_TEAM_PATTERN),
};

export function parseTarget(
  team: string,
  name: string,
  env: unknown,
  limits: Limits,
): SecretTarget {
  const envName = env === undefined ? 'dev' : env;
  if (envName !== 'dev' && envName !== 'prod') {
    throw new InputError('Query parameter env must be dev or prod');
  }
  if (team.startsWith('byo-') || team.includes('--')) {
    throw new InputError('Invalid team name');
  }
  if (
    team.length > 40 ||
    !DNS_1123_LABEL.test(team) ||
    !limits.teamPattern.test(team)
  ) {
    throw new InputError('Invalid team name');
  }
  if (name.length > 63 || !DNS_1123_LABEL.test(name)) {
    throw new InputError(
      'Invalid secret name: use lowercase letters, digits and -',
    );
  }
  return {
    team,
    name,
    env: envName as Env,
    namespace: `byo-${team}-${envName}`,
  };
}

/**
 * Body schema. Error messages never include the offending value, because zod issue messages
 * for custom checks are written here and the default "received" text is not used.
 */
export function bodySchema(limits: Limits) {
  return z
    .object({
      values: z.record(
        z
          .string()
          .max(limits.maxKeyLength)
          .regex(ENV_KEY, 'Key names must look like environment variables'),
        z.string().max(limits.maxBytes),
      ),
    })
    .strict()
    .superRefine(({ values }, ctx) => {
      const keys = Object.keys(values);
      if (keys.length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'values must have at least one key',
        });
      }
      if (keys.length > limits.maxKeys) {
        ctx.addIssue({
          code: 'custom',
          message: `values may have at most ${limits.maxKeys} keys`,
        });
      }
      const bytes = Object.values(values).reduce(
        (sum, v) => sum + Buffer.byteLength(v, 'utf8'),
        0,
      );
      if (bytes > limits.maxBytes) {
        ctx.addIssue({
          code: 'custom',
          message: `values may total at most ${limits.maxBytes} bytes`,
        });
      }
    });
}

/** Safe description of a zod failure: paths and fixed messages only, never inputs. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map(
      i =>
        `${
          i.path.length
            ? `${String(i.path[0])}${i.path.length > 1 ? '.<key>' : ''}: `
            : ''
        }${i.message}`,
    )
    .join('; ');
}
