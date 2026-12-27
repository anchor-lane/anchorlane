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
import { createHash, randomBytes } from 'crypto';
import YAML from 'yaml';
import { BuildEngine, Step } from './engine';
import { Build, BuildStore } from './store';

const TEAMS_AT_ONCE = 4;
/** Time for the sources of one team in one round, so that a slow Git host holds up nobody else. */
const TEAM_BUDGET_MS = 60_000;
/** The page of an app asks often. */
const FRESH_MS = 15_000;
/** A Workflow appears a moment after its row. */
const START_GRACE_MS = 60_000;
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
    { key: string; commit?: string; apps: Map<string, BuiltApp>; at: number }
  >();
  private readonly reading = new Map<string, Promise<Map<string, BuiltApp>>>();
  /** Where the next round goes on, by team. */
  private readonly cursor = new Map<string, number>();
  /** Starts of one team run one after another. */
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly polled = new Map<string, number>();

  constructor(private readonly o: BuildServiceOptions) {}

  private now() {
    return this.o.now?.() ?? new Date();
  }

  private async exclusive<T>(team: string, run: () => Promise<T>): Promise<T> {
    const before = this.locks.get(team) ?? Promise.resolve();
    const result = before.then(run);
    this.locks.set(
      team,
      result.catch(() => {}),
    );
    return result;
  }

  /** The build that this team has in the queue or running. Only one: other teams wait too. */
  private async active(team: string) {
    return (await this.o.store.open(team)).find(b => !finished(b));
  }

  private async team(name: string): Promise<ByoTeam> {
    const team = await this.o.cluster.getTeam(name);
    if (!team) throw new NotFoundError(`There is no team ${name}`);
    return team;
  }

  /** One round for all teams. A problem of one team or app never stops the others. */
  async tick(signal?: AbortSignal) {
    const queue = await this.o.cluster.listTeams();
    await Promise.all(
      Array.from({ length: TEAMS_AT_ONCE }, async () => {
        for (let team = queue.shift(); team; team = queue.shift()) {
          if (signal?.aborted) return;
          try {
            await this.follow(team);
            await this.poll(team, signal);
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
          const age = this.now().getTime() - build.createdAt.getTime();
          if (age < START_GRACE_MS) continue;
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

  /** The apps to build. A page may use an answer that is a few seconds old. */
  private apps(team: ByoTeam, maxAge = 0): Promise<Map<string, BuiltApp>> {
    const last = this.seen.get(team.name);
    if (last && this.now().getTime() - last.at < maxAge) {
      return Promise.resolve(last.apps);
    }
    const running = this.reading.get(team.name);
    if (running) return running;
    const reading = this.readApps(team).finally(() =>
      this.reading.delete(team.name),
    );
    this.reading.set(team.name, reading);
    return reading;
  }

  private async readApps(team: ByoTeam): Promise<Map<string, BuiltApp>> {
    const url = team.gitopsRepoUrl;
    // What the team may use belongs to it: the platform team can change that without a commit here.
    const key = JSON.stringify([url, team.sourceRepos, team.registries]);
    const at = this.now().getTime();
    const last = this.seen.get(team.name);
    const login = await gitopsLogin({ ...this.o, team });
    const { branches, defaultBranch } = await GitopsRepo.branches(url, login);
    const commit = defaultBranch && branches.get(defaultBranch);
    if (last && last.key === key && last.commit === commit) {
      last.at = at;
      return last.apps;
    }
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
    this.seen.set(team.name, { key, commit, apps, at });
    return apps;
  }

  /** Starts a build for the next app whose branch has a commit that was not built yet. */
  private async poll(team: ByoTeam, signal?: AbortSignal) {
    const { name } = team;
    const now = this.now().getTime();
    if (now - (this.polled.get(name) ?? 0) < this.o.pollSeconds * 1000) return;
    this.polled.set(name, now);
    if (await this.active(name)) return;
    const deadline = performance.now() + TEAM_BUDGET_MS;
    const sources = new Map<string, Promise<Map<string, string>>>();
    const apps = [...(await this.apps(team))];
    const first = this.cursor.get(name) ?? 0;
    for (let i = 0; i < apps.length; i++) {
      const at = (first + i) % apps.length;
      this.cursor.set(name, at);
      if (signal?.aborted || performance.now() > deadline) return;
      const [app, { config }] = apps[at];
      if (!config) continue;
      try {
        const commit = await this.newest(team, config, sources);
        const hash = hashOf(config);
        const builds = await this.o.store.list(name, app, 50);
        if (builds.some(b => b.commit === commit && b.config === hash)) {
          continue;
        }
        const started = await this.exclusive(name, async () => {
          if (await this.active(name)) return false;
          await this.start(team, app, config, commit, 'push');
          return true;
        });
        if (started) {
          this.cursor.set(name, at + 1);
          return;
        }
      } catch (e) {
        this.o.logger.warn(`Source of ${name}/${app}: ${messageOf(e)}`);
      }
    }
  }

  /** Newest commit of the app's branch. */
  private async newest(
    team: ByoTeam,
    config: BuildConfig,
    /** Answers of this round: several apps may be in one repository. */
    known = new Map<string, Promise<Map<string, string>>>(),
  ): Promise<string> {
    const { repo, branch } = config.source;
    let reading = known.get(repo);
    if (!reading) {
      reading = sourceLogin({
        team: team.name,
        url: repo,
        cluster: this.o.cluster,
      })
        .then(login => (this.o.sourceBranches ?? sourceBranches)(repo, login))
        .then(found => found.branches);
      known.set(repo, reading);
    }
    const commit = (await reading).get(branch);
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
    const id = `${app}-${randomBytes(4).toString('hex')}`;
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
    // First the row: a build that nobody knows about would never be deployed.
    await this.o.store.add(build);
    try {
      await this.o.engine.start({
        name: id,
        team: team.name,
        app,
        config,
        registries: team.registries,
      });
    } catch (e) {
      await this.o.store.update(id, {
        status: 'failed',
        message: 'The cluster did not accept the build',
        finishedAt: this.now(),
      });
      throw e;
    }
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
    const found = (await this.apps(team, FRESH_MS)).get(app);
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
    const { config } = found;
    const commit = await this.newest(team, config);
    return this.exclusive(teamName, async () => {
      const running = await this.active(teamName);
      if (running) {
        throw new ConflictError(
          `Team ${teamName} has a build that is not finished: ${running.app}. Wait for it.`,
        );
      }
      return this.start(team, app, config, commit, 'manual', user);
    });
  }

  async log(team: string, app: string, id: string, step: Step) {
    if (!(await this.o.store.get(team, app, id))) {
      throw new NotFoundError('There is no such build');
    }
    return this.o.engine.log(team, id, step);
  }
}
