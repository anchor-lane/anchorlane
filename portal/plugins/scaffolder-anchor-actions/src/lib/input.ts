import { InputError } from '@backstage/errors';
import { z } from 'zod/v3';

/** Service name rule shared with the templates (DNS-1123 label, 3 to 40 characters). */
export const SERVICE_NAME_PATTERN = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
/** Team (Keycloak group, namespace prefix): DNS-1123 label short enough for `<team>-prod`. */
export const TEAM_PATTERN = /^[a-z0-9]([a-z0-9-]{0,56}[a-z0-9])?$/;

export type ZodImpl = typeof z;
export type InputShape = Record<string, (zImpl: ZodImpl) => z.ZodTypeAny>;
export type ParsedInput<T extends InputShape> = {
  [K in keyof T]: z.output<ReturnType<T[K]>>;
};

export const serviceName = (zImpl: ZodImpl) =>
  zImpl
    .string()
    .regex(
      SERVICE_NAME_PATTERN,
      'must be lowercase kebab-case, 3 to 40 characters, starting with a letter',
    )
    .describe(
      'Service name: lowercase kebab-case, 3 to 40 characters (^[a-z][a-z0-9-]{1,38}[a-z0-9]$)',
    );

export const teamName = (zImpl: ZodImpl) =>
  zImpl
    .string()
    .regex(TEAM_PATTERN, 'must be a lowercase DNS label, at most 58 characters')
    .describe(
      'Owning team: the Group entity name, which is also the Keycloak group and namespace prefix',
    );

/**
 * Validates an action's input with the same zod shapes it declares in `schema.input`.
 * The scaffolder checks inputs against the generated JSON schema before calling the handler;
 * this repeats the check (and applies zod defaults) so the handler never trusts raw input.
 */
export function parseInput<T extends InputShape>(
  shape: T,
  input: unknown,
): ParsedInput<T> {
  const schema = z.object(
    Object.fromEntries(
      Object.entries(shape).map(([key, build]) => [key, build(z)]),
    ),
  );
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues
      .map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      .join('; ');
    throw new InputError(`Invalid input: ${issues}`);
  }
  return result.data as ParsedInput<T>;
}
