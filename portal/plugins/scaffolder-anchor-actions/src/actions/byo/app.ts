import { InputError } from '@backstage/errors';
import {
  APP_NAME_PATTERN,
  envSecretName,
  isMovingTag,
  mustBeSecret,
  parseImageName,
  PLATFORM_KEYS,
  TAG_PATTERN,
} from '@internal/plugin-anchor-byo-common';
import {
  pullSecretName,
  writeBuildFile,
} from '@internal/plugin-anchor-byo-node';
import YAML from 'yaml';
import { z } from 'zod/v3';
import { ZodImpl } from '../../lib/input';

export const PATH = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;
/** `shop` or `system:default/shop`. */
const SYSTEM =
  /^(system:)?(default\/)?([A-Za-z0-9]([A-Za-z0-9_.-]{0,61}[A-Za-z0-9])?)$/i;
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const envSettings = (zod: ZodImpl) =>
  zod
    .object({
      plain: zod
        .record(zod.string().regex(KEY), zod.string().max(4096))
        .refine(p => Object.keys(p).length <= 200, {
          message: 'must have at most 200 settings',
        })
        .default({})
        .describe('Settings written to the GitOps repository'),
      secretKeys: zod
        .array(zod.string().regex(KEY))
        .max(200)
        .default([])
        .describe('Names of the settings stored in the Secret <name>-env'),
      storedFor: zod
        .string()
        .nullish()
        .describe(
          '<team>/<name>/<env> that the secret settings were stored for',
        ),
    })
    .strict();

export const teamName = (zod: ZodImpl) =>
  zod.string().regex(/^(?!byo-)(?!.*--)[a-z]([a-z0-9-]{0,28}[a-z0-9])?$/, {
    message: 'must be the name of a team that is set up for its own apps',
  });

export const appName = (zod: ZodImpl) =>
  zod.string().regex(APP_NAME_PATTERN, {
    message:
      'must be lowercase letters, digits and single dashes, 3 to 40 characters, starting with a letter',
  });

export const imageTag = (zod: ZodImpl) =>
  zod
    .string()
    .regex(TAG_PATTERN)
    .refine(t => !isMovingTag(t), {
      message:
        'must be a fixed version such as 1.4.2: a tag that moves, such as latest, is not deployed again',
    });

export type EnvSettings = z.output<ReturnType<typeof envSettings>>;

/** What is wrong with the settings, by setting. Never contains a value. */
export function settingsProblems(
  settings: Partial<EnvSettings>,
  /** `<team>/<name>/<env>` */
  target: string,
): [key: string, message: string][] {
  const { plain = {}, secretKeys = [], storedFor } = settings;
  const problems: [string, string][] = [];
  if (storedFor && storedFor !== target) {
    problems.push(['storedFor', 'the secrets were stored for another app']);
  }
  for (const [key, value] of Object.entries(plain)) {
    if (mustBeSecret(key, value)) {
      problems.push([key, 'looks like a secret: store it as one']);
    }
    if (secretKeys.includes(key)) problems.push([key, 'is set twice']);
  }
  for (const key of [...Object.keys(plain), ...secretKeys]) {
    if (PLATFORM_KEYS.includes(key)) {
      problems.push([key, 'is set by Anchorlane']);
    }
  }
  return problems;
}

const isFrontend = (app: { build?: { kind: string } | null }) =>
  app.build?.kind === 'frontend';

