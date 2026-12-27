import { ConflictError, InputError, NotAllowedError } from '@backstage/errors';
import {
  createTemplateAction,
  parseRepoUrl,
} from '@backstage/plugin-scaffolder-node';
import {
  ByoTeam,
  changeTeamFile,
  checkTeamName,
  gitHostKind,
  githubAppLogin,
  gitopsAddress,
  GitopsRepo,
  memberName,
  openPullRequest,
  registryAddress,
  sameRepo,
  sourceBranches,
  sourcePattern,
  TeamSettings,
  writeTeamFile,
} from '@internal/plugin-anchor-byo-node';
import {
  DefaultGithubCredentialsProvider,
  ScmIntegrations,
} from '@backstage/integration';
import { readGitopsSettings } from '../../config';
import { parseInput, ZodImpl } from '../../lib/input';
import { commitTaskTrailer } from '../../lib/ownership';
import { mayWriteTeam } from '../../lib/repoCredential';
import { byoContext, ByoActionOptions } from './context';

export const BYO_CHECK_TEAM_ID = 'anchor:byo:check-team';
export const BYO_ADD_TEAM_ID = 'anchor:byo:add-team';
export const BYO_UPDATE_TEAM_ID = 'anchor:byo:update-team';

/** Registries that everyone shares: without a path, a team could run anyone's images. */
const SHARED_REGISTRIES = [
  'docker.io',
  'ghcr.io',
  'quay.io',
  'registry.gitlab.com',
  'public.ecr.aws',
];

const text = (max: number) => (z: ZodImpl) => z.string().trim().min(1).max(max);
const list = (what: string) => (z: ZodImpl) =>
  z.array(z.string().max(500)).max(50).nullish().describe(what);

const newTeam = {
  name: text(30),
  description: text(200),
  members: list('Users of the portal, as entity references'),
  sources: list('Accounts, groups or repositories that code may come from'),
  registries: list('Registries that images may come from'),
  gitopsRepoUrl: (z: ZodImpl) =>
    z
      .string()
      .max(500)
      .nullish()
      .describe(
        'Repository for the settings of its apps. Leave it out to have one created.',
      ),
};

const registry = (address: string) => {
  const found = registryAddress(address);
  if (SHARED_REGISTRIES.includes(found)) {
    throw new InputError(
      `${found} is shared by everyone. Add your account, such as ${found}/acme.`,
    );
  }
  return found;
};
const mapped = (items: string[] | null | undefined, f: (s: string) => string) =>
  (items ?? []).filter(item => item.trim()).map(f);

