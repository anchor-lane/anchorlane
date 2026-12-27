/** @jest-environment node */
import { mockServices } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { ScmIntegrations } from '@backstage/integration';
// eslint-disable-next-line @backstage/no-relative-monorepo-imports
import { startGitServer } from '../../anchor-byo-node/src/gitServer.testutil';
import { ByoEntityProvider } from './provider';

jest.setTimeout(30_000); // runs a real Git server

const login = { username: 'bot', password: 'token' };
const page = (name: string, owner = 'acme') =>
  `kind: Component\nmetadata: { name: ${name} }\nspec: { owner: ${owner} }\n`;

describe('ByoEntityProvider', () => {
  let git: Awaited<ReturnType<typeof startGitServer>>;
  beforeEach(async () => {
    git = await startGitServer(login);
  });
  afterEach(() => git.close());

  async function setup(teams: Record<string, string>) {
    const logger = mockServices.logger.mock();
    const applyMutation = jest.fn();
    const known = jest.fn(async (team: string) => [
      {
        apiVersion: 'v1',
        kind: 'Component',
        metadata: { name: `old-${team}` },
      },
    ]);
    const list = () =>
      Object.entries(teams).map(([name, gitopsRepoUrl]) => ({
        name,
        gitopsRepoUrl,
        registries: [],
        sourceRepos: [],
        members: ['ann'],
      }));
    const provider = new ByoEntityProvider({
      cluster: {
        getTeam: async () => undefined,
        listTeams: async () => list(),
        readSecret: async namespace => ({
          url: teams[namespace.replace(/^byo-|-build$/g, '')],
          username: 'bot',
          token: 'token',
        }),
      },
      integrations: ScmIntegrations.fromConfig(new ConfigReader({})),
      githubCredentialsProvider: {
        getCredentials: async () => ({ type: 'app' }),
      },
      logger,
      platformGroup: 'admins',
      known,
    });
    await provider.connect({ applyMutation, refresh: jest.fn() });
    const names = async () => {
      await provider.refresh();
      return applyMutation.mock.calls
        .at(-1)[0]
        .entities.filter((e: any) => e.entity.kind !== 'Group')
        .map((e: any) => e.entity.metadata.name);
    };
    const groups = () =>
      applyMutation.mock.calls
        .at(-1)[0]
        .entities.map((e: any) => e.entity)
        .filter((e: any) => e.kind === 'Group');
    return { names, groups, logger, known, teams };
  }

  it('reads the apps, skips what is not the team’s, and follows changes', async () => {
    git.commit({
      'dev/users/catalog-info.yaml': page('users'),
      'dev/config/config.yaml': 'name: config\n',
      'dev/stolen/catalog-info.yaml': page('stolen', 'platform'),
      'prod/users/catalog-info.yaml': page('users'),
      'prod/billing/catalog-info.yaml': page('billing'),
    });
    const { names, logger } = await setup({ acme: git.url });
    expect(await names()).toEqual(['users', 'billing']);
    expect(logger.warn).toHaveBeenCalledWith(
      'Skipped dev/stolen/catalog-info.yaml of team acme: spec.owner must be acme',
    );
    logger.warn.mockClear();
    expect(await names()).toEqual(['users', 'billing']);
    expect(logger.warn).not.toHaveBeenCalled(); // not downloaded again
    git.commit({ 'dev/config/catalog-info.yaml': page('config') });
    expect(await names()).toEqual(['config', 'users', 'billing']);
  });

  it('makes a group for each team, and never one of the platform', async () => {
    git.commit({ 'README.md': 'hi' });
    const { names, groups } = await setup({
      acme: git.url,
      platform: git.url,
      admins: git.url,
      'team-orders': git.url,
    });
    await names();
    expect(groups()).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({
          namespace: 'default',
          name: 'acme',
        }),
        spec: { type: 'team', children: [], members: ['user:default/ann'] },
      }),
    ]);
  });

  it('keeps the entries of a team it cannot read', async () => {
    git.commit({ 'dev/users/catalog-info.yaml': page('users') });
    const { names, known, teams } = await setup({
      acme: git.url,
      broken: 'http://127.0.0.1:1/x.git',
    });
    expect(await names()).toEqual(['users', 'old-broken']);
    expect(known).toHaveBeenCalledWith('broken');
    teams.acme = 'http://127.0.0.1:1/x.git';
    expect(await names()).toEqual(['users', 'old-broken']);
    delete teams.broken;
    expect(await names()).toEqual(['users']);
  });

  it('does not download a refused repository again until it changes', async () => {
    git.commit({ 'dev/users/catalog-info.yaml': page('users') });
    const { names, logger } = await setup({ acme: git.url });
    expect(await names()).toEqual(['users']);
    git.commit({ bomb: '0'.repeat(60 * 1024 * 1024) });
    expect(await names()).toEqual(['users']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(await names()).toEqual(['users']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    git.commit({ bomb: '', 'dev/web/catalog-info.yaml': page('web') });
    expect(await names()).toEqual(['users', 'web']);
  });

  it('shows nothing for an empty repository', async () => {
    const { names } = await setup({ acme: git.url });
    expect(await names()).toEqual([]);
  });
});
