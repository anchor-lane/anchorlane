import { InputError, NotFoundError } from '@backstage/errors';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import {
  envSecretName,
  matchRegistry,
} from '@internal/plugin-anchor-byo-common';
import { GitopsRepo } from '@internal/plugin-anchor-byo-node';
import { createHash } from 'crypto';
import {
  Document,
  isMap,
  isScalar,
  Pair,
  parseDocument,
  Scalar,
  YAMLMap,
} from 'yaml';
import { z } from 'zod/v3';
import { parseInput, ZodImpl } from '../../lib/input';
import {
  AppEnv,
  appName,
  envSettings,
  imageTag,
  PATH,
  secretComment,
  settingsProblems,
  teamName,
} from './app';
import { byoContext, ByoActionOptions } from './context';

export const BYO_UPDATE_APP_ID = 'anchor:byo:update-app';
/** The line of values.yaml that secretComment writes. */
const SECRET_COMMENT =
  /^(# ?)The Secret \S+ was entered in the portal and holds: .*$/m;

/** Names that YAML 1.1 reads as true or false. */
const YAML_1_1_WORD = /^(y|n|yes|no|on|off|true|false)$/i;
/** Old values that may be shown in the pull request: they cannot end the code quotes. */
const SHOWN = /^[^`\r\n]{1,200}$/;

export const changeShape = (zod: ZodImpl) =>
  zod
    .object({
      tag: imageTag(zod).nullish().describe('New version of the image'),
      port: zod.number().int().min(1024).max(65535).nullish(),
      healthPath: zod.string().max(200).regex(PATH).nullish(),
      readinessPath: zod.string().max(200).regex(PATH).nullish(),
      metricsPath: zod.string().max(200).regex(PATH).nullish(),
      settings: envSettings(zod)
        .nullish()
        .describe('Settings to add or change. The others stay.'),
      remove: zod
        .array(zod.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/))
        .max(100)
        .nullish()
        .describe('Settings to remove. Only those that are not secret.'),
    })
    .strict()
    .describe('What to change. Everything left out stays as it is.');

export type ByoChange = z.output<ReturnType<typeof changeShape>>;

const inputShape = {
  team: teamName,
  name: appName,
  env: (zod: ZodImpl) => zod.enum(['dev', 'prod']).default('dev'),
  change: changeShape,
};

/** A few seconds of parsing at most: every other request waits for it. */
const MAX_VALUES = 64 * 1024;

export function readValues(text: string, file: string): Document {
  // The library's own check compares every key with every other one, which takes minutes for a file
  // of many keys. The sections that are edited here are checked below.
  const values = parseDocument(text, { uniqueKeys: false });
  if (values.errors.length > 0 || !isMap(values.contents)) {
    throw new InputError(`${file} is not a valid YAML file. Correct it first.`);
  }
  try {
    values.toJS();
  } catch {
    throw new InputError(`${file} uses too many YAML aliases. Write them out.`);
  }
  for (const section of [undefined, 'image', 'probes', 'metrics', 'env']) {
    const map = section ? values.get(section) : values.contents;
    if (!isMap(map)) continue;
    const keys = map.items.map(({ key }) => String(key));
    if (new Set(keys).size < keys.length) {
      throw new InputError(
        `${file} has the same key twice${
          section ? ` under ${section}` : ''
        }. Correct it first.`,
      );
    }
  }
  return values;
}

/**
 * Sets a value. Text is always in quotes: Helm reads YAML 1.1, where a bare `no` is false and
 * `1_000` is a number.
 */
function put(values: Document, path: string[], value: unknown) {
  const node = values.getIn(path, true);
  const map = values.getIn(path.slice(0, -1));
  if (isScalar(node)) {
    // A bare `no:` in a file that was written by hand would still be false for Helm.
    const name = isMap(map) && map.items.find(item => item.value === node)?.key;
    if (isScalar(name) && YAML_1_1_WORD.test(String(name.value))) {
      name.type = 'QUOTE_DOUBLE';
    }
    node.value = value; // keeps its comment
    if (typeof value === 'string') node.type = 'QUOTE_DOUBLE';
    return;
  }
  const scalar = values.createNode(value);
  if (isScalar(scalar) && typeof value === 'string') {
    scalar.type = 'QUOTE_DOUBLE';
  }
  const key = path[path.length - 1];
  const parent = path.slice(0, -1);
  if (!YAML_1_1_WORD.test(key)) values.setIn(path, scalar);
  else {
    values.deleteIn(path);
    const name = new Scalar(key);
    name.type = 'QUOTE_DOUBLE';
    if (!isMap(values.getIn(parent))) {
      values.setIn(parent, values.createNode({}));
    }
    (values.getIn(parent) as YAMLMap).add(new Pair(name, scalar));
  }
}

/**
 * Applies a change to values.yaml and says what it did. Everything else in the file stays, comments
 * included. The summary has the names of settings, never their values.
 */
export function applyChange(
  values: Document,
  change: ByoChange,
  app: { name: string; now: string },
): string[] {
  const done: string[] = [];
  const set = (path: string[], value: unknown, label: string) => {
    const old = values.getIn(path);
    if (old === value) return;
    put(values, path, value);
    const shown =
      ['string', 'number'].includes(typeof old) && SHOWN.test(String(old));
    done.push(`${label}: ${shown ? `\`${old}\` → ` : ''}\`${value}\``);
  };
  const { tag, port, healthPath, readinessPath, metricsPath, settings } =
    change;
  if (tag) {
    set(['image', 'tag'], tag, 'Version');
    // The chart prefers a digest to the version.
    if (values.hasIn(['image', 'digest'])) {
      values.deleteIn(['image', 'digest']);
      done.push(
        'Removed `image.digest`, which pinned the old image: the chart uses it instead of the version',
      );
    }
  }
  if (port) set(['port'], port, 'Port');
  if (healthPath) set(['probes', 'livenessPath'], healthPath, 'Health path');
  if (readinessPath) {
    set(['probes', 'readinessPath'], readinessPath, 'Readiness path');
  }
  if (metricsPath) set(['metrics', 'path'], metricsPath, 'Metrics path');

  const changed: string[] = [];
  for (const [key, value] of Object.entries(settings?.plain ?? {})) {
    if (values.getIn(['env', key]) === value) continue;
    put(values, ['env', key], value);
    changed.push(key);
  }
  if (changed.length > 0) done.push(`Settings: ${changed.join(', ')}`);

  const removed = (change.remove ?? []).filter(key =>
    values.hasIn(['env', key]),
  );
  const unknown = (change.remove ?? []).filter(key => !removed.includes(key));
  if (unknown.length > 0) {
    throw new InputError(
      `Not a setting in values.yaml: ${unknown.join(
        ', ',
      )}. Secret settings cannot be removed in the portal yet.`,
    );
  }
  for (const key of removed) values.deleteIn(['env', key]);
  if (removed.length > 0) done.push(`Removed settings: ${removed.join(', ')}`);

  const secretKeys = settings?.secretKeys ?? [];
  if (secretKeys.length > 0) {
    // A plain setting with the same name would win.
    for (const key of secretKeys) {
      if (values.hasIn(['env', key])) values.deleteIn(['env', key]);
    }
    const secret = envSecretName(app.name);
    const names = values.toJS().envFromSecret;
    if (!Array.isArray(names)) values.setIn(['envFromSecret'], [secret]);
    else if (!names.includes(secret)) values.addIn(['envFromSecret'], secret);
    put(values, ['secretsUpdatedAt'], app.now);
    done.push(`Secret settings, already stored: ${secretKeys.join(', ')}`);
  }
  if (
    values.hasIn(['env']) &&
    Object.keys(values.toJS().env ?? {}).length === 0
  ) {
    values.deleteIn(['env']);
  }
  return done;
}