function teamContext(options: ByoActionOptions) {
  const byo = byoContext(options);
  const { config } = options;
  const integrations =
    options.integrations ?? ScmIntegrations.fromConfig(config);
  const provider =
    options.githubCredentialsProvider ??
    DefaultGithubCredentialsProvider.fromIntegrations(integrations);

  /** Repository with teams/*.yaml, and the login of the GitHub App for it. */
  const platform = async () => {
    const url = config.getOptionalString('anchor.byo.configRepo');
    if (!url) {
      throw new InputError(
        'Teams cannot be changed here: anchor.byo.configRepo is not set',
      );
    }
    const login = await githubAppLogin(url, integrations, provider);
    if (!login) {
      throw new InputError(
        `The Anchorlane GitHub App may not write to ${url}. The platform team can add this repository to the App.`,
      );
    }
    return { url, login };
  };

  /** Address of the repository that the portal creates for a team without one. */
  const created = (name: string) => {
    const { owner, host } = parseRepoUrl(
      readGitopsSettings(config, { allowDefaults: false }).repoUrl,
      integrations,
    );
    return {
      url: `https://${host}/${owner}/${name}-gitops.git`,
      repoUrl: `${host}?owner=${owner}&repo=${name}-gitops`,
    };
  };

  const requireFreeRepo = (url: string, teams: ByoTeam[], own?: string) => {
    const other = teams.find(
      t => t.name !== own && sameRepo(t.gitopsRepoUrl, url),
    );
    if (other) {
      throw new InputError(
        `${url} already holds the settings of team ${other.name}. Every team needs its own.`,
      );
    }
    const shared = config.getOptionalString('anchor.byo.configRepo');
    if (shared && sameRepo(shared, url)) {
      throw new InputError(`${url} belongs to the platform`);
    }
  };

  /**
   * Folders with apps, if the portal can read them. It asks only the hosts that it is set up for:
   * nobody has approved this address yet.
   */
  const appsIn = async (url: string, team?: ByoTeam) => {
    if (gitHostKind(url, integrations) === 'other') return undefined;
    const login =
      (await githubAppLogin(url, integrations, provider)) ??
      (team && sameRepo(team.gitopsRepoUrl, url)
        ? await byo.login(team).catch(() => undefined)
        : undefined);
    const { branches } = await sourceBranches(url, login);
    if (branches.size === 0) {
      throw new InputError(
        `${url} is empty. Give it a first commit, such as a README.`,
      );
    }
    return GitopsRepo.open(url, login, async repo => [
      ...(await repo.folders('dev')).map(app => `dev/${app}`),
      ...(await repo.folders('prod')).map(app => `prod/${app}`),
    ]);
  };

  const propose = async (
    ctx: { logger: { info(m: string): unknown }; task?: { id?: string } },
    options2: {
      branch: string;
      title: string;
      /** Undefined: there is nothing to change. */
      change: (
        repo: GitopsRepo,
      ) => Promise<{ files: Record<string, string>; body: string }>;
    },
  ) => {
    const { url, login } = await platform();
    const { branch, title, change } = options2;
    return GitopsRepo.open(
      url,
      login,
      async repo => {
        const { files, body } = await change(repo);
        const trailer = ctx.task?.id
          ? `\n\n${commitTaskTrailer(ctx.task.id)}`
          : '';
        await repo.pushBranch({
          branch,
          files,
          message: `feat(teams): ${title}${trailer}`,
        });
        try {
          const address = await openPullRequest({
            url,
            login,
            integrations,
            branch,
            base: repo.defaultBranch,
            title,
            body,
          });
          ctx.logger.info(`Opened ${address}`);
          return address ?? '';
        } catch (e) {
          await repo.deleteBranch(branch).catch(() => {});
          throw e;
        }
      },
      true,
    );
  };

  return {
    byo,
    integrations,
    platform,
    created,
    requireFreeRepo,
    appsIn,
    propose,
  };
}

