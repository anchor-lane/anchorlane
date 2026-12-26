import {
  EnvEntry,
  looksSecret,
  mustBeSecret,
  PLATFORM_KEYS,
} from '@internal/plugin-anchor-byo-common';

/** The part of the settings that the form keeps. Secret values are never in it. */
export interface EnvValue {
  plain: Record<string, string>;
  secretKeys: string[];
  /** `<team>/<app>/<env>` whose Secret holds the secret settings. */
  storedFor?: string;
  /** Text was entered but not read yet. */
  unread?: boolean;
}

export interface EnvRow extends EnvEntry {
  secret: boolean;
  /** Always a secret; the user cannot change it. */
  locked: boolean;
}

export const toRows = (entries: EnvEntry[]): EnvRow[] =>
  entries
    .filter(e => !PLATFORM_KEYS.includes(e.key))
    .map(e => ({
      ...e,
      secret: looksSecret(e.key, e.value),
      locked: mustBeSecret(e.key, e.value),
    }));

export const leftOut = (entries: EnvEntry[]) =>
  entries.map(e => e.key).filter(k => PLATFORM_KEYS.includes(k));

export function toValue(rows: EnvRow[], storedFor?: string): EnvValue {
  const secretKeys = rows.filter(r => r.secret).map(r => r.key);
  return {
    plain: Object.fromEntries(
      rows.filter(r => !r.secret).map(r => [r.key, r.value]),
    ),
    secretKeys,
    ...(secretKeys.length > 0 && storedFor && { storedFor }),
  };
}

/** Why the page cannot be left yet. */
export function validateEnv(value: EnvValue | undefined): string | undefined {
  if (value?.unread) return 'Press "Read settings" first, or empty the text';
  if (value?.secretKeys?.length && !value.storedFor) {
    return 'Store the secret settings first';
  }
  return undefined;
}
