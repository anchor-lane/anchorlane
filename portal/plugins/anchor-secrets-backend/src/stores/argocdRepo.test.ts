import {
  KubernetesArgocdRepoBackend,
  RepoCoreApi,
  RepoCustomApi,
} from './argocdRepo';

const err = (code: number) => Object.assign(new Error('x'), { code });
const dec = (s: string) => Buffer.from(s, 'base64').toString('utf8');

const sleep = jest.fn(async (_ms: number) => undefined);

function fake(
  opts: {
    createCode?: number;
    replaceCode?: number;
    cm?: any;
    cmConflicts?: number;
    deleteCode?: number;
    cmCreateCode?: number;
  } = {},
) {
  const calls: { op: string; arg: any }[] = [];
  let conflicts = opts.cmConflicts ?? 0;
  const core = {
    createNamespacedSecret: async (a: any) => {
      calls.push({ op: 'createSecret', arg: a });
      if (opts.createCode) throw err(opts.createCode);
    },
    replaceNamespacedSecret: async (a: any) => {
      calls.push({ op: 'replaceSecret', arg: a });
      if (opts.replaceCode) throw err(opts.replaceCode);
    },
    readNamespacedConfigMap: async (a: any) => {
      calls.push({ op: 'readCm', arg: a });
      if (!opts.cm) throw err(404);
      return opts.cm;
    },
    createNamespacedConfigMap: async (a: any) => {
      calls.push({ op: 'createCm', arg: a });
      if (opts.cmCreateCode) throw err(opts.cmCreateCode);
    },
    deleteNamespacedSecret: async (a: any) => {
      calls.push({ op: 'deleteSecret', arg: a });
      if (opts.deleteCode) throw err(opts.deleteCode);
    },
    deleteNamespacedConfigMap: async (a: any) => {
      calls.push({ op: 'deleteCm', arg: a });
    },
    replaceNamespacedConfigMap: async (a: any) => {
      calls.push({ op: 'replaceCm', arg: a });
      if (conflicts-- > 0) throw err(409);
    },
  } as unknown as RepoCoreApi;
  const custom = {
    getNamespacedCustomObject: async (a: any) => {
      calls.push({ op: 'project', arg: a });
      if (a.name === 'byo-none') throw err(404);
      return { spec: { sourceRepos: ['https://x/*'] } };
    },
  } as unknown as RepoCustomApi;
  return {
    backend: new KubernetesArgocdRepoBackend('portal', { core, custom }, sleep),
    calls,
  };
}

const base = {
  name: 'anchor-repo-acme-0123456789',
  team: 'acme',
  project: 'byo-acme',
  url: 'https://github.com/acme/app',
  updatedAt: '2026-12-22T00:00:00.000Z',
};