const settingsText = (team: TeamSettings) => [
  `| | |`,
  `|---|---|`,
  `| Members | ${team.members.join(', ')} |`,
  `| Code may come from | ${team.sourcePatterns
    .map(s => `\`${s}\``)
    .join('<br>')} |`,
  `| Settings of its apps | \`${team.gitopsRepoURL}\` |`,
  `| Images may come from | ${team.registries
    .map(r => `\`${r}\``)
    .join('<br>')} |`,
];
const APPROVAL =
  'Approving this lets these people run code from these places in the cluster, and lets the portal send the logins they enter to these addresses.';

/** Checks a new team before anything is created. */
export function createByoCheckTeamAction(options: ByoActionOptions) {
  const t = teamContext(options);
  return createTemplateAction({
    id: BYO_CHECK_TEAM_ID,
    description:
      'Checks that a new team can be proposed: a free name, valid addresses, a GitOps repository ' +
      'that no other team uses, and that the portal may write to the repository with the team ' +
      'files. Read-only. Supports dry-run (checks the input only).',
    supportsDryRun: true,
    schema: {
      input: newTeam,
      output: {
        team: z => z.record(z.unknown()).describe('The checked settings'),
        createRepoUrl: z =>
          z
            .string()
            .describe(
              'Repository to create, for publish:github; empty for none',
            ),
      },
    },
    async handler(ctx) {
      const input = parseInput(newTeam, ctx.input);
      if (!ctx.isDryRun && !ctx.user?.ref) {
        throw new NotAllowedError('Sign in to set up a team');
      }
      const name = checkTeamName(input.name);
      const members = mapped(input.members, memberName);
      const sourcePatterns = mapped(input.sources, sourcePattern);
      const registries = mapped(input.registries, registry);
      if (members.length === 0) throw new InputError('A team needs a member');
      if (sourcePatterns.length === 0) {
        throw new InputError('Say where the code of the team comes from');
      }
      if (registries.length === 0) {
        throw new InputError('Say where the images of the team are stored');
      }
      const own = input.gitopsRepoUrl?.trim();
      const repo = own ? undefined : t.created(name);
      const team: TeamSettings = {
        name,
        description: input.description,
        members,
        gitopsRepoURL: own ? gitopsAddress(own) : repo!.url,
        sourcePatterns,
        registries,
      };
      ctx.output('team', team as unknown as Record<string, never>);
      ctx.output('createRepoUrl', repo?.repoUrl ?? '');
      if (ctx.isDryRun) return;

      const teams = await t.byo.cluster.listTeams();
      if (teams.some(other => other.name === name)) {
        throw new ConflictError(
          `There is a team ${name} already. Use "Change a team".`,
        );
      }
      t.requireFreeRepo(team.gitopsRepoURL, teams);
      const { url, login } = await t.platform();
      const { branches } = await GitopsRepo.branches(url, login);
      if (branches.has(`team-${name}`)) {
        throw new ConflictError(
          `A team ${name} is already waiting for approval: ${url} has a branch team-${name}`,
        );
      }
      if (own) await t.appsIn(team.gitopsRepoURL);
      ctx.logger.info(`Team ${name} can be proposed`);
    },
  });
}

const settingsShape = {
  team: (z: ZodImpl) =>
    z
      .object({
        name: z.string(),
        description: z.string().optional(),
        members: z.array(z.string()),
        gitopsRepoURL: z.string(),
        sourcePatterns: z.array(z.string()),
        registries: z.array(z.string()),
      })
      .strict(),
};
const output = {
  pullRequestUrl: (z: ZodImpl) =>
    z.string().describe('Address of the pull request for the platform team'),
};

/** Proposes the file of a new team to the platform team. */
export function createByoAddTeamAction(options: ByoActionOptions) {
  const t = teamContext(options);
  return createTemplateAction({
    id: BYO_ADD_TEAM_ID,
    description:
      'Opens a pull request with teams/<name>.yaml for the platform team. The team exists when it ' +
      'is merged. Takes the output of anchor:byo:check-team. Supports dry-run (shows the file).',
    supportsDryRun: true,
    schema: { input: settingsShape, output },
    async handler(ctx) {
      const { team } = parseInput(settingsShape, ctx.input);
      if (!ctx.isDryRun && !ctx.user?.ref) {
        throw new NotAllowedError('Sign in to set up a team');
      }
      // Checked again: this action can be called without the one before it.
      const checked: TeamSettings = {
        name: checkTeamName(team.name),
        description: team.description,
        members: team.members.map(memberName),
        gitopsRepoURL: gitopsAddress(team.gitopsRepoURL),
        sourcePatterns: team.sourcePatterns.map(sourcePattern),
        registries: team.registries.map(registry),
      };
      const file = `teams/${checked.name}.yaml`;
      const content = writeTeamFile(checked);
      if (ctx.isDryRun) {
        ctx.logger.info(`${file}:\n${content}`);
        ctx.output('pullRequestUrl', '');
        return;
      }
      t.requireFreeRepo(checked.gitopsRepoURL, await t.byo.cluster.listTeams());
      const address = await t.propose(ctx, {
        branch: `team-${checked.name}`,
        title: `Set up team ${checked.name}`,
        change: async repo => {
          if ((await repo.readFile(file)) !== undefined) {
            throw new ConflictError(`${file} exists already`);
          }
          return {
            files: { [file]: content },
            body: [
              `${ctx.user!.ref} asks for the team **${checked.name}**.`,
              '',
              ...settingsText(checked),
              '',
              APPROVAL,
              '',
              'Opened by the Anchorlane portal.',
            ].join('\n'),
          };
        },
      });
      ctx.output('pullRequestUrl', address);
    },
  });
}

const updateShape = {
  team: text(30),
  description: (z: ZodImpl) => z.string().trim().max(200).nullish(),
  gitopsRepoUrl: (z: ZodImpl) => z.string().max(500).nullish(),
  addMembers: list('Users to add, as entity references'),
  removeMembers: list('User names to remove'),
  addSources: list('Accounts, groups or repositories to add'),
  removeSources: list('Sources to remove, as they are in the list'),
  addRegistries: list('Registries to add'),
  removeRegistries: list('Registries to remove, as they are in the list'),
};

/** Proposes a change of a team's file to the platform team. */
export function createByoUpdateTeamAction(options: ByoActionOptions) {
  const t = teamContext(options);
  return createTemplateAction({
    id: BYO_UPDATE_TEAM_ID,
    description:
      'Opens a pull request that changes teams/<name>.yaml: only the given fields. Members of the ' +
      'team and the platform team may use it. A new GitOps repository must already hold the ' +
      'folders of all apps. Supports dry-run (checks the input only).',
    supportsDryRun: true,
    schema: { input: updateShape, output },
    async handler(ctx) {
      const input = parseInput(updateShape, ctx.input);
      const name = checkTeamName(input.team);
      const change = {
        description: input.description || undefined,
        gitopsRepoURL: input.gitopsRepoUrl?.trim()
          ? gitopsAddress(input.gitopsRepoUrl)
          : undefined,
        add: {
          members: mapped(input.addMembers, memberName),
          sourcePatterns: mapped(input.addSources, sourcePattern),
          registries: mapped(input.addRegistries, registry),
        },
        remove: {
          members: mapped(input.removeMembers, memberName),
          sourcePatterns: mapped(input.removeSources, s => s.trim()),
          registries: mapped(input.removeRegistries, s => s.trim()),
        },
      };
      if (ctx.isDryRun) {
        ctx.logger.info(`Dry run: would change team ${name}`);
        ctx.output('pullRequestUrl', '');
        return;
      }
      const platformGroup =
        options.config.getOptionalString('anchor.secrets.platformGroup') ??
        'platform';
      if (!mayWriteTeam(ctx.user?.entity, name, platformGroup)) {
        throw new NotAllowedError(`You are not a member of team ${name}`);
      }
      const team = await t.byo.team(name);
      if (
        change.gitopsRepoURL &&
        !sameRepo(change.gitopsRepoURL, team.gitopsRepoUrl)
      ) {
        t.requireFreeRepo(
          change.gitopsRepoURL,
          await t.byo.cluster.listTeams(),
          name,
        );
        const now = (await t.appsIn(team.gitopsRepoUrl, team)) ?? [];
        const next = await t.appsIn(change.gitopsRepoURL);
        const missing = now.filter(app => next && !next.includes(app));
        if (missing.length > 0) {
          throw new InputError(
            `Copy the folders of all apps to the new repository first, or they are deleted. Missing: ${missing.join(
              ', ',
            )}`,
          );
        }
      }
      const file = `teams/${name}.yaml`;
      const address = await t.propose(ctx, {
        branch: `team-${name}-${(ctx.task?.id ?? 'change').slice(0, 8)}`,
        title: `Change team ${name}`,
        change: async repo => {
          const old = await repo.readFile(file);
          if (old === undefined) {
            throw new InputError(
              `Team ${name} has no file ${file}, so it can only be changed by hand`,
            );
          }
          const { text: next, done } = changeTeamFile(old, change);
          if (done.length === 0) throw new InputError('Nothing to change');
          return {
            files: { [file]: next },
            body: [
              `${ctx.user!.ref} asks to change the team **${name}**:`,
              '',
              ...done.map(line => `- ${line}`),
              '',
              APPROVAL,
              '',
              'Opened by the Anchorlane portal.',
            ].join('\n'),
          };
        },
      });
      ctx.output('pullRequestUrl', address);
    },
  });
}
