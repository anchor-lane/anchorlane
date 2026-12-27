import { ConfigReader } from '@backstage/config';
import { ScmIntegrations } from '@backstage/integration';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { gitHostKind, openPullRequest } from './pullRequest';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const integrations = ScmIntegrations.fromConfig(new ConfigReader({}));
const open = (url: string, username = 'bot') =>
  openPullRequest({
    url,
    login: { username, password: 'git-token' },
    integrations,
    branch: 'add-users',
    base: 'trunk',
    title: 'Add users',
    body: 'Text',
  });

function answer(url: string, body: object, status = 201) {
  const seen: { body?: any; auth?: string | null } = {};
  server.use(
    http.post(url, async ({ request }) => {
      seen.body = await request.json();
      seen.auth = request.headers.get('authorization');
      return HttpResponse.json(body, { status });
    }),
  );
  return seen;
}

describe('openPullRequest', () => {
  it('knows the hosts', () => {
    expect(gitHostKind('https://github.com/a/b.git', integrations)).toBe(
      'github',
    );
    expect(gitHostKind('https://gitlab.com/a/b', integrations)).toBe('gitlab');
    expect(gitHostKind('https://bitbucket.org/a/b', integrations)).toBe(
      'bitbucket',
    );
    expect(gitHostKind('https://git.acme.test/a/b', integrations)).toBe(
      'other',
    );
  });

  it('GitHub', async () => {
    const seen = answer('https://api.github.com/repos/acme/gitops/pulls', {
      html_url: 'https://github.com/acme/gitops/pull/1',
    });
    expect(await open('https://github.com/acme/gitops.git')).toBe(
      'https://github.com/acme/gitops/pull/1',
    );
    expect(seen).toEqual({
      auth: 'Bearer git-token',
      body: {
        title: 'Add users',
        body: 'Text',
        head: 'add-users',
        base: 'trunk',
      },
    });
  });

  it('GitLab, with groups in the path', async () => {
    const seen = answer(
      'https://gitlab.com/api/v4/projects/acme%2Fsub%2Fgitops/merge_requests',
      { web_url: 'https://gitlab.com/acme/sub/gitops/-/merge_requests/1' },
    );
    expect(await open('https://gitlab.com/acme/sub/gitops.git')).toContain(
      '/merge_requests/1',
    );
    expect(seen.body).toMatchObject({
      source_branch: 'add-users',
      target_branch: 'trunk',
    });
  });

  it('Bitbucket, with a repository token or a personal one', async () => {
    const url =
      'https://api.bitbucket.org/2.0/repositories/acme/gitops/pullrequests';
    const body = {
      links: {
        html: { href: 'https://bitbucket.org/acme/gitops/pull-requests/1' },
      },
    };
    const repo = 'https://bitbucket.org/acme/gitops.git';
    const first = answer(url, body);
    expect(await open(repo, 'x-token-auth')).toContain('/pull-requests/1');
    expect(first.auth).toBe('Bearer git-token');
    expect(first.body.source.branch.name).toBe('add-users');
    const api = answer(url, body);
    await open(repo, 'x-bitbucket-api-token-auth');
    expect(api.auth).toBe('Bearer git-token');
    const second = answer(url, body);
    await open(repo, 'me@acme.test');
    expect(second.auth).toMatch(/^Basic /);
  });

  it('other hosts have no pull request', async () => {
    expect(await open('https://git.acme.test/a/b.git')).toBeUndefined();
  });

  it('reports a refusal without the token or the answer', async () => {
    answer(
      'https://api.github.com/repos/acme/gitops/pulls',
      { message: 'secret detail' },
      403,
    );
    const failed = open('https://github.com/acme/gitops');
    await expect(failed).rejects.toThrow(
      'GitHub did not open the pull request (HTTP 403). The token may lack the right to open one.',
    );
  });
});