/** Everything a team says about an app whose image already exists. */
export const appShape = (zod: ZodImpl) =>
  zod
    .object({
      team: teamName(zod),
      name: appName(zod),
      description: zod.string().trim().min(1).max(200),
      system: zod
        .string()
        .regex(SYSTEM)
        .nullish()
        .describe('Name or entity reference of a system in the catalog'),
      sourceUrl: zod
        .string()
        .max(500)
        .url()
        .regex(
          /^https:\/\/[^@\s]+$/,
          'must be an https address without a login',
        )
        .nullish()
        .describe('Source repository. Only shown as a link.'),
      image: zod
        .object({
          repository: zod
            .string()
            .max(255)
            .refine(r => parseImageName(r) !== undefined, {
              message:
                'must include the registry and no version, such as ghcr.io/acme/users',
            }),
          tag: imageTag(zod),
          registry: zod
            .string()
            .nullish()
            .describe(
              'Set when the image is private: the registry to log in to',
            ),
        })
        .strict()
        .nullish()
        .describe(
          'A ready-made image. Leave it out when Anchorlane builds the app.',
        ),
      build: zod
        .object({
          source: zod
            .object({
              repo: zod.string().max(500),
              branch: zod.string().max(200),
              folder: zod.string().max(200).default('.'),
            })
            .strict(),
          kind: zod.enum(['service', 'frontend']).default('service'),
          image: zod.string().max(255).describe('Where builds are pushed'),
          registry: zod.string().describe("The team's registry it is in"),
        })
        .strict()
        .nullish()
        .describe('Set when Anchorlane builds the app from its repository'),
      port: zod.number().int().min(1024).max(65535),
      healthPath: zod.string().max(200).regex(PATH),
      readinessPath: zod.string().max(200).regex(PATH).nullish(),
      metricsPath: zod.string().max(200).regex(PATH).nullish(),
      dev: envSettings(zod).default({}),
      prod: envSettings(zod).nullish(),
    })
    .strict()
    .superRefine((app, ctx) => {
      if (!app.image === !app.build) {
        ctx.addIssue({
          code: 'custom',
          path: ['image'],
          message: 'give either a ready-made image or a build',
        });
      }
      if (isFrontend(app)) {
        for (const env of ['dev', 'prod'] as const) {
          for (const key of app[env]?.secretKeys ?? []) {
            ctx.addIssue({
              code: 'custom',
              path: [env, key],
              message: 'a frontend cannot keep a secret: everyone can read it',
            });
          }
        }
      }
      for (const env of ['dev', 'prod'] as const) {
        const target = `${app.team}/${app.name}/${env}`;
        for (const [key, message] of settingsProblems(app[env] ?? {}, target)) {
          ctx.addIssue({ code: 'custom', path: [env, key], message });
        }
      }
    })
    .describe('The app, as entered in the form');

export type ByoApp = z.output<ReturnType<typeof appShape>>;
export type AppEnv = 'dev' | 'prod';

export function appHost(app: ByoApp, env: AppEnv, domain: string): string {
  return `${app.name}${env === 'dev' ? '.dev' : ''}.${app.team}.${domain}`;
}

const systemName = (app: ByoApp) => app.system?.match(SYSTEM)?.[3];

export const appFolder = (app: ByoApp, env: AppEnv) => `${env}/${app.name}`;
export const appBranch = (app: ByoApp) => `add-${app.name}`;

/** values.yaml for charts/anchor-app. */
export function buildByoValues(app: ByoApp, env: AppEnv, domain: string) {
  const { plain = {}, secretKeys = [] } = app[env] ?? {};
  const registry = app.build?.registry ?? app.image?.registry;
  const common = {
    ...(systemName(app) && { system: systemName(app) }),
    image: app.build
      ? { repository: app.build.image }
      : { repository: app.image!.repository, tag: app.image!.tag },
    ...(registry && {
      imagePullSecrets: [{ name: pullSecretName(registry) }],
    }),
  };
  const ingress = { host: appHost(app, env, domain) };
  // nginx serves it: the port and the health path are Anchorlane's, and the settings are in the build.
  if (isFrontend(app))
    return { kind: 'static', ...common, port: 8080, ingress };
  return {
    kind: 'service',
    ...common,
    port: app.port,
    probes: {
      livenessPath: app.healthPath,
      ...(app.readinessPath && { readinessPath: app.readinessPath }),
    },
    ...(app.metricsPath && { metrics: { path: app.metricsPath } }),
    ...(Object.keys(plain).length > 0 && { env: plain }),
    ...(secretKeys.length > 0 && { envFromSecret: [envSecretName(app.name)] }),
    ingress,
  };
}

