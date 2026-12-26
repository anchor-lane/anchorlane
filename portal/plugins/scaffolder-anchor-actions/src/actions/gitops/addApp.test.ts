import { registerMswTestHooks } from '@backstage/backend-test-utils';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import YAML from 'yaml';
import {
  config,
  mockContext,
  recordRequests,
  writes,
} from '../../__testUtils__';
import { createGitopsAddAppAction } from './addApp';

const API = 'https://api.github.com';
const REPO = '/repos/anchor-lane/gitops';
const GH_TOKEN = 'ghs_installation-token-value';

const baseConfig = {
  integrations: { github: [{ host: 'github.com', token: GH_TOKEN }] },
  anchor: {
    keycloak: {
      baseUrl: 'https://keycloak.anchor.localtest.me',
      realm: 'anchor',
    },
    gitops: {
      repoUrl: 'github.com?owner=anchor-lane&repo=gitops',
      defaultBranch: 'main',
    },
  },
};

const input = {
  name: 'orders-api',
  team: 'team-orders',
  repoUrl: 'github.com?owner=anchor-lane&repo=orders-api',
  values: {
    oidc: {
      issuerUrl: 'https://keycloak.anchor.localtest.me/realms/anchor',
      audience: 'orders-api',
    },
    resources: { limits: { memory: '256Mi' } },
  },
};

type Files = Map<string, string>;

/** In-memory GitHub REST API for one repository: refs, contents, git data and pulls. */
function fakeGithub() {
  const state = {
    branches: new Map<string, { sha: string; files: Files }>([
      [
        'main',
        { sha: 'sha-main', files: new Map([['README.md', '# gitops\n']]) },
      ],
    ]),
    pulls: [] as {
      number: number;
      head: string;
      title: string;
      body: string;
      html_url: string;
    }[],
    commits: 0,
  };
  const trees = new Map<
    string,
    { base: string; entries: { path: string; content: string }[] }
  >();
  const commitTrees = new Map<string, string>();
  const history = new Map<string, { message: string; parent: string }>();
  const branchOfSha = (sha: string) =>
    [...state.branches.entries()].find(([, b]) => b.sha === sha)?.[1];

  const handler = http.all(`${API}/*`, async ({ request }) => {
    if (request.headers.get('authorization') !== `token ${GH_TOKEN}`) {
      return HttpResponse.json({ message: 'Bad credentials' }, { status: 401 });
    }
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname);
    const method = request.method;
    const notFound = () =>
      HttpResponse.json({ message: 'Not Found' }, { status: 404 });
    if (!path.startsWith(REPO)) return notFound();
    const rest = path.slice(REPO.length);

    let m = rest.match(/^\/contents\/(.+)$/);
    if (m && method === 'GET') {
      const ref = url.searchParams.get('ref') ?? 'main';
      const content = state.branches.get(ref)?.files.get(m[1]);
      if (content === undefined) return notFound();
      return HttpResponse.json({
        type: 'file',
        path: m[1],
        sha: `blob-${m[1]}`,
        encoding: 'base64',
        content: Buffer.from(content).toString('base64'),
      });
    }
    m = rest.match(/^\/git\/ref\/heads\/(.+)$/);
    if (m && method === 'GET') {
      const branch = state.branches.get(m[1]);
      return branch
        ? HttpResponse.json({
            ref: `refs/heads/${m[1]}`,
            object: { sha: branch.sha },
          })
        : notFound();
    }
    if (rest === '/git/refs' && method === 'POST') {
      const body = (await request.json()) as { ref: string; sha: string };
      const name = body.ref.replace('refs/heads/', '');
      if (state.branches.has(name)) {
        return HttpResponse.json(
          { message: 'Reference already exists' },
          { status: 422 },
        );
      }
      const source = branchOfSha(history.get(body.sha)?.parent ?? body.sha);
      const added = trees.get(commitTrees.get(body.sha) ?? '')?.entries ?? [];
      state.branches.set(name, {
        sha: body.sha,
        files: new Map([
          ...(source?.files ?? []),
          ...added.map(e => [e.path, e.content] as const),
        ]),
      });
      return HttpResponse.json(
        { ref: body.ref, object: { sha: body.sha } },
        { status: 201 },
      );
    }
    m = rest.match(/^\/compare\/main\.\.\.(.+)$/);
    if (m && method === 'GET') {
      const commits: { commit: { message: string } }[] = [];
      let at = history.get(state.branches.get(m[1])?.sha ?? '');
      while (at) {
        commits.unshift({ commit: { message: at.message } });
        at = history.get(at.parent);
      }
      return HttpResponse.json({ commits });
    }
    m = rest.match(/^\/git\/commits\/(.+)$/);
    if (m && method === 'GET') {
      return HttpResponse.json({ sha: m[1], tree: { sha: `tree-of-${m[1]}` } });
    }
    if (rest === '/git/trees' && method === 'POST') {
      const body = (await request.json()) as {
        base_tree: string;
        tree: { path: string; content: string }[];
      };
      const sha = `tree-${trees.size + 1}`;
      trees.set(sha, { base: body.base_tree, entries: body.tree });
      return HttpResponse.json({ sha }, { status: 201 });
    }
    if (rest === '/git/commits' && method === 'POST') {
      const body = (await request.json()) as {
        tree: string;
        parents: string[];
        message: string;
      };
      state.commits += 1;
      const sha = `commit-${state.commits}`;
      commitTrees.set(sha, body.tree);
      history.set(sha, { message: body.message, parent: body.parents[0] });
      return HttpResponse.json({ sha }, { status: 201 });
    }
    m = rest.match(/^\/git\/refs\/heads\/(.+)$/);
    if (m && method === 'PATCH') {
      const body = (await request.json()) as { sha: string };
      const branch = state.branches.get(m[1]);
      const tree = trees.get(commitTrees.get(body.sha) ?? '');
      if (!branch || !tree) return notFound();
      for (const entry of tree.entries)
        branch.files.set(entry.path, entry.content);
      branch.sha = body.sha;
      return HttpResponse.json({
        ref: `refs/heads/${m[1]}`,
        object: { sha: body.sha },
      });
    }
    if (rest === '/pulls' && method === 'GET') {
      const head = url.searchParams.get('head')?.split(':')[1];
      return HttpResponse.json(state.pulls.filter(p => p.head === head));
    }
    if (rest === '/pulls' && method === 'POST') {
      const body = (await request.json()) as {
        head: string;
        title: string;
        body: string;
      };
      const number = state.pulls.length + 7;
      const pull = {
        number,
        head: body.head,
        title: body.title,
        body: body.body,
        html_url: `https://github.com/anchor-lane/gitops/pull/${number}`,
      };
      state.pulls.push(pull);
      return HttpResponse.json(pull, { status: 201 });
    }
    return notFound();
  });
  return { state, handler };
}

