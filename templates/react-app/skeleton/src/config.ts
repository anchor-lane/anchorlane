/**
 * Runtime configuration, fetched from /config.json before the app renders. The file comes from
 * the Helm chart (a ConfigMap per environment), so the same image runs in every environment.
 * In `pnpm dev` it is public/config.json.
 */
export interface AppConfig {
  oidc: {
    /** Keycloak realm URL, e.g. https://keycloak.anchor.localtest.me/realms/anchor */
    issuerUrl: string;
    /** Public Keycloak client the browser logs in with (the app name). */
    clientId: string;
  };
  /** Origin of the backend service the app calls; empty when there is none. */
  apiBaseUrl: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function httpsUrl(value: unknown, field: string, allowEmpty = false): string {
  if (allowEmpty && (value === undefined || value === '')) return '';
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${field} must be a URL`);
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') {
    throw new Error(`${field} must use https`);
  }
  return value.replace(/\/+$/, '');
}

/** Checks the shape of config.json; throws an Error naming the first bad field. */
export function parseConfig(value: unknown): AppConfig {
  if (!isRecord(value) || !isRecord(value.oidc)) {
    throw new Error('oidc must be an object');
  }
  const { clientId } = value.oidc;
  if (typeof clientId !== 'string' || clientId === '') {
    throw new Error('oidc.clientId must be a non-empty string');
  }
  return {
    oidc: { issuerUrl: httpsUrl(value.oidc.issuerUrl, 'oidc.issuerUrl'), clientId },
    apiBaseUrl: httpsUrl(value.apiBaseUrl, 'apiBaseUrl', true),
  };
}

export async function loadConfig(fetchImpl: typeof fetch = fetch): Promise<AppConfig> {
  const response = await fetchImpl('/config.json', { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`GET /config.json failed with HTTP ${response.status}`);
  }
  try {
    return parseConfig(await response.json());
  } catch (error) {
    throw new Error(`Invalid /config.json: ${(error as Error).message}`, { cause: error });
  }
}
