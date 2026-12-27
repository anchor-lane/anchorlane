import { KubernetesByoCluster, teamFromProject } from './teams';

const project = (name: string, annotations?: Record<string, string>) => ({
  metadata: { name, annotations },
});
const acme = project('byo-acme', {
  'anchor.dev/gitops-repo-url': 'https://github.com/acme/gitops.git',
  'anchor.dev/registries': '["ghcr.io/acme"]',
});

describe('teams', () => {
  it('reads a team from its AppProject', () => {
    expect(teamFromProject(acme)).toEqual({
      name: 'acme',
      gitopsRepoUrl: 'https://github.com/acme/gitops.git',
      registries: ['ghcr.io/acme'],
      sourceRepos: [],
      description: undefined,
      members: [],
    });
  });

  it('allows no registry when the list is missing or broken', () => {
    for (const list of [undefined, 'x', '{}', '[1,""]']) {
      expect(
        teamFromProject(
          project('byo-a', {
            'anchor.dev/gitops-repo-url': 'https://x.test/a/b',
            ...(list && { 'anchor.dev/registries': list }),
          }),
        )?.registries,
      ).toEqual([]);
    }
  });

  it('skips other projects and unknown teams', async () => {
    const cluster = new KubernetesByoCluster({
      core: {
        readNamespacedSecret: jest.fn(async ({ name }) => {
          if (name === 'none') throw Object.assign(new Error(), { code: 404 });
          return { data: { token: Buffer.from('t').toString('base64') } };
        }) as any,
      },
      custom: {
        listNamespacedCustomObject: jest.fn(async () => ({
          items: [acme, project('default'), project('byo-old')],
        })) as any,
        getNamespacedCustomObject: jest.fn(async () => {
          throw Object.assign(new Error(), { code: 404 });
        }) as any,
      },
    });
    expect((await cluster.listTeams()).map(t => t.name)).toEqual(['acme']);
    expect(await cluster.getTeam('none')).toBeUndefined();
    expect(await cluster.readSecret('ns', 'none')).toBeUndefined();
    expect(await cluster.readSecret('ns', 's')).toEqual({ token: 't' });
  });
});
