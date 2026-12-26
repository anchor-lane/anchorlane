import { KubernetesSecretStore, SecretsApi } from './kubernetes';

const target = {
  team: 'acme',
  name: 'db',
  env: 'dev' as const,
  namespace: 'byo-acme-dev',
};
const notFound = Object.assign(new Error('nf'), { code: 404 });

function fake(existing?: object) {
  const calls: { op: string; arg: any }[] = [];
  const api = {
    readNamespacedSecret: async (a: any) => {
      calls.push({ op: 'read', arg: a });
      if (!existing) throw notFound;
      return existing;
    },
    createNamespacedSecret: async (a: any) =>
      void calls.push({ op: 'create', arg: a }),
    replaceNamespacedSecret: async (a: any) =>
      void calls.push({ op: 'replace', arg: a }),
  } as unknown as SecretsApi;
  return { api, calls };
}

describe('KubernetesSecretStore', () => {
  it('creates a labelled Secret in <team>-<env>', async () => {
    const { api, calls } = fake();
    await new KubernetesSecretStore(api).put(target, { K: 'v' });
    const c = calls.find(x => x.op === 'create')!.arg;
    expect(c.namespace).toBe('byo-acme-dev');
    expect(c.body.metadata.name).toBe('db');
    expect(c.body.metadata.labels).toEqual({
      'app.kubernetes.io/managed-by': 'anchor-secrets',
      'anchor.dev/team': 'acme',
    });
    expect(c.body.stringData).toEqual({ K: 'v' });
  });

  it('replaces a Secret it manages', async () => {
    const { api, calls } = fake({
      metadata: {
        labels: { 'app.kubernetes.io/managed-by': 'anchor-secrets' },
        resourceVersion: '7',
      },
    });
    await new KubernetesSecretStore(api).put(target, { K: 'v2' });
    const r = calls.find(x => x.op === 'replace')!.arg;
    expect(r.body.metadata.resourceVersion).toBe('7');
    expect(calls.some(x => x.op === 'create')).toBe(false);
  });

  it('merges into a Secret it manages', async () => {
    const data = { OLD: 'b2xk' };
    const { api, calls } = fake({
      data,
      metadata: {
        labels: { 'app.kubernetes.io/managed-by': 'anchor-secrets' },
        resourceVersion: '7',
      },
    });
    await new KubernetesSecretStore(api).merge(target, { K: 'v2' });
    const { body } = calls.find(x => x.op === 'replace')!.arg;
    expect(body.data).toEqual(data);
    expect(body.stringData).toEqual({ K: 'v2' });
    expect(body.metadata.resourceVersion).toBe('7');
    const other = fake({ metadata: { labels: {} } });
    await expect(
      new KubernetesSecretStore(other.api).merge(target, { K: 'v' }),
    ).rejects.toMatchObject({ code: 409 });
  });

  it('refuses to overwrite a Secret owned by something else', async () => {
    const { api } = fake({ metadata: { labels: {} } });
    await expect(
      new KubernetesSecretStore(api).put(target, { K: 'v' }),
    ).rejects.toMatchObject({ code: 409 });
  });

  it('reports status without data', async () => {
    const found = fake({
      metadata: {
        annotations: { 'anchor.dev/updated-at': '2026-12-22T01:00:00.000Z' },
      },
      data: { K: 'dg==' },
    });
    expect(await new KubernetesSecretStore(found.api).status(target)).toEqual({
      exists: true,
      updatedAt: '2026-12-22T01:00:00.000Z',
    });
    expect(await new KubernetesSecretStore(fake().api).status(target)).toEqual({
      exists: false,
    });
  });
});
