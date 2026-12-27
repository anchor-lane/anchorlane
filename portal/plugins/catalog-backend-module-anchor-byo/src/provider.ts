import { LoggerService } from '@backstage/backend-plugin-api';
import { Entity } from '@backstage/catalog-model';
import {
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
} from '@backstage/integration';
import {
  EntityProvider,
  EntityProviderConnection,
} from '@backstage/plugin-catalog-node';
import {
  ByoCluster,
  ByoTeam,
  gitopsLogin,
  GitopsRepo,
  RepositoryRefusedError,
  RESERVED_TEAMS,
} from '@internal/plugin-anchor-byo-node';
import { readAppEntity, teamGroup } from './entity';

const MAX_APPS = 200;
const TEAMS_AT_ONCE = 4;

export interface ByoEntityProviderOptions {
  cluster: ByoCluster;
  integrations: ScmIntegrationRegistry;
  githubCredentialsProvider: GithubCredentialsProvider;
  logger: LoggerService;
  platformGroup: string;
  /** Entries of a team that the catalog already has. */
  known(team: string): Promise<Entity[]>;
}

/** Reads the catalog entries of every team's apps from the teams' GitOps repositories. */
export class ByoEntityProvider implements EntityProvider {
  private connection?: EntityProviderConnection;
  /** What was read last, by team: a repository without a new commit is not downloaded again. */
  private readonly seen = new Map<
    string,
    { url: string; commit?: string; entities: Entity[] }
  >();

  constructor(private readonly options: ByoEntityProviderOptions) {}

  getProviderName() {
    return 'anchor-byo';
  }

  async connect(connection: EntityProviderConnection) {
    this.connection = connection;
  }

  async refresh() {
    if (!this.connection) return;
    // If this fails, the catalog stays as it is.
    const teams = await this.options.cluster.listTeams();
    // A few at a time, so that one slow host does not hold up every team.
    const results: Entity[][] = [];
    const queue = [...teams.entries()];
    await Promise.all(
      Array.from({ length: TEAMS_AT_ONCE }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          results[next[0]] = await this.readTeam(next[1]);
        }
      }),
    );
    // A group that belongs to the platform must never come from a team file.
    const groups = teams
      .filter(
        team =>
          !RESERVED_TEAMS.includes(team.name) &&
          team.name !== this.options.platformGroup,
      )
      .map(teamGroup);
    const all = [...groups, ...results.flat()];
    await this.connection.applyMutation({
      type: 'full',
      entities: all.map(entity => ({ entity, locationKey: 'anchor-byo' })),
    });
  }

  private async readTeam(team: ByoTeam): Promise<Entity[]> {
    const { logger } = this.options;
    const last = this.seen.get(team.name);
    const url = team.gitopsRepoUrl;
    let commit: string | undefined;
    try {
      const login = await gitopsLogin({ ...this.options, team });
      const { branches, defaultBranch } = await GitopsRepo.branches(url, login);
      commit = defaultBranch && branches.get(defaultBranch);
      if (last && last.url === url && last.commit === commit) {
        return last.entities;
      }
      const entities = commit
        ? await GitopsRepo.open(url, login, repo => this.readApps(team, repo))
        : [];
      this.seen.set(team.name, { url, commit, entities });
      logger.info(
        `Read ${entities.length} apps from the GitOps repository of team ${team.name}`,
      );
      return entities;
    } catch (e) {
      // One team's problem must not remove its pages, nor stop the other teams.
      logger.warn(
        `Could not read the GitOps repository of team ${
          team.name
        }; its catalog entries stay as they are: ${(e as Error).message}`,
      );
      const entities = last?.entities ?? (await this.options.known(team.name));
      // The same commit would be refused again: wait for the next one.
      if (e instanceof RepositoryRefusedError) {
        this.seen.set(team.name, { url, commit, entities });
      }
      return entities;
    }
  }

  private async readApps(team: ByoTeam, repo: GitopsRepo): Promise<Entity[]> {
    const entities = new Map<string, Entity>();
    for (const env of ['dev', 'prod']) {
      for (const app of (await repo.folders(env)).slice(0, MAX_APPS)) {
        if (entities.has(app)) continue;
        const file = `${env}/${app}/catalog-info.yaml`;
        const content = await repo.readFile(file, 16 * 1024);
        if (content === undefined) continue;
        try {
          const build = await repo.readFile(`dev/${app}/build.yaml`);
          entities.set(
            app,
            readAppEntity({
              team: team.name,
              app,
              content,
              built: build !== undefined,
            }),
          );
        } catch (e) {
          this.options.logger.warn(
            `Skipped ${file} of team ${team.name}: ${(e as Error).message}`,
          );
        }
      }
    }
    return [...entities.values()];
  }
}
