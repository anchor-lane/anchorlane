import { spawn } from 'child_process';
import http from 'http';
import { AddressInfo } from 'net';
import path from 'path';
import { startGitServer } from './gitServer.testutil';

jest.setTimeout(30_000);

// The script that teams copy into their pipelines, against a real Git server.
const SCRIPT = path.resolve(
  __dirname,
  '../../../../examples/pipelines/update-image.sh',
);
const TOKEN = 'canary"\\token';
const VALUES = `# Settings
kind: service
other:
  tag: untouched
image:
  # who and what
  repository: ghcr.io/acme/users
  tag: 0.9.0 # pinned by Ann
port: 3000
env:
  tag: untouched
`;
const file = 'dev/users/values.yaml';

describe('update-image.sh', () => {
  let git: Awaited<ReturnType<typeof startGitServer>>;
  let api: http.Server;
  let status = 201;
  const requests: { url?: string; authorization?: string; body: any }[] = [];

  beforeEach(async () => {
    status = 201;
    requests.length = 0;
    git = await startGitServer({ username: 'bot', password: TOKEN });
    git.commit({ [file]: VALUES });
    api = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      requests.push({
        url: req.url,
        authorization: req.headers.authorization,
        body: JSON.parse(body),
      });
      res.writeHead(status).end('{}');
    });
    await new Promise<void>(resolve => {
      api.listen(0, '127.0.0.1', resolve);
    });
  });
  afterEach(async () => {
    await git.close();
    await new Promise(resolve => {
      api.close(resolve);
    });
  });

  const run = (env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      const child = spawn('sh', [SCRIPT], {
        env: {
          PATH: process.env.PATH,
          HOME: '/nonexistent',
          GITOPS_REPO: git.url,
          GITOPS_TOKEN: TOKEN,
          GITOPS_USERNAME: 'bot',
          APP: 'users',
          VERSION: '1.0.0',
          ...env,
        },
      });
      let output = '';
      child.stdout.on('data', d => (output += d));
      child.stderr.on('data', d => (output += d));
      child.on('close', code => {
        // No test may see the token in the output.
        if (output.includes('canary')) reject(new Error('The token leaked'));
        else resolve({ code, output });
      });
    });
  const branches = () =>
    git.git('branch', '--format=%(refname:short)').split('\n');
  const branch = 'update-users-dev-1.0.0';
  const address = () =>
    `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  it('changes only the version, and does so once', async () => {
    expect(await run()).toEqual({
      code: 0,
      output: expect.stringContaining(`Pushed the branch ${branch}`),
    });
    expect(
      git
        .git('diff', '-U0', 'trunk', branch)
        .split('\n')
        .filter(l => /^[+-](?![+-])/.test(l)),
    ).toEqual([
      '-  tag: 0.9.0 # pinned by Ann',
      '+  tag: "1.0.0" # pinned by Ann',
    ]);
    expect((await run()).output).toContain('already proposed');
    git.commit({ [file]: VALUES.replace('0.9.0', "'1.0.0'") });
    expect((await run()).output).toContain('already has version 1.0.0');
    expect(requests).toEqual([]);
  });

  it.each([
    [
      'github',
      '/repos/team/gitops/pulls',
      { head: branch, base: 'trunk', body: expect.any(String) },
    ],
    [
      'gitlab',
      '/projects/team%2Fgitops/merge_requests',
      {
        source_branch: branch,
        target_branch: 'trunk',
        description: expect.any(String),
        remove_source_branch: true,
      },
    ],
    [
      'bitbucket',
      '/repositories/team/gitops/pullrequests',
      {
        source: { branch: { name: branch } },
        destination: { branch: { name: 'trunk' } },
        description: expect.any(String),
        close_source_branch: true,
      },
    ],
  ])('opens a pull request on %s', async (kind, url, body) => {
    const result = await run({ GITOPS_HOST: kind, GITOPS_API: address() });
    expect(result).toEqual({
      code: 0,
      output: expect.stringContaining('Opened a pull request'),
    });
    expect(requests).toEqual([
      {
        url,
        authorization: `Bearer ${TOKEN}`,
        body: { title: 'Update users to 1.0.0 in dev', ...body },
      },
    ]);
    expect(branches()).toContain(branch);
  });

  it('removes the branch when the host refuses the pull request', async () => {
    status = 403;
    const result = await run({ GITOPS_HOST: 'github', GITOPS_API: address() });
    expect(result.code).toBe(1);
    expect(result.output).toContain('HTTP 403');
    expect(branches()).toEqual(['trunk']);
  });

  it('refuses what it cannot do safely', async () => {
    git.commit({
      'dev/inline/values.yaml': 'image: { repository: a/b, tag: 1.0.1 }\n',
      'dev/digest/values.yaml':
        'image:\n  repository: a/b\n  tag: 0.9.0\n  digest: sha256:00\n',
    });
    git.commit({}, ['dev/linked', 'users']);
    const cases: [Record<string, string>, string][] = [
      [{ APP: '../users' }, 'APP is not a valid name'],
      [{ APP: 'nobody' }, 'does not exist'],
      [{ APP: 'inline' }, 'no image.tag on a line of its own'],
      [{ APP: 'digest' }, 'pins image.digest'],
      [{ VERSION: 'latest' }, 'must be fixed'],
      [{ VERSION: '1.0.0"' }, 'not a valid image tag'],
      [{ VERSION: '1.0.0\nx' }, 'line break'],
      [{ APP_ENV: 'test' }, 'dev or prod'],
      [{ GITOPS_REPO: 'https://bot:x@git.test/a/b' }, 'without a login'],
      [{ GITOPS_REPO: 'http://git.test/a/b' }, 'https address'],
      [{ GITOPS_TOKEN: 'canary-wrong' }, 'cannot read the GitOps repository'],
      [{ GITOPS_HOST: 'gitea' }, 'GITOPS_HOST must be'],
      [
        { GITOPS_HOST: 'github', GITOPS_API: 'http://git.test' },
        'GITOPS_API must be an https address',
      ],
      [{ APP: 'linked' }, 'does not exist'],
    ];
    for (const [env, message] of cases) {
      const result = await run(env);
      expect(result.output).toContain(message);
      expect(result.code).not.toBe(0);
    }
    expect(branches()).toEqual(['trunk']);
  });
});
