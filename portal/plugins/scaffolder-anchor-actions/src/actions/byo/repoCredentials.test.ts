import { repoSecretName } from '../../lib/repoCredential';
import { config, mockContext } from '../../__testUtils__';
import { createByoRepoCredentialsAction, IndexApi } from './repoCredentials';

const URL1 = 'https://github.com/acme/app.git';
const CANARY_URL = 'https://github.com/acme/canary-url-5e2a91';
// Same fixtures and expected names as anchor-secrets-backend/src/repoUrl.test.ts.
const FIXTURES: [string, string][] = [
  ['https://github.com/acme/app', 'anchor-repo-acme-aac23a0f5f'],
  ['https://GitHub.com/acme/app.git', 'anchor-repo-acme-aac23a0f5f'],
  ['https://GITHUB.COM/ACME/App', 'anchor-repo-acme-aac23a0f5f'],
  ['git@github.com:acme/app.git', 'anchor-repo-acme-f8980692a9'],
  ['ssh://git@github.com/acme/app', 'anchor-repo-acme-f8980692a9'],
  ['ssh://git@GitHub.com:2222/acme/app.git', 'anchor-repo-acme-c20a98e7b7'],
];
const REJECTED_URLS = [
  'https://github.com/acme/app/',
  'https://github.com/acme/../evil/app',
  'https://github.com/acme/./app',
  'https://github.com/acme/%2e%2e/app',
  'https://github.com/acme/%2E/app',
  'https://github.com/acme%2Fapp',
  'https://github.com/acme%2fapp',
  'https://github.com/acme//app',
  'https://github.com/acme/app?x=1',
  'https://github.com/acme/app#frag',
  'https://github.com/acme/ap p',
  'https://github.com/acme/app\u0000',
  'https://github.com/acme/app\n',
  'https://*.com/acme/app',
  'https://git*.com/acme/app',
  'https://github.com',
  'https://user@github.com/acme/app',
  'https://user:pw@github.com/acme/app',
  'ssh://git:pw@github.com/acme/app',
  'ssh://deploy@github.com/acme/app',
  'ssh://git*@github.com/acme/app',
  'deploy@github.com:acme/app',
  'git@*.com:acme/app',
  'git@github.com:/acme/app',
  'git@github.com:acme/../app',
  'http://github.com/acme/app',
  'ftp://github.com/acme/app',
  'not a url',
];

const member = (...groups: string[]) => ({
  ref: 'user:default/ann',
  entity: {
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'User',
    metadata: { name: 'ann' },
    spec: {},
    relations: groups.map(g => ({ type: 'memberOf', targetRef: g })),
  },
});

function api(data?: Record<string, string>, code = 404) {
  const read = jest.fn(async (_a: { name: string; namespace: string }) => {
    if (!data) throw Object.assign(new Error('x'), { code });
    return { data };
  });
  return {
    read,
    api: { readNamespacedConfigMap: read } as unknown as IndexApi,
  };
}
const cfg = config({ anchor: { secrets: { portalNamespace: 'portal' } } });
const run = (
  input: object,
  indexApi: IndexApi,
  opts: {
    dry?: boolean;
    user?: unknown;
    config?: ReturnType<typeof config>;
  } = {},
) => {
  const c = mockContext(input as never, { isDryRun: opts.dry });
  const user = 'user' in opts ? opts.user : member('group:default/acme');
  const ctx = { ...c.ctx, user } as typeof c.ctx;
  const action = createByoRepoCredentialsAction({
    config: opts.config ?? cfg,
    indexApi,
  });
  return { c, done: action.handler(ctx) };
};

