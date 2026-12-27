import type {
  GitHttpRequest,
  GitHttpResponse,
  HttpClient,
} from 'isomorphic-git';
import { checkPack, PACK_LIMITS, RepositoryRefusedError } from './packLimits';

async function collect(body?: AsyncIterableIterator<Uint8Array>) {
  if (!body) return undefined;
  const parts: Uint8Array[] = [];
  for await (const part of body) parts.push(part);
  return Buffer.concat(parts);
}

/**
 * HTTP for isomorphic-git. Unlike the one it comes with, it has limits for time and size, and
 * it follows no redirect: that would take the login to another address.
 */
export const gitHttpWith = (limits: typeof PACK_LIMITS): HttpClient => ({
  async request(req: GitHttpRequest): Promise<GitHttpResponse> {
    const { url, method = 'GET', headers = {} } = req;
    const body = await collect(req.body);
    const response = await fetch(url, {
      method,
      headers,
      body: body as BodyInit | undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        'The Git host redirects this address. Put the final repository URL in the team file.',
      );
    }
    async function* read(): AsyncIterableIterator<Uint8Array> {
      const chunks: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of (response.body ??
        []) as AsyncIterable<Uint8Array>) {
        total += chunk.byteLength;
        if (total > limits.downloadBytes) {
          throw new RepositoryRefusedError('it is too large');
        }
        chunks.push(chunk);
      }
      const answer = Buffer.concat(chunks);
      await checkPack(answer, limits);
      yield answer;
    }
    return {
      url,
      method,
      headers: Object.fromEntries(response.headers.entries()),
      body: read(),
      statusCode: response.status,
      statusMessage: response.statusText,
    };
  },
});

export const gitHttp = gitHttpWith(PACK_LIMITS);
/** For the platform's own repository, which holds more than settings. */
export const platformGitHttp = gitHttpWith({
  ...PACK_LIMITS,
  downloadBytes: 60 * 1024 * 1024,
  unpackedBytes: 200 * 1024 * 1024,
  objectBytes: 30 * 1024 * 1024,
  deltaSteps: 2_000_000,
});
