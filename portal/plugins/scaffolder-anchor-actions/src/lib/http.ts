/**
 * Minimal JSON-over-HTTP helper for the Keycloak and Grafana admin APIs.
 *
 * Errors carry the method, the endpoint path (no host, no query string) and the status only:
 * response bodies are never included because admin APIs may echo credentials or tokens.
 */
export class UpstreamHttpError extends Error {
  readonly status: number;

  constructor(system: string, method: string, url: string, status: number) {
    super(`${system} ${method} ${endpointOf(url)} failed with HTTP ${status}`);
    this.name = 'UpstreamHttpError';
    this.status = status;
  }
}

export function endpointOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split('?')[0];
  }
}

export interface RequestOptions {
  method?: string;
  token?: string;
  json?: unknown;
  form?: Record<string, string>;
  /** Statuses returned as `undefined` instead of throwing (e.g. 404 for lookups). */
  allow?: number[];
  signal?: AbortSignal;
}

export interface HttpResponse<T> {
  status: number;
  body: T | undefined;
  headers: Headers;
}

export function createHttpClient(system: string) {
  return async function request<T = unknown>(
    url: string,
    options: RequestOptions = {},
  ): Promise<HttpResponse<T>> {
    const method = options.method ?? 'GET';
    const headers: Record<string, string> = { accept: 'application/json' };
    let body: string | undefined;
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.json);
    } else if (options.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(options.form).toString();
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body,
        signal: options.signal,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `${system} ${method} ${endpointOf(url)} failed: ${reason}`,
      );
    }

    if (!response.ok) {
      if (options.allow?.includes(response.status)) {
        return {
          status: response.status,
          body: undefined,
          headers: response.headers,
        };
      }
      throw new UpstreamHttpError(system, method, url, response.status);
    }
    const text = await response.text();
    return {
      status: response.status,
      body: text ? (JSON.parse(text) as T) : undefined,
      headers: response.headers,
    };
  };
}
