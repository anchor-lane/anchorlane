import { ArgoDeployments, readApplication } from './deployment';

const now = Date.parse('2026-01-01T01:00:00Z');
const app = (minutes: number, status: object) => ({
  metadata: {
    creationTimestamp: new Date(now - minutes * 60_000).toISOString(),
  },
  status,
});
const degraded = { health: { status: 'Degraded', message: 'crash loop' } };

describe('deployment', () => {
  it('is live only when the newest version runs', () => {
    const live = { sync: { status: 'Synced' }, health: { status: 'Healthy' } };
    expect(readApplication(app(1, live), now)).toEqual({ state: 'live' });
    expect(
      readApplication(app(60, { ...live, sync: { status: 'OutOfSync' } }), now),
    ).toEqual({ state: 'starting' });
    expect(readApplication({}, now)).toEqual({ state: 'starting' });
  });

  it('gives a new app time before it reports a problem', () => {
    expect(readApplication(app(2, degraded), now)).toEqual({
      state: 'starting',
    });
    expect(readApplication(app(9, degraded), now)).toEqual({
      state: 'problem',
      message: 'crash loop',
    });
    const error = { conditions: [{ type: 'ComparisonError', message: 'bad' }] };
    expect(readApplication(app(9, error), now)).toEqual({
      state: 'problem',
      message: 'bad',
    });
  });

  it('asks for the app of this team', async () => {
    const getNamespacedCustomObject = jest.fn(async () => {
      throw Object.assign(new Error('gone'), { code: 404 });
    });
    const api = { getNamespacedCustomObject } as any;
    expect(await new ArgoDeployments(api).get('acme', 'users')).toEqual({
      state: 'missing',
    });
    expect(getNamespacedCustomObject).toHaveBeenCalledWith(
      expect.objectContaining({
        namespace: 'argocd',
        name: 'acme--users-dev',
      }),
    );
  });

  it('shows no app of someone else, and no details of an error', async () => {
    const get = (project: string) =>
      new ArgoDeployments({
        getNamespacedCustomObject: async () => ({
          spec: { project },
          status: {
            sync: { status: 'Synced' },
            health: { status: 'Healthy' },
          },
        }),
      } as any).get('acme', 'pay');
    expect(await get('byo-acme')).toEqual({ state: 'live' });
    expect(await get('services')).toEqual({ state: 'missing' });
    const broken = new ArgoDeployments({
      getNamespacedCustomObject: async () => {
        throw Object.assign(new Error('system:serviceaccount:portal:x'), {
          code: 403,
        });
      },
    } as any).get('acme', 'pay');
    await expect(broken).rejects.toThrow(
      /^Argo CD cannot be asked right now \(403\)$/,
    );
  });
});