/** build.yaml: how Anchorlane builds the app in this environment. */
export const buildConfig = (app: ByoApp, env: AppEnv) =>
  app.build && {
    source: app.build.source,
    kind: app.build.kind,
    image: app.build.image,
    env: isFrontend(app) ? app[env]?.plain ?? {} : {},
  };

/** Says which settings are in the Secret. An update rewrites this line. */
export const secretComment = (name: string, keys: string[]) =>
  `The Secret ${envSecretName(
    name,
  )} was entered in the portal and holds: ${keys.join(', ')}.`;

const comment = (...lines: string[]) => lines.map(l => `# ${l}\n`).join('');

function valuesYaml(app: ByoApp, env: AppEnv, domain: string) {
  const { secretKeys = [] } = app[env] ?? {};
  return (
    comment(
      `Settings of ${app.name} in ${env}, for the Anchorlane chart anchor-app.`,
      ...(env === 'prod'
        ? [
            'Not deployed yet: that needs a config.yaml in this folder, which promotion adds.',
          ]
        : []),
      ...(secretKeys.length > 0 ? [secretComment(app.name, secretKeys)] : []),
    ) + // Helm reads YAML 1.1, where a bare `no` is false: such text gets quotes.
    YAML.stringify(buildByoValues(app, env, domain), {
      lineWidth: 0,
      compat: 'yaml-1.1',
    })
  );
}

/** The files of the pull request, by path in the team's GitOps repository. */
export function buildByoFiles(
  app: ByoApp,
  domain: string,
): Record<string, string> {
  const dev = appFolder(app, 'dev');
  const sourceUrl = app.build?.source.repo ?? app.sourceUrl;
  const links = [
    { url: `https://${appHost(app, 'dev', domain)}`, title: 'App (dev)' },
    ...(sourceUrl
      ? [{ url: sourceUrl.replace(/\.git$/, ''), title: 'Source' }]
      : []),
  ];
  const build = buildConfig(app, 'dev');
  return {
    // Without a config.yaml nothing is deployed. The first build adds it, when there is an image.
    ...(build
      ? { [`${dev}/build.yaml`]: writeBuildFile(build) }
      : {
          [`${dev}/config.yaml`]:
            comment(
              `Deploys this folder as the Argo CD application ${app.team}--${app.name}-dev.`,
            ) + YAML.stringify({ name: app.name }, { compat: 'yaml-1.1' }),
        }),
    [`${dev}/values.yaml`]: valuesYaml(app, 'dev', domain),
    [`${dev}/catalog-info.yaml`]:
      comment(
        `The page of ${app.name} in the Anchorlane portal. The owner must stay ${app.team}.`,
      ) +
      YAML.stringify(
        {
          apiVersion: 'backstage.io/v1alpha1',
          kind: 'Component',
          metadata: { name: app.name, description: app.description, links },
          spec: {
            type: isFrontend(app) ? 'website' : 'service',
            lifecycle: 'experimental',
            owner: app.team,
            ...(systemName(app) && { system: systemName(app) }),
          },
        },
        { lineWidth: 0 },
      ),
    ...(app.prod && {
      [`${appFolder(app, 'prod')}/values.yaml`]: valuesYaml(
        app,
        'prod',
        domain,
      ),
      ...(isFrontend(app) && {
        [`${appFolder(app, 'prod')}/build.yaml`]: writeBuildFile(
          buildConfig(app, 'prod')!,
        ),
      }),
    }),
  };
}

/** Fails when the app is, or is about to be, in the team's GitOps repository. */
export async function requireNewApp(
  app: ByoApp,
  repo: { folders(path?: string): Promise<string[]> },
  branches: Iterable<string>,
) {
  for (const env of ['dev', 'prod'] as const) {
    if ((await repo.folders(env)).includes(app.name)) {
      throw new InputError(
        `Team ${app.team} already has an app named ${app.name} (${env}/${app.name} in its GitOps repository). Choose another name.`,
      );
    }
  }
  if ([...branches].includes(appBranch(app))) {
    throw new InputError(
      `${
        app.name
      } is already waiting to be merged: the GitOps repository has a branch ${appBranch(
        app,
      )}. Merge it, or close its pull request and delete the branch.`,
    );
  }
}