describe('anchor:byo:repo-credentials', () => {
  it('returns the secret name when the credential exists, reading the team index', async () => {
    const name = repoSecretName('acme', URL1);
    const { api: a, read } = api({
      [name]: JSON.stringify({ team: 'acme', url: URL1 }),
    });
    const { c, done } = run({ team: 'acme', repoUrl: URL1 }, a);
    await done;
    expect(c.outputs()).toEqual({ secretName: name, project: 'byo-acme' });
    expect(read).toHaveBeenCalledWith({
      name: 'anchor-repo-credentials-acme',
      namespace: 'portal',
    });
  });

  it('fails when the credential is missing, in any of the three ways, without the URL', async () => {
    const { c, done } = run({ team: 'acme', repoUrl: CANARY_URL }, api({}).api);
    const err = await done.then(
      () => new Error('did not throw'),
      (e: Error) => e,
    );
    expect(err.message).toMatch(/enter it in the portal first/);
    expect(err.message).not.toContain('canary-url');
    expect(c.logged()).not.toContain('canary-url');
    await expect(
      run({ team: 'acme', repoUrl: URL1 }, api().api).done,
    ).rejects.toThrow(/enter it in the portal/);
    const other = JSON.stringify({ team: 'other' });
    await expect(
      run(
        { team: 'acme', repoUrl: URL1 },
        api({ [repoSecretName('acme', URL1)]: other }).api,
      ).done,
    ).rejects.toThrow(/enter it in the portal/);
  });

  it('does not leak cluster errors', async () => {
    await expect(
      run({ team: 'acme', repoUrl: URL1 }, api(undefined, 500).api).done,
    ).rejects.toThrow('Could not read the Argo CD credential index');
  });

  it('dry-run returns names without calling the cluster', async () => {
    const { api: a, read } = api({});
    const { c, done } = run({ team: 'acme', repoUrl: URL1 }, a, { dry: true });
    await done;
    expect(read).not.toHaveBeenCalled();
    expect(c.outputs().project).toBe('byo-acme');
    expect(String(c.outputs().secretName)).toMatch(
      /^anchor-repo-acme-[0-9a-f]{10}$/,
    );
  });

  it.each(['byo-acme', 'ac--me', 'Acme', '-acme', ''])(
    'rejects team %p',
    async team => {
      await expect(
        run({ team, repoUrl: URL1 }, api({}).api).done,
      ).rejects.toThrow(/Invalid input/);
    },
  );

  it.each(REJECTED_URLS)('rejects URL %j without echoing it', async repoUrl => {
    const { c, done } = run({ team: 'acme', repoUrl }, api({}).api);
    const error = await done.then(
      () => new Error('did not throw'),
      (e: Error) => e,
    );
    expect(error.message).not.toBe('did not throw');
    expect(error.message).not.toContain(repoUrl);
    expect(error.message).not.toContain('pw');
    expect(error.message).not.toContain('deploy');
    expect(c.logged()).not.toContain('pw@');
  });

  it.each(FIXTURES)(
    'names %s as %s (identical to the endpoint)',
    async (url, name) => {
      expect(repoSecretName('acme', url)).toBe(name);
      const { c, done } = run({ team: 'acme', repoUrl: url }, api({}).api, {
        dry: true,
      });
      await done;
      expect(c.outputs().secretName).toBe(name);
    },
  );

  describe('membership (L8)', () => {
    const name = repoSecretName('acme', URL1);
    const data = { [name]: JSON.stringify({ team: 'acme' }) };

    it('allows a direct team member', async () => {
      const { done } = run({ team: 'acme', repoUrl: URL1 }, api(data).api, {
        user: member('group:default/acme'),
      });
      await expect(done).resolves.toBeUndefined();
    });

    it('allows the platform group, including a configured name', async () => {
      await expect(
        run({ team: 'acme', repoUrl: URL1 }, api(data).api, {
          user: member('group:default/platform'),
        }).done,
      ).resolves.toBeUndefined();
      await expect(
        run({ team: 'acme', repoUrl: URL1 }, api(data).api, {
          user: member('group:default/ops'),
          config: config({
            anchor: {
              secrets: { portalNamespace: 'portal', platformGroup: 'ops' },
            },
          }),
        }).done,
      ).resolves.toBeUndefined();
    });

    it('also reads spec.memberOf', async () => {
      const user = member();
      (user.entity.spec as Record<string, unknown>).memberOf = ['acme'];
      await expect(
        run({ team: 'acme', repoUrl: URL1 }, api(data).api, { user }).done,
      ).resolves.toBeUndefined();
    });

    it.each([
      ['another team', member('group:default/other')],
      ['no groups', member()],
      ['a user without a resolved entity', { ref: 'user:default/ann' }],
      ['no user at all', undefined],
    ])('refuses %s, without touching the cluster', async (_n, user) => {
      const { api: a, read } = api(data);
      await expect(
        run({ team: 'acme', repoUrl: URL1 }, a, { user }).done,
      ).rejects.toThrow('You are not a member of team acme');
      expect(read).not.toHaveBeenCalled();
    });

    it('in dry-run still refuses a known non-member, but allows an unknown user', async () => {
      await expect(
        run({ team: 'acme', repoUrl: URL1 }, api(data).api, {
          dry: true,
          user: member('group:default/other'),
        }).done,
      ).rejects.toThrow('not a member');
      await expect(
        run({ team: 'acme', repoUrl: URL1 }, api(data).api, {
          dry: true,
          user: undefined,
        }).done,
      ).resolves.toBeUndefined();
      await expect(
        run({ team: 'acme', repoUrl: URL1 }, api(data).api, {
          dry: true,
          user: member('group:default/acme'),
        }).done,
      ).resolves.toBeUndefined();
    });

    it('still validates inputs in dry-run', async () => {
      await expect(
        run(
          { team: 'acme', repoUrl: 'https://u:p@github.com/a/b' },
          api().api,
          {
            dry: true,
          },
        ).done,
      ).rejects.toThrow();
    });
  });
});
