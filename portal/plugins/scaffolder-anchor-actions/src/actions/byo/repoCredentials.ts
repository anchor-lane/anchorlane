import { Config } from '@backstage/config';
import { NotAllowedError, NotFoundError } from '@backstage/errors';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { CoreV1Api, KubeConfig } from '@kubernetes/client-node';
import { readFileSync } from 'fs';
import { parseInput, ZodImpl } from '../../lib/input';
import {
  assertValidRepoUrl,
  mayWriteTeam,
  repoSecretName,
} from '../../lib/repoCredential';

export const BYO_REPO_CREDENTIALS_ID = 'anchor:byo:repo-credentials';
/** Per-team index ConfigMap in the portal namespace, written by anchor-secrets-backend. */
export const indexConfigMapName = (team: string) =>
  `anchor-repo-credentials-${team}`;

/** The slice of CoreV1Api used here, so tests can pass a fake. */
export type IndexApi = Pick<CoreV1Api, 'readNamespacedConfigMap'>;

const BYO_TEAM_PATTERN = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

const inputShape = {
  team: (z: ZodImpl) =>
    z
      .string()
      .regex(
        BYO_TEAM_PATTERN,
        'must be a lowercase DNS label, at most 40 characters',
      )
      .refine(t => !t.startsWith('byo-') && !t.includes('--'), {
        message: 'must not start with "byo-" or contain "--"',
      })
      .describe('Team (Group entity name) that owns the repository'),
  repoUrl: (z: ZodImpl) =>
    z
      .string()
      .min(1)
      .max(2048)
      .describe(
        'Git repository URL: https://<host>/<path>, ssh://git@<host>/<path> or git@<host>:<path>. ' +
          'No credentials, no other SSH user than git, no wildcards, no trailing slash.',
      ),
};

function portalNamespace(config: Config): string {
  const configured = config.getOptionalString('anchor.secrets.portalNamespace');
  if (configured) return configured;
  try {
    return readFileSync(
      '/var/run/secrets/kubernetes.io/serviceaccount/namespace',
      'utf8',
    ).trim();
  } catch {
    return 'portal';
  }
}

/**
 * Checks, and never writes, the Argo CD repository credential of a team. The credential is
 * entered in the portal (anchor-secrets endpoint), which writes the Secret into the argocd
 * namespace; this action only reads the team's index ConfigMap (no values) and returns the
 * Secret name. The task's user must be a direct member of the team or of the platform group.
 */
export function createByoRepoCredentialsAction(options: {
  config: Config;
  indexApi?: IndexApi;
}) {
  const { config } = options;
  let api = options.indexApi;
  const client = (): IndexApi => {
    if (!api) {
      const kc = new KubeConfig();
      kc.loadFromDefault();
      api = kc.makeApiClient(CoreV1Api);
    }
    return api;
  };

  return createTemplateAction({
    id: BYO_REPO_CREDENTIALS_ID,
    description:
      'Checks that the Argo CD repository credential for a team and repository URL exists ' +
      '(entered in the portal beforehand) and returns its Secret name. Takes no secret values ' +
      'and writes nothing. Refuses unless the user running the task is a direct member of the ' +
      'team group or of the platform group. Fails with "No Argo CD credential for this ' +
      'repository ...: enter it in the portal first" when it does not exist. ' +
      'Outputs: secretName (anchor-repo-<team>-<hash>, in namespace argocd) and project ' +
      '(byo-<team>, the AppProject the credential is bound to). Idempotent. Supports dry-run ' +
      '(no cluster calls; returns the names the real run would return).',
    examples: [
      {
        description:
          'Require the credential for a team repository. Outputs secretName ' +
          '"anchor-repo-acme-<10 hex>" and project "byo-acme".',
        example: [
          'steps:',
          '  - id: repo-credentials',
          '    name: Check the Argo CD repository credential',
          '    action: anchor:byo:repo-credentials',
          '    input:',
          '      team: acme',
          '      repoUrl: https://github.com/acme/orders-api',
        ].join('\n'),
      },
    ],
    supportsDryRun: true,
    schema: {
      input: inputShape,
      output: {
        secretName: z =>
          z
            .string()
            .describe(
              'Name of the Argo CD repository Secret in namespace argocd',
            ),
        project: z =>
          z
            .string()
            .describe(
              'Argo CD AppProject the credential belongs to (byo-<team>)',
            ),
      },
    },
    async handler(ctx) {
      const input = parseInput(inputShape, ctx.input);
      assertValidRepoUrl(input.repoUrl);
      const platformGroup =
        config.getOptionalString('anchor.secrets.platformGroup') ?? 'platform';
      if (ctx.user?.ref || !ctx.isDryRun) {
        if (
          !ctx.user?.entity ||
          !mayWriteTeam(ctx.user.entity, input.team, platformGroup)
        ) {
          throw new NotAllowedError(
            `You are not a member of team ${input.team}`,
          );
        }
      }
      const secretName = repoSecretName(input.team, input.repoUrl);
      const project = `byo-${input.team}`;

      if (ctx.isDryRun) {
        ctx.logger.info(
          `[dry-run] would require the Argo CD credential ${secretName} for team ${input.team}`,
        );
        ctx.output('secretName', secretName);
        ctx.output('project', project);
        return;
      }

      const namespace = portalNamespace(config);
      let raw: string | undefined;
      try {
        const cm = await client().readNamespacedConfigMap({
          name: indexConfigMapName(input.team),
          namespace,
        });
        raw = cm.data?.[secretName];
      } catch (e) {
        const code = (e as { code?: number }).code;
        if (code !== 404) {
          ctx.logger.error(
            `Reading ConfigMap ${namespace}/${indexConfigMapName(
              input.team,
            )} failed (${(e as Error)?.name ?? 'Error'})`,
          );
          throw new Error('Could not read the Argo CD credential index');
        }
      }
      let entry: { team?: string } | undefined;
      try {
        entry = raw ? JSON.parse(raw) : undefined;
      } catch {
        entry = undefined;
      }
      if (!entry || entry.team !== input.team) {
        throw new NotFoundError(
          `No Argo CD credential ${secretName} for this repository in team ${input.team}: enter it in the portal first`,
        );
      }
      ctx.logger.info(
        `Argo CD credential ${secretName} exists for team ${input.team}`,
      );
      ctx.output('secretName', secretName);
      ctx.output('project', project);
    },
  });
}
