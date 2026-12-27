import { LoggerService } from '@backstage/backend-plugin-api';
import {
  ConflictError,
  InputError,
  NotFoundError,
  ServiceUnavailableError,
} from '@backstage/errors';
import {
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
} from '@backstage/integration';
import { APP_NAME_PATTERN } from '@internal/plugin-anchor-byo-common';
import {
  BuildConfig,
  ByoCluster,
  ByoTeam,
  gitopsLogin,
  GitopsRepo,
  MAX_BUILD_FILE,
  MAX_VALUES,
  openPullRequest,
  putValue,
  readBuildFile,
  readValues,
  sourceBranches,
  sourceLogin,
} from '@internal/plugin-anchor-byo-node';
import { createHash } from 'crypto';
import YAML from 'yaml';
import { BuildEngine, Step } from './engine';
import { Build, BuildStore } from './store';

const TEAMS_AT_ONCE = 4;
const MAX_APPS = 200;
const ENV = 'dev';

interface BuiltApp {
  config?: BuildConfig;
  /** Why build.yaml cannot be used. */
  problem?: string;
}

export interface BuildServiceOptions {
  cluster: ByoCluster;
  engine: BuildEngine;
  store: BuildStore;
  integrations: ScmIntegrationRegistry;
  githubCredentialsProvider: GithubCredentialsProvider;
  logger: LoggerService;
  pollSeconds: number;
  now?: () => Date;
  /** Replaced in tests: a source address must be https. */
  sourceBranches?: typeof sourceBranches;
}

/** A change of build.yaml, such as another VITE_API_URL, also needs a build. */
const hashOf = (config: BuildConfig) =>
  createHash('sha256')
    .update(JSON.stringify(config))
    .digest('hex')
    .slice(0, 16);
const finished = (b: Build) =>
  b.status === 'succeeded' || b.status === 'failed';
const messageOf = (e: unknown) =>
  e instanceof Error ? e.message : 'Unknown error';

/** Builds the apps that have a dev/<app>/build.yaml in their team's GitOps repository. */
export class BuildService {
  /** What was read last from each team's GitOps repository. */
  private readonly seen = new Map<
    string,
    { url: string; commit?: string; apps: Map<string, BuiltApp> }
  >();
  private readonly polled = new Map<string, number>();

  constructor(private readonly o: BuildServiceOptions) {}

  private now() {
    return this.o.now?.() ?? new Date();
  }

  private async team(name: string): Promise<ByoTeam> {
    const team = await this.o.cluster.getTeam(name);
    if (!team) throw new NotFoundError(`There is no team ${name}`);
    return team;
  }

  /** One round for all teams. A problem of one team or app never stops the others. */
  async tick() {
    const queue = await this.o.cluster.listTeams();
    await Promise.all(
      Array.from({ length: TEAMS_AT_ONCE }, async () => {
        for (let team = queue.shift(); team; team = queue.shift()) {
          try {
            await this.follow(team);
            await this.poll(team);
          } catch (e) {
            this.o.logger.warn(`Builds of team ${team.name}: ${messageOf(e)}`);
          }
        }
      }),
    );
  }

  /** Updates builds that run, and deploys the ones that are done. */
  private async follow(team: ByoTeam) {
    const { store, engine } = this.o;
    for (const build of await store.open(team.name)) {
      if (!finished(build)) {
        const state = await engine.state(team.name, build.id);
        if (!state) {
          await store.update(build.id, {
            status: 'failed',
            message: 'The build disappeared before it ended',
            finishedAt: this.now(),
          });
          continue;
        }
        const { id: _, ...change } = state;
        const known = Object.fromEntries(
          Object.entries(change).filter(([, v]) => v !== undefined),
        );
        await store.update(build.id, {
          step: undefined,
          message: undefined,
          ...known,
        });
        Object.assign(build, known);
        if (state.status === 'failed') {
          this.o.logger.info(
            `Build ${build.id} of ${team.name}/${build.app} failed at ${
              state.step ?? 'the start'
            }`,
          );
        }
      }
      if (build.status === 'succeeded') await this.deploy(team, build);
    }
  }