/** Proposes a change of a team's own app in the team's GitOps repository. */
export function createByoUpdateAppAction(options: ByoActionOptions) {
  const byo = byoContext(options);

  return createTemplateAction({
    id: BYO_UPDATE_APP_ID,
    description:
      "Proposes a change of a team's own app: edits only the given fields of " +
      "<env>/<name>/values.yaml in the team's GitOps repository, on a new branch, and opens a pull " +
      'request where the host has them. Checks that a new version exists and that secret settings ' +
      'are stored. Fails when nothing would change. Supports dry-run (checks the input only).',
    supportsDryRun: true,
    schema: {
      input: inputShape,
      output: {
        branch: zod => zod.string().describe('The pushed branch'),
        pullRequestUrl: zod =>
          zod
            .string()
            .describe('Address of the pull request; empty on other hosts'),
        nextStep: zod => zod.string().describe('What the team does now'),
      },
    },
    async handler(ctx) {
      const {
        team: teamRef,
        name,
        env,
        change,
      } = parseInput(inputShape, ctx.input);
      const problems = settingsProblems(
        change.settings ?? {},
        `${teamRef}/${name}/${env}`,
      );
      if (problems.length > 0) {
        throw new InputError(
          problems.map(([key, message]) => `${key}: ${message}`).join('; '),
        );
      }
      byo.requireMember(ctx, teamRef);
      if (ctx.isDryRun) {
        ctx.logger.info(`Dry run: would change ${name} in ${env}`);
        ctx.output('branch', `update-${name}-dry-run`);
        ctx.output('pullRequestUrl', '');
        ctx.output('nextStep', 'Dry run: nothing was pushed.');
        return;
      }
      const team = await byo.team(teamRef);
      const login = await byo.login(team);
      const wanted = change.settings?.secretKeys ?? [];
      const secretKeys =
        wanted.length > 0
          ? await byo.secretKeys(team, name, env as AppEnv, wanted)
          : undefined;
      const now = new Date().toISOString();

      const { url, branch } = await GitopsRepo.open(
        team.gitopsRepoUrl,
        login,
        async repo => {
          const file = `${env}/${name}/values.yaml`;
          const text = await repo.readFile(file, MAX_VALUES);
          if (text === undefined) {
            throw new NotFoundError(
              `The GitOps repository of team ${team.name} has no ${file}.`,
            );
          }
          const values = readValues(text, file);
          const done = applyChange(values, change, { name, now });
          const updated = values
            .toString({ lineWidth: 0 })
            .replace(SECRET_COMMENT, (line, start) =>
              secretKeys ? start + secretComment(name, secretKeys) : line,
            );
          if (done.length === 0 || updated === text) {
            throw new InputError(
              `Nothing to change: ${file} already has these values.`,
            );
          }
          if (change.tag) {
            const repository = String(values.getIn(['image', 'repository']));
            const registry = matchRegistry(repository, team.registries);
            await byo.checkImage({
              repository,
              tag: change.tag,
              registries: team.registries,
              login: registry
                ? await byo.registryLogin(team, registry)
                : undefined,
            });
          }
          // The same change gets the same branch, so it cannot be proposed twice.
          const id = createHash('sha256')
            .update(`${repo.head}\n${updated}`)
            .digest('hex')
            .slice(0, 8);
          const target = `update-${name}-${env}-${id}`;
          const what = change.tag ? ` to ${change.tag}` : '';
          return {
            branch: target,
            url: await byo.propose(ctx, repo, {
              branch: target,
              files: { [file]: updated },
              commit: `feat(${env}): update ${name}${what}`,
              title: `Update ${name}${what} in ${env}`,
              body: [
                `Changes **${name}** of team ${team.name} in ${env}:`,
                '',
                ...done.map(line => `- ${line}`),
                '',
                'Opened by the Anchorlane portal.',
              ].join('\n'),
            }),
          };
        },
      );
      ctx.output('branch', branch);
      ctx.output('pullRequestUrl', url ?? '');
      ctx.output(
        'nextStep',
        url
          ? 'Merge the pull request to deploy the change.'
          : `Merge the branch ${branch} in ${team.gitopsRepoUrl} to deploy the change.`,
      );
    },
  });
}