describe('anchor:gitops:add-app', () => {
  const server = setupServer();
  registerMswTestHooks(server);
  let requests: ReturnType<typeof recordRequests>;
  let gh: ReturnType<typeof fakeGithub>;

  beforeEach(() => {
    gh = fakeGithub();
    server.use(gh.handler);
    requests = recordRequests(server);
  });
  afterEach(() => server.events.removeAllListeners());

  const action = (data = baseConfig) =>
    createGitopsAddAppAction({ config: config(data) });
  const branchFiles = (branch = 'add-orders-api-dev') =>
    gh.state.branches.get(branch)?.files;

  it('creates the branch, commits config.yaml and values.yaml and opens the PR', async () => {
    const { ctx, outputs, logged } = mockContext(input, {
      templateEntityRef: 'template:default/nestjs-service',
    });
    await action().handler(ctx);

    const files = branchFiles();
    expect(YAML.parse(files!.get('dev/orders-api/config.yaml')!)).toEqual({
      name: 'orders-api',
      team: 'team-orders',
      repoURL: 'https://github.com/anchor-lane/orders-api.git',
      chartPath: 'charts/orders-api',
      targetRevision: 'main',
    });
    expect(YAML.parse(files!.get('dev/orders-api/values.yaml')!)).toEqual({
      image: {
        repository: 'ghcr.io/anchor-lane/orders-api',
        tag: 'pending',
      },
      ingress: { host: 'orders-api.dev.anchor.localtest.me' },
      oidc: {
        issuerUrl: 'https://keycloak.anchor.localtest.me/realms/anchor',
        audience: 'orders-api',
      },
      database: { enabled: true },
      resources: { limits: { memory: '256Mi' } },
    });
    expect(gh.state.commits).toBe(1);
    expect(gh.state.pulls).toHaveLength(1);
    expect(gh.state.pulls[0]).toMatchObject({
      title: 'Add orders-api to dev',
      head: 'add-orders-api-dev',
    });
    expect(gh.state.pulls[0].body).toContain('`nestjs-service` golden path');
    // main itself is never written
    expect([...gh.state.branches.get('main')!.files.keys()]).toEqual([
      'README.md',
    ]);
    expect(outputs()).toEqual({
      pullRequestUrl: 'https://github.com/anchor-lane/gitops/pull/7',
      branch: 'add-orders-api-dev',
      alreadyDeployed: false,
    });
    expect(logged()).not.toContain(GH_TOKEN);
  });

  it('does nothing when the entry is already on the default branch', async () => {
    gh.state.branches
      .get('main')!
      .files.set('dev/orders-api/config.yaml', 'name: orders-api\n');
    const { ctx, outputs } = mockContext(input);
    await action().handler(ctx);

    expect(writes(requests)).toHaveLength(0);
    expect(outputs()).toEqual({
      pullRequestUrl: '',
      branch: 'main',
      alreadyDeployed: true,
    });
  });

  it('reuses the open PR, updates its branch and keeps a CI-bumped image tag', async () => {
    await action().handler(mockContext(input).ctx);
    // CI bumped the tag on the PR branch in the meantime.
    const values = branchFiles()!.get('dev/orders-api/values.yaml')!;
    branchFiles()!.set(
      'dev/orders-api/values.yaml',
      values.replace('tag: pending', 'tag: 3f2a9c1'),
    );

    const { ctx, outputs } = mockContext({
      ...input,
      values: { ...input.values, resources: { limits: { memory: '512Mi' } } },
    });
    await action().handler(ctx);

    expect(gh.state.pulls).toHaveLength(1);
    expect(gh.state.commits).toBe(2);
    const updated = YAML.parse(
      branchFiles()!.get('dev/orders-api/values.yaml')!,
    );
    expect(updated.image.tag).toBe('3f2a9c1');
    expect(updated.resources.limits.memory).toBe('512Mi');
    expect(outputs().pullRequestUrl).toBe(
      'https://github.com/anchor-lane/gitops/pull/7',
    );
  });

  it('leaves no branch behind when the commit fails', async () => {
    server.use(
      http.post(
        `${API}${REPO}/git/commits`,
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    await expect(action().handler(mockContext(input).ctx)).rejects.toThrow(
      'HTTP 500',
    );
    expect([...gh.state.branches.keys()]).toEqual(['main']);
  });

  it('does not touch a branch that another service creation started', async () => {
    await action().handler(mockContext(input).ctx);
    requests.length = 0;

    const { ctx } = mockContext({
      ...input,
      repoUrl: 'github.com?owner=anchor-lane&repo=orders-2',
    });
    await expect(
      action().handler({ ...ctx, task: { id: 'another-task' } }),
    ).rejects.toThrow('belongs to another service creation');
    expect(writes(requests)).toHaveLength(0);
  });

  it('is idempotent: re-running with an open PR and unchanged files writes nothing', async () => {
    await action().handler(mockContext(input).ctx);
    requests.length = 0;

    const { ctx, outputs } = mockContext(input);
    await action().handler(ctx);
    expect(writes(requests)).toHaveLength(0);
    expect(gh.state.pulls).toHaveLength(1);
    expect(outputs()).toEqual({
      pullRequestUrl: 'https://github.com/anchor-lane/gitops/pull/7',
      branch: 'add-orders-api-dev',
      alreadyDeployed: false,
    });
  });

  it('dry-run returns plausible outputs without calling GitHub', async () => {
    const { ctx, outputs, logger } = mockContext(input, { isDryRun: true });
    await action().handler(ctx);
    expect(requests).toHaveLength(0);
    expect(outputs()).toEqual({
      pullRequestUrl:
        'https://github.com/anchor-lane/gitops/compare/main...add-orders-api-dev',
      branch: 'add-orders-api-dev',
      alreadyDeployed: false,
    });
    expect(JSON.stringify((logger.info as jest.Mock).mock.calls)).toContain(
      'ghcr.io/anchor-lane/orders-api',
    );
  });

  it('dry-run works without anchor.gitops config', async () => {
    const { ctx, outputs } = mockContext(
      { ...input, env: 'prod' },
      { isDryRun: true },
    );
    await action({ ...baseConfig, anchor: {} } as typeof baseConfig).handler(
      ctx,
    );
    expect(requests).toHaveLength(0);
    expect(outputs().branch).toBe('add-orders-api-prod');
  });

  it.each([
    ['name', { name: '-bad-' }, /Invalid input: name/],
    ['env', { env: 'staging' }, /Invalid input: env/],
    [
      'chartPath',
      { chartPath: '../other/charts/x' },
      /Invalid input: chartPath/,
    ],
  ])(
    'rejects an invalid %s before any request',
    async (_, override, message) => {
      const { ctx } = mockContext({ ...input, ...override });
      await expect(action().handler(ctx)).rejects.toThrow(message);
      expect(requests).toHaveLength(0);
    },
  );

  it('fails clearly without anchor.gitops.repoUrl', async () => {
    const { ctx } = mockContext(input);
    await expect(
      action({ ...baseConfig, anchor: {} } as typeof baseConfig).handler(ctx),
    ).rejects.toThrow(/anchor\.gitops\.repoUrl/);
    expect(requests).toHaveLength(0);
  });

  it('reports a 401 with status and endpoint only', async () => {
    const { ctx } = mockContext(input);
    const badToken = {
      ...baseConfig,
      integrations: { github: [{ host: 'github.com', token: 'ghs_wrong' }] },
    };
    const error = (await action(badToken)
      .handler(ctx)
      .catch(e => e)) as Error;
    expect(error.message).toBe(
      'GitHub GET /repos/anchor-lane/gitops/contents/dev%2Forders-api%2Fconfig.yaml failed with HTTP 401',
    );
    expect(error.message).not.toContain('ghs_wrong');
  });

  it('reports a 500 when opening the PR', async () => {
    server.use(
      http.post(`${API}${REPO}/pulls`, () =>
        HttpResponse.json({ message: 'Server Error' }, { status: 500 }),
      ),
    );
    const { ctx } = mockContext(input);
    await expect(action().handler(ctx)).rejects.toThrow(
      'GitHub POST /repos/anchor-lane/gitops/pulls failed with HTTP 500',
    );
  });
});