  private async apps(team: ByoTeam): Promise<Map<string, BuiltApp>> {
    const url = team.gitopsRepoUrl;
    const last = this.seen.get(team.name);
    const login = await gitopsLogin({ ...this.o, team });
    const { branches, defaultBranch } = await GitopsRepo.branches(url, login);
    const commit = defaultBranch && branches.get(defaultBranch);
    if (last && last.url === url && last.commit === commit) return last.apps;
    const apps = new Map<string, BuiltApp>();
    if (commit) {
      await GitopsRepo.open(url, login, async repo => {
        for (const app of (await repo.folders(ENV)).slice(0, MAX_APPS)) {
          if (!APP_NAME_PATTERN.test(app)) continue;
          const text = await repo.readFile(
            `${ENV}/${app}/build.yaml`,
            MAX_BUILD_FILE,
          );
          if (text === undefined) continue;
          try {
            apps.set(app, { config: readBuildFile(text, team) });
          } catch (e) {
            apps.set(app, { problem: messageOf(e) });
          }
        }
      });
    }
    this.seen.set(team.name, { url, commit, apps });
    return apps;
  }

  /** Starts a build for every app whose branch has a commit that was not built yet. */
  private async poll(team: ByoTeam) {
    const now = this.now().getTime();
    const last = this.polled.get(team.name) ?? 0;
    if (now - last < this.o.pollSeconds * 1000) return;
    this.polled.set(team.name, now);
    // One build per team at a time: the cluster runs few at once, and other teams wait too.
    if ((await this.o.store.open(team.name)).some(b => !finished(b))) return;
    for (const [app, { config }] of await this.apps(team)) {
      if (!config) continue;
      try {
        const builds = await this.o.store.list(team.name, app, 50);
        const commit = await this.newest(team, config);
        const hash = hashOf(config);
        if (builds.some(b => b.commit === commit && b.config === hash))
          continue;
        await this.start(team, app, config, commit, 'push');
        return;
      } catch (e) {
        this.o.logger.warn(`Source of ${team.name}/${app}: ${messageOf(e)}`);
      }
    }
  }

  /** Newest commit of the app's branch. */
  private async newest(team: ByoTeam, config: BuildConfig): Promise<string> {
    const { repo, branch } = config.source;
    const login = await sourceLogin({
      team: team.name,
      url: repo,
      cluster: this.o.cluster,
    });
    const { branches } = await (this.o.sourceBranches ?? sourceBranches)(
      repo,
      login,
    );
    const commit = branches.get(branch);
    if (!commit) throw new InputError(`${repo} has no branch ${branch}`);
    return commit;
  }

  private async start(
    team: ByoTeam,
    app: string,
    config: BuildConfig,
    commit: string,
    trigger: Build['trigger'],
    requestedBy?: string,
  ): Promise<Build> {
    const id = await this.o.engine.start({
      team: team.name,
      app,
      config,
      registries: team.registries,
    });
    const build: Build = {
      id,
      team: team.name,
      app,
      commit,
      branch: config.source.branch,
      config: hashOf(config),
      trigger,
      requestedBy,
      status: 'queued',
      createdAt: this.now(),
    };
    await this.o.store.add(build);
    this.o.logger.info(
      `Started build ${id} of ${team.name}/${app} at ${commit.slice(0, 12)} (${
        requestedBy ?? trigger
      })`,
    );
    return build;
  }

