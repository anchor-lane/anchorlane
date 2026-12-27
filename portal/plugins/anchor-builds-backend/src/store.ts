import { Knex } from 'knex';

export type BuildStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface Build {
  /** Name of the Workflow. */
  id: string;
  team: string;
  app: string;
  commit: string;
  branch: string;
  /** Hash of the build.yaml it was built with. */
  config: string;
  trigger: 'push' | 'manual';
  requestedBy?: string;
  status: BuildStatus;
  /** The step that runs, or that failed. */
  step?: string;
  message?: string;
  tag?: string;
  digest?: string;
  /**
   * What became of the new version. `committed`: on the main branch of the GitOps repository.
   * `proposed`: in a pull request, because a branch rule forbids commits. `skipped`: a newer build
   * was deployed first.
   */
  deploy?: 'committed' | 'proposed' | 'skipped';
  deployNote?: string;
  createdAt: Date;
  finishedAt?: Date;
}

const KEPT_PER_APP = 50;

const COLUMNS: Record<keyof Build, string> = {
  id: 'id',
  team: 'team',
  app: 'app',
  commit: 'commit',
  branch: 'branch',
  config: 'config',
  trigger: 'trigger',
  requestedBy: 'requested_by',
  status: 'status',
  step: 'step',
  message: 'message',
  tag: 'tag',
  digest: 'digest',
  deploy: 'deploy',
  deployNote: 'deploy_note',
  createdAt: 'created_at',
  finishedAt: 'finished_at',
};

const toRow = (build: Partial<Build>) =>
  Object.fromEntries(
    Object.entries(build).map(([key, value]) => [
      COLUMNS[key as keyof Build],
      value ?? null,
    ]),
  );

function fromRow(row: Record<string, unknown>): Build {
  const build = Object.fromEntries(
    Object.entries(COLUMNS).map(([key, column]) => [
      key,
      row[column] ?? undefined,
    ]),
  ) as unknown as Build;
  return {
    ...build,
    createdAt: new Date(build.createdAt),
    finishedAt: build.finishedAt && new Date(build.finishedAt),
  };
}

/** History of builds. The Workflows themselves are deleted after a few days. */
export class BuildStore {
  constructor(private readonly db: Knex) {}

  async add(build: Build) {
    await this.db('builds').insert(toRow(build));
    const old = await this.db('builds')
      .where({ team: build.team, app: build.app })
      .orderBy('created_at', 'desc')
      .offset(KEPT_PER_APP)
      .limit(1000)
      .select('id');
    if (old.length > 0) {
      await this.db('builds')
        .whereIn(
          'id',
          old.map(o => o.id),
        )
        .delete();
    }
  }

  async update(id: string, change: Partial<Build>) {
    await this.db('builds').where({ id }).update(toRow(change));
  }

  /** Newest first. */
  async list(team: string, app: string, limit = 20): Promise<Build[]> {
    const rows = await this.db('builds')
      .where({ team, app })
      .orderBy('created_at', 'desc')
      .limit(limit);
    return rows.map(fromRow);
  }

  async get(team: string, app: string, id: string): Promise<Build | undefined> {
    const row = await this.db('builds').where({ team, app, id }).first();
    return row && fromRow(row);
  }

  /** Builds of a team that still need attention: not finished, or finished and not deployed. */
  async open(team: string): Promise<Build[]> {
    const rows = await this.db('builds')
      .where({ team })
      .where(q =>
        q
          .whereIn('status', ['queued', 'running'])
          .orWhere(p => p.where({ status: 'succeeded' }).whereNull('deploy')),
      )
      .orderBy('created_at', 'desc');
    return rows.map(fromRow);
  }
}
