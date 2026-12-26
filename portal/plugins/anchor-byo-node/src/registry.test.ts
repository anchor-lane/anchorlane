import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import {
  checkImage,
  dockerConfig,
  loginFromDockerConfig,
  pullSecretName,
} from './registry';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const login = { username: 'me', password: 'reg-token' };
const basic = `Basic ${Buffer.from('me:reg-token').toString('base64')}`;
const registries = ['ghcr.io/acme'];
const check = (over: object = {}) =>
  checkImage({
    repository: 'ghcr.io/acme/users',
    tag: '1.0.0',
    registries,
    ...over,
  });

const tokenRegistry = (isPrivate: boolean) => [
  http.head('https://ghcr.io/v2/acme/users/manifests/:tag', r => {
    if (r.request.headers.get('authorization') !== 'Bearer pull') {
      return new HttpResponse(null, {
        status: 401,
        headers: {
          'www-authenticate':
            'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="x"',
        },
      });
    }
    return new HttpResponse(null, {
      status: r.params.tag === '1.0.0' ? 200 : 404,
    });
  }),
  http.get('https://ghcr.io/token', ({ request }) => {
    const url = new URL(request.url);
    if (url.searchParams.get('scope') !== 'repository:acme/users:pull') {
      return new HttpResponse(null, { status: 400 });
    }
    return isPrivate && request.headers.get('authorization') !== basic
      ? new HttpResponse(null, { status: 403 })
      : HttpResponse.json({ token: 'pull' });
  }),
];

describe('checkImage', () => {
  it('finds a public image and a private one with a login', async () => {
    server.use(...tokenRegistry(false));
    await expect(check()).resolves.toBeUndefined();
    server.resetHandlers(...tokenRegistry(true));
    await expect(check({ login })).resolves.toBeUndefined();
  });

  it('explains what is wrong, without the token', async () => {
    server.use(...tokenRegistry(true));
    await expect(check()).rejects.toThrow('private or does not exist');
    await expect(
      check({ login: { ...login, password: 'wrong' } }),
    ).rejects.toThrow('login was refused');
    await expect(check({ login, tag: '9' })).rejects.toThrow(
      'ghcr.io/acme/users:9 does not exist',
    );
  });

  it('calls no registry that is not on the list', async () => {
    // onUnhandledRequest: 'error' would turn a call into another message.
    for (const repository of [
      'evil.test/acme/users',
      'ghcr.io/acme-evil/users',
      '169.254.169.254/latest/users',
    ]) {
      await expect(check({ repository })).rejects.toThrow(
        'is not in a registry of this team. Allowed: ghcr.io/acme',
      );
    }
  });

  it('uses the real address of Docker Hub', async () => {
    server.use(
      http.head(
        'https://registry-1.docker.io/v2/acme/users/manifests/1.0.0',
        () => new HttpResponse(null, { status: 200 }),
      ),
    );
    await expect(
      check({
        repository: 'docker.io/acme/users',
        registries: ['docker.io/acme'],
      }),
    ).resolves.toBeUndefined();
  });

  it('sends the login only to a host it knows', async () => {
    const seen: (string | null)[] = [];
    server.use(
      http.head(
        'https://ghcr.io/v2/acme/users/manifests/1.0.0',
        ({ request }) =>
          new HttpResponse(null, {
            status: request.headers.get('authorization') ? 200 : 401,
            headers: {
              'www-authenticate': 'Bearer realm="https://login.test/token"',
            },
          }),
      ),
      http.get('https://login.test/token', ({ request }) => {
        seen.push(request.headers.get('authorization'));
        return HttpResponse.json({ token: 'pull' });
      }),
    );
    await expect(check({ login })).rejects.toThrow(
      'sends logins to login.test, which the portal does not know',
    );
    expect(seen).toEqual([]);
    await check({ login, tokenHosts: { 'ghcr.io': 'login.test' } });
    expect(seen).toEqual([basic]);
  });

  it('reads no endless answer from the login service', async () => {
    server.use(
      ...tokenRegistry(false).slice(0, 1),
      http.get('https://ghcr.io/token', () =>
        HttpResponse.json({ token: 'pull', more: 'x'.repeat(100_000) }),
      ),
    );
    await expect(check({ login })).rejects.toThrow('login was refused');
  });

  it('sends no login to a token address without https', async () => {
    server.use(
      http.head(
        'https://ghcr.io/v2/acme/users/manifests/1.0.0',
        () =>
          new HttpResponse(null, {
            status: 401,
            headers: { 'www-authenticate': 'Bearer realm="http://ghcr.io/t"' },
          }),
      ),
    );
    await expect(check({ login })).rejects.toThrow('login was refused');
  });
});

describe('pull secrets', () => {
  it('writes and reads the Docker format', () => {
    for (const registry of ['ghcr.io/acme', 'docker.io/acme']) {
      const content = dockerConfig(registry, login);
      expect(loginFromDockerConfig(registry, content)).toEqual(login);
    }
    expect(JSON.parse(dockerConfig('ghcr.io/acme', login))).toEqual({
      auths: {
        'ghcr.io': { ...login, auth: basic.replace('Basic ', '') },
      },
    });
    expect(dockerConfig('docker.io/acme', login)).toContain(
      'https://index.docker.io/v1/',
    );
    expect(loginFromDockerConfig('ghcr.io/acme', '{}')).toBeUndefined();
    expect(pullSecretName('ghcr.io/acme')).toMatch(/^registry-[0-9a-f]{10}$/);
  });
});