describe('KubernetesArgocdRepoBackend', () => {
  beforeEach(() => sleep.mockClear());

  it('creates the Secret with exactly the allowed data keys', async () => {
    const { backend, calls } = fake();
    await backend.writeRepoSecret({
      ...base,
      username: 'bot',
      password: 'tok',
    });
    expect(calls.map(c => c.op)).toEqual(['createSecret']);
    const body = calls[0].arg.body;
    expect(calls[0].arg.namespace).toBe('argocd');
    expect(body.type).toBe('Opaque');
    expect(body.stringData).toBeUndefined();
    expect(Object.keys(body.data).sort()).toEqual([
      'password',
      'project',
      'type',
      'url',
      'username',
    ]);
    expect(dec(body.data.type)).toBe('git');
    expect(dec(body.data.project)).toBe('byo-acme');
    expect(dec(body.data.password)).toBe('tok');
    expect(body.metadata.labels).toEqual({
      'argocd.argoproj.io/secret-type': 'repository',
      'app.kubernetes.io/managed-by': 'anchor-secrets',
      'anchor.dev/team': 'acme',
    });
    expect(body.metadata.annotations['anchor.dev/updated-at']).toBe(
      base.updatedAt,
    );
  });

  it('uses sshPrivateKey for SSH credentials and never sets insecure', async () => {
    const { backend, calls } = fake();
    await backend.writeRepoSecret({
      ...base,
      url: 'git@github.com:acme/app',
      sshPrivateKey: 'KEY',
    });
    expect(Object.keys(calls[0].arg.body.data).sort()).toEqual([
      'project',
      'sshPrivateKey',
      'type',
      'url',
    ]);
  });

  it('replaces on 409 without reading and without resourceVersion', async () => {
    const { backend, calls } = fake({ createCode: 409 });
    await backend.writeRepoSecret({ ...base, username: 'a', password: 'b' });
    expect(calls.map(c => c.op)).toEqual(['createSecret', 'replaceSecret']);
    expect(calls[1].arg.body.metadata.resourceVersion).toBeUndefined();
    expect(calls[1].arg.name).toBe(base.name);
  });

  it.each([403, 422])('maps a %s on replace to code 409', async code => {
    const { backend } = fake({ createCode: 409, replaceCode: code });
    await expect(
      backend.writeRepoSecret({ ...base, username: 'a', password: 'b' }),
    ).rejects.toMatchObject({ code: 409 });
  });

  it('reads the AppProject and returns undefined for 404', async () => {
    const { backend, calls } = fake();
    expect(await backend.getSourceRepos('byo-acme')).toEqual(['https://x/*']);
    expect(calls[0].arg).toMatchObject({
      group: 'argoproj.io',
      version: 'v1alpha1',
      namespace: 'argocd',
      plural: 'appprojects',
      name: 'byo-acme',
    });
    expect(await backend.getSourceRepos('byo-none')).toBeUndefined();
  });

  it('reads known hosts from argocd-ssh-known-hosts-cm', async () => {
    const { backend, calls } = fake({
      cm: { data: { ssh_known_hosts: 'github.com k' } },
    });
    expect(await backend.getKnownHosts()).toBe('github.com k');
    expect(calls[0].arg).toEqual({
      name: 'argocd-ssh-known-hosts-cm',
      namespace: 'argocd',
    });
  });

  it('deletes a Secret by name without reading it; 404 means not deleted', async () => {
    const { backend, calls } = fake();
    expect(await backend.deleteRepoSecret(base.name)).toBe(true);
    expect(calls.map(c => c.op)).toEqual(['deleteSecret']);
    expect(calls[0].arg).toEqual({ name: base.name, namespace: 'argocd' });
    const gone = fake({ deleteCode: 404 });
    expect(await gone.backend.deleteRepoSecret(base.name)).toBe(false);
  });

  it.each([403, 422])('maps a %s on delete to code 409', async code => {
    const { backend } = fake({ deleteCode: code });
    await expect(backend.deleteRepoSecret(base.name)).rejects.toMatchObject({
      code: 409,
    });
  });

  it('does not map other delete errors', async () => {
    const { backend } = fake({ deleteCode: 500 });
    await expect(backend.deleteRepoSecret(base.name)).rejects.toMatchObject({
      code: 500,
    });
  });

  const rec = {
    team: 'acme',
    url: 'u',
    updatedAt: 't',
    updatedBy: 'user:default/ann',
  };

  it('creates the per-team index ConfigMap with the exact labels when missing', async () => {
    const { backend, calls } = fake();
    await backend.updateIndex('acme', e => {
      e.n1 = rec;
    });
    const c = calls.find(x => x.op === 'createCm')!.arg;
    expect(c.namespace).toBe('portal');
    expect(c.body.metadata.name).toBe('anchor-repo-credentials-acme');
    expect(c.body.metadata.labels).toEqual({
      'app.kubernetes.io/managed-by': 'anchor-secrets',
      'anchor.dev/team': 'acme',
    });
    expect(JSON.parse(c.body.data.n1)).toEqual(rec);
    expect(calls.find(x => x.op === 'readCm')!.arg).toEqual({
      name: 'anchor-repo-credentials-acme',
      namespace: 'portal',
    });
  });

  it('merges into an existing index with its resourceVersion and keeps the labels', async () => {
    const cm = {
      metadata: { name: 'anchor-repo-credentials-acme', resourceVersion: '5' },
      data: { old: JSON.stringify(rec) },
    };
    const { backend, calls } = fake({ cm, cmConflicts: 1 });
    await backend.updateIndex('acme', e => {
      e.n2 = rec;
    });
    const replaces = calls.filter(c => c.op === 'replaceCm');
    expect(replaces).toHaveLength(2);
    expect(replaces[1].arg.name).toBe('anchor-repo-credentials-acme');
    expect(replaces[1].arg.body.metadata.resourceVersion).toBe('5');
    expect(replaces[1].arg.body.metadata.labels).toEqual({
      'app.kubernetes.io/managed-by': 'anchor-secrets',
      'anchor.dev/team': 'acme',
    });
    expect(Object.keys(replaces[1].arg.body.data).sort()).toEqual([
      'n2',
      'old',
    ]);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('retries 5 times with backoff, then gives up', async () => {
    sleep.mockClear();
    const cm = { metadata: { resourceVersion: '5' }, data: {} };
    const { backend, calls } = fake({ cm, cmConflicts: 99 });
    await expect(
      backend.updateIndex('acme', e => {
        e.n = rec;
      }),
    ).rejects.toMatchObject({ code: 409 });
    expect(calls.filter(c => c.op === 'replaceCm')).toHaveLength(5);
    expect(sleep).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls.every(([ms]) => ms > 0)).toBe(true);
  });

  it('does not retry other errors', async () => {
    const { backend, calls } = fake({ cmCreateCode: 500 });
    await expect(
      backend.updateIndex('acme', e => {
        e.n = rec;
      }),
    ).rejects.toMatchObject({ code: 500 });
    expect(calls.filter(c => c.op === 'createCm')).toHaveLength(1);
  });

  it('removes an entry, and deletes the ConfigMap when it becomes empty', async () => {
    const cm = {
      metadata: { resourceVersion: '7' },
      data: { a: JSON.stringify(rec), b: JSON.stringify(rec) },
    };
    const first = fake({ cm });
    await first.backend.updateIndex('acme', e => {
      delete e.a;
    });
    expect(
      Object.keys(first.calls.find(c => c.op === 'replaceCm')!.arg.body.data),
    ).toEqual(['b']);
    expect(first.calls.some(c => c.op === 'deleteCm')).toBe(false);

    const last = fake({
      cm: {
        metadata: { resourceVersion: '8' },
        data: { a: JSON.stringify(rec) },
      },
    });
    await last.backend.updateIndex('acme', e => {
      delete e.a;
    });
    const del = last.calls.find(c => c.op === 'deleteCm')!.arg;
    expect(del.name).toBe('anchor-repo-credentials-acme');
    expect(del.namespace).toBe('portal');
    expect(del.body.preconditions.resourceVersion).toBe('8');
  });

  it('does nothing when removing from an absent index', async () => {
    const { backend, calls } = fake();
    await backend.updateIndex('acme', e => {
      delete e.a;
    });
    expect(calls.map(c => c.op)).toEqual(['readCm']);
  });

  it('reads the index, counting unreadable entries', async () => {
    const { backend } = fake({
      cm: { data: { a: JSON.stringify(rec), b: 'not json' } },
    });
    expect(Object.keys(await backend.readIndex('acme')).sort()).toEqual([
      'a',
      'b',
    ]);
    expect(await fake().backend.readIndex('acme')).toEqual({});
  });
});