  /** Writes the new version to dev/<app>/values.yaml. The first one also turns the deployment on. */
  private async deploy(team: ByoTeam, build: Build) {
    const { store, integrations, logger } = this.o;
    const { app, tag, digest, id } = build;
    if (!tag || !digest) {
      await store.update(id, {
        deploy: 'skipped',
        deployNote: 'The build gave no version',
      });
      return;
    }
    const newer = (await store.list(team.name, app)).find(
      b => b.deploy === 'committed' && b.createdAt > build.createdAt,
    );
    if (newer) {
      await store.update(id, {
        deploy: 'skipped',
        deployNote: `Build ${newer.id} is newer`,
      });
      return;
    }
    const login = await gitopsLogin({ ...this.o, team });
    if (!login) {
      await store.update(id, {
        deployNote:
          'The portal has no login for the GitOps repository. Enter one in the form, and this version is deployed.',
      });
      return;
    }
    const message = `feat(${ENV}): deploy ${app} ${tag}\n\nBuilt from commit ${build.commit}.`;
    const change = (repo: GitopsRepo) =>
      this.versionFiles(repo, app, tag, digest);
    const commit = async () =>
      GitopsRepo.open(team.gitopsRepoUrl, login, async repo => {
        const files = await change(repo);
        if (files) await repo.pushCommit(files, message);
      });
    try {
      try {
        await commit();
      } catch (e) {
        if ((e as Error)?.name !== 'ConflictError') throw e;
        await commit(); // someone else pushed at the same moment
      }
      await store.update(id, { deploy: 'committed', deployNote: undefined });
      logger.info(`Deployed ${team.name}/${app} ${tag}`);
      return;
    } catch (e) {
      const { name } = (e as Error) ?? {};
      if (name === 'ServiceUnavailableError') throw e; // next round
      if (name !== 'ConflictError') {
        await store.update(id, { deploy: 'skipped', deployNote: messageOf(e) });
        return;
      }
    }
    // A branch rule forbids commits, so a person has to merge.
    const branch = `deploy-${app}-${ENV}-${tag}`;
    let address: string | undefined;
    try {
      address = await GitopsRepo.open(team.gitopsRepoUrl, login, async repo => {
        const files = await change(repo);
        if (!files) return undefined;
        await repo.pushBranch({ branch, files, message });
        return openPullRequest({
          url: repo.url,
          login,
          integrations,
          branch,
          base: repo.defaultBranch,
          title: `Deploy ${app} ${tag} to ${ENV}`,
          body: `Anchorlane built **${app}** from commit \`${build.commit}\`. Merging this deploys it to ${ENV}.`,
        });
      });
    } catch (e) {
      if (e instanceof ServiceUnavailableError) throw e;
      if (!(e instanceof ConflictError)) {
        await store.update(id, { deploy: 'skipped', deployNote: messageOf(e) });
        return;
      }
    }
    await store.update(id, {
      deploy: 'proposed',
      deployNote: address ?? `Merge the branch ${branch}`,
    });
  }

  /** The changed files; undefined when this version is already there. */
  private async versionFiles(
    repo: GitopsRepo,
    app: string,
    tag: string,
    digest: string,
  ): Promise<Record<string, string> | undefined> {
    const file = `${ENV}/${app}/values.yaml`;
    const text = await repo.readFile(file, MAX_VALUES);
    if (text === undefined) {
      throw new InputError(`The GitOps repository has no ${file}`);
    }
    const values = readValues(text, file);
    const config = `${ENV}/${app}/config.yaml`;
    const files: Record<string, string> = {};
    if (
      values.getIn(['image', 'tag']) !== tag ||
      values.getIn(['image', 'digest']) !== digest
    ) {
      putValue(values, ['image', 'tag'], tag);
      putValue(values, ['image', 'digest'], digest);
      files[file] = values.toString({ lineWidth: 0 });
    }
    if ((await repo.readFile(config)) === undefined) {
      const name = YAML.stringify({ name: app }, { compat: 'yaml-1.1' });
      files[config] = `# Argo CD deploys a folder that has this file.\n${name}`;
    }
    return Object.keys(files).length > 0 ? files : undefined;
  }

  /** For the app's page. */
  async overview(teamName: string, app: string) {
    const team = await this.team(teamName);
    const found = (await this.apps(team)).get(app);
    if (!found) {
      throw new NotFoundError(`Anchorlane does not build ${teamName}/${app}`);
    }
    return {
      source: found.config?.source,
      image: found.config?.image,
      problem: found.problem,
      builds: await this.o.store.list(teamName, app),
    };
  }

  /** "Build now": also when the commit was built before. */
  async buildNow(teamName: string, app: string, user: string): Promise<Build> {
    const team = await this.team(teamName);
    const found = (await this.apps(team)).get(app);
    if (!found) {
      throw new NotFoundError(`Anchorlane does not build ${teamName}/${app}`);
    }
    if (!found.config) {
      throw new InputError(`Correct build.yaml first: ${found.problem}`);
    }
    const running = (await this.o.store.list(teamName, app)).find(
      b => !finished(b),
    );
    if (running) {
      throw new ConflictError(`Build ${running.id} is still running`);
    }
    const commit = await this.newest(team, found.config);
    return this.start(team, app, found.config, commit, 'manual', user);
  }

  async log(team: string, app: string, id: string, step: Step) {
    if (!(await this.o.store.get(team, app, id))) {
      throw new NotFoundError('There is no such build');
    }
    return this.o.engine.log(team, id, step);
  }
}
