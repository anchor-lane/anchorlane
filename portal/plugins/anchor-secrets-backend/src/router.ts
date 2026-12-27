import {
  HttpAuthService,
  LoggerService,
  UserInfoService,
} from '@backstage/backend-plugin-api';
import {
  ConflictError,
  InputError,
  NotAllowedError,
  NotFoundError,
} from '@backstage/errors';
import express from 'express';
import Router from 'express-promise-router';
import { isPlatform, mayWrite } from '@internal/plugin-anchor-byo-node';
import {
  ByoAccessService,
  gitopsLoginSchema,
  registryLoginSchema,
  sourceBodySchema,
  sourceLoginSchema,
} from './byoAccess';
import {
  RepoCredentialService,
  repoCredentialBodySchema,
  repoUrlBodySchema,
} from './repoCredentials';
import { SecretStore } from './types';
import { z } from 'zod';
import { bodySchema, describeIssues, Limits, parseTarget } from './validation';

export interface RouterOptions {
  httpAuth: HttpAuthService;
  userInfo: UserInfoService;
  logger: LoggerService;
  store: SecretStore;
  platformGroup: string;
  limits: Limits;
  /** Argo CD repository credentials (POST /:team/repo-credentials). */
  repoCredentials?: RepoCredentialService;
  /** Logins for the team's GitOps repository and registries (/:team/byo/...). */
  byoAccess?: ByoAccessService;
}

const STATUS_BY_NAME: Record<string, number> = {
  InputError: 400,
  AuthenticationError: 401,
  NotFoundError: 404,
  NotAllowedError: 403,
  ConflictError: 409,
  ServiceUnavailableError: 503,
};

/**
 * The only place in the portal that receives secret values. Rules: the body is never logged,
 * never echoed, never part of an error message, and never stored by the portal itself.
 */
export function createRouter(o: RouterOptions): express.Router {
  const router = Router();
  const schema = bodySchema(o.limits);

  /** Resolves the caller and checks team membership. Returns the user ref for logging. */
  async function authorize(req: express.Request, team: string) {
    const credentials = await o.httpAuth.credentials(req, { allow: ['user'] });
    const info = await o.userInfo.getUserInfo(credentials);
    if (!mayWrite(info, team, o.platformGroup)) {
      throw new NotAllowedError(`You are not a member of team ${team}`);
    }
    return info.userEntityRef;
  }

  /** Platform group only; team membership is not enough. */
  async function authorizePlatform(req: express.Request) {
    const credentials = await o.httpAuth.credentials(req, { allow: ['user'] });
    const info = await o.userInfo.getUserInfo(credentials);
    if (!isPlatform(info, o.platformGroup)) {
      throw new NotAllowedError(
        'Only the platform team can delete repository credentials',
      );
    }
    return info.userEntityRef;
  }

  // Registered before /:team/:name so "repo-credentials" is never taken for a secret name.
  const repo = o.repoCredentials;
  if (repo) {
    router.post(
      '/:team/repo-credentials',
      express.text({ type: () => true, limit: '64kb' }),
      async (req, res) => {
        const team = parseTarget(
          req.params.team,
          'repo-credentials',
          undefined,
          o.limits,
        ).team;
        const user = await authorize(req, team);
        let json: unknown;
        try {
          json = JSON.parse(typeof req.body === 'string' ? req.body : '');
        } catch {
          throw new InputError('Request body must be JSON');
        }
        const parsed = repoCredentialBodySchema.safeParse(json);
        if (!parsed.success) {
          throw new InputError(`Invalid body: ${describeIssues(parsed.error)}`);
        }
        let result;
        try {
          result = await repo.put(team, parsed.data, user);
        } catch (e) {
          if (STATUS_BY_NAME[(e as Error)?.name]) throw e;
          o.logger.error(
            `Writing repo credential for team ${team} failed (${
              (e as Error)?.name ?? 'Error'
            })`,
          );
          throw new Error('Could not store the repository credential');
        }
        o.logger.info(
          `${user} stored Argo CD repo credential ${result.namespace}/${result.reference}`,
        );
        res.status(200).json(result);
      },
    );

    const teamOf = (req: express.Request) =>
      parseTarget(req.params.team, 'repo-credentials', undefined, o.limits)
        .team;

    // Raw text parsed by hand, like the other routes: no URL ever appears in an error.
    const parseBody = (req: express.Request): unknown => {
      try {
        return JSON.parse(typeof req.body === 'string' ? req.body : '');
      } catch {
        throw new InputError('Request body must be JSON');
      }
    };
    const urlOf = (req: express.Request): string => {
      const parsed = repoUrlBodySchema.safeParse(parseBody(req));
      if (!parsed.success) {
        throw new InputError(`Invalid body: ${describeIssues(parsed.error)}`);
      }
      return parsed.data.url;
    };
    const failed = (e: unknown, what: string): never => {
      if (STATUS_BY_NAME[(e as Error)?.name]) throw e;
      o.logger.error(`${what} failed (${(e as Error)?.name ?? 'Error'})`);
      throw new Error(`Could not ${what.toLowerCase()}`);
    };

    router.post(
      '/:team/repo-credentials/status',
      express.text({ type: () => true, limit: '64kb' }),
      async (req, res) => {
        const team = teamOf(req);
        await authorize(req, team);
        const url = urlOf(req);
        try {
          res.json(await repo.status(team, url));
        } catch (e) {
          failed(e, 'Read the repository credential status');
        }
      },
    );

    // The name is reserved: a GET (which would carry the URL in its query string) is refused
    // instead of falling through to the generic secret status route.
    router.get('/:team/repo-credentials/status', () => {
      throw new NotFoundError('Use POST with a JSON body');
    });

    router.delete(
      '/:team/repo-credentials',
      express.text({ type: () => true, limit: '64kb' }),
      async (req, res) => {
        const team = teamOf(req);
        const user = await authorizePlatform(req);
        const url = urlOf(req);
        let result;
        try {
          result = await repo.delete(team, url);
        } catch (e) {
          return failed(e, 'Delete the repository credential');
        }
        o.logger.info(
          `${user} deleted Argo CD repo credential argocd/${result.reference} (deleted=${result.deleted})`,
        );
        return res.status(200).json(result);
      },
    );
  }

  const byo = o.byoAccess;
  if (byo) {
    const text = express.text({ type: () => true, limit: '64kb' });
    /** Checks the team name and the user's membership before anything else is looked at. */
    const enter = async (req: express.Request) => {
      const { team } = parseTarget(req.params.team, 'byo', undefined, o.limits);
      return { team, user: await authorize(req, team) };
    };
    const read = <T extends z.ZodTypeAny>(
      req: express.Request,
      shape: T,
    ): z.output<T> => {
      let json: unknown;
      try {
        json = JSON.parse(typeof req.body === 'string' ? req.body : '');
      } catch {
        throw new InputError('Request body must be JSON');
      }
      const parsed = shape.safeParse(json);
      if (!parsed.success) {
        throw new InputError(`Invalid body: ${describeIssues(parsed.error)}`);
      }
      return parsed.data;
    };
    const guard = async <T>(what: string, run: () => Promise<T>) => {
      try {
        return await run();
      } catch (e) {
        if (STATUS_BY_NAME[(e as Error)?.name]) throw e;
        o.logger.error(`${what} failed (${(e as Error)?.name ?? 'Error'})`);
        throw e;
      }
    };

    router.get('/:team/byo/access', async (req, res) => {
      const { team } = await enter(req);
      res.json(
        await guard(`Reading the access of team ${team}`, () =>
          byo.status(team),
        ),
      );
    });

    router.post('/:team/byo/gitops-login', text, async (req, res) => {
      const { team, user } = await enter(req);
      const body = read(req, gitopsLoginSchema);
      await guard(`Storing the GitOps login of team ${team}`, () =>
        byo.putGitopsLogin(team, body, user),
      );
      o.logger.info(`${user} stored the GitOps login of team ${team}`);
      res.json({ stored: true });
    });

    router.post('/:team/byo/registry-login', text, async (req, res) => {
      const { team, user } = await enter(req);
      const body = read(req, registryLoginSchema);
      await guard(`Storing a registry login of team ${team}`, () =>
        byo.putRegistryLogin(team, body),
      );
      o.logger.info(`${user} stored a registry login of team ${team}`);
      res.json({ stored: true });
    });

    router.post('/:team/byo/source', text, async (req, res) => {
      const { team } = await enter(req);
      const { url } = read(req, sourceBodySchema);
      res.json(
        await guard(`Reading a source repository of team ${team}`, () =>
          byo.source(team, url),
        ),
      );
    });

    router.post('/:team/byo/source-login', text, async (req, res) => {
      const { team, user } = await enter(req);
      const body = read(req, sourceLoginSchema);
      await guard(`Storing a source login of team ${team}`, () =>
        byo.putSourceLogin(team, body),
      );
      o.logger.info(`${user} stored a source login of team ${team}`);
      res.json({ stored: true });
    });
  }

  // Raw text, parsed by hand: JSON.parse errors from body-parser can quote the input.
  router.post(
    '/:team/:name',
    express.text({
      type: () => true,
      limit: `${o.limits.maxBytes * 2 + 4096}b`,
    }),
    async (req, res) => {
      const target = parseTarget(
        req.params.team,
        req.params.name,
        req.query.env,
        o.limits,
      );
      const user = await authorize(req, target.team);

      let json: unknown;
      try {
        json = JSON.parse(typeof req.body === 'string' ? req.body : '');
      } catch {
        throw new InputError('Request body must be JSON');
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        throw new InputError(`Invalid body: ${describeIssues(parsed.error)}`);
      }
      const { values } = parsed.data;
      const { mode = 'replace' } = req.query;
      if (mode !== 'replace' && mode !== 'merge') {
        throw new InputError('mode must be replace or merge');
      }
      if (mode === 'merge' && !o.store.merge) {
        throw new InputError(
          'Single secret settings cannot be changed in cloud mode yet',
        );
      }

      try {
        if (mode === 'merge') await o.store.merge!(target, values);
        else await o.store.put(target, values);
      } catch (e) {
        // Log the error class only: upstream error text is not guaranteed free of request data.
        o.logger.error(
          `Writing secret ${target.namespace}/${target.name} failed (${
            (e as Error)?.name ?? 'Error'
          })`,
        );
        if ((e as { code?: number }).code === 409) {
          throw new ConflictError(
            'The secret was changed at the same moment, or it is not managed by Anchorlane. Try again.',
          );
        }
        throw new Error('Could not store the secret');
      }
      const keys = Object.keys(values).sort();
      o.logger.info(
        `${user} stored secret ${target.namespace}/${target.name} (${
          keys.length
        } keys${mode === 'merge' ? ', others kept' : ''})`,
      );
      res
        .status(200)
        .json({ reference: target.name, keys, namespace: target.namespace });
    },
  );

  router.get('/:team/:name/status', async (req, res) => {
    const target = parseTarget(
      req.params.team,
      req.params.name,
      req.query.env,
      o.limits,
    );
    await authorize(req, target.team);
    let status;
    try {
      status = await o.store.status(target);
    } catch (e) {
      o.logger.error(
        `Reading status of ${target.namespace}/${target.name} failed (${
          (e as Error)?.name ?? 'Error'
        })`,
      );
      throw new Error('Could not read the secret status');
    }
    res.json(status);
  });

  // Error handler: fixed shape, no stack, no request data.
  router.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const name = (err as Error)?.name;
      let status = STATUS_BY_NAME[name] ?? 500;
      if ((err as { type?: string })?.type === 'entity.too.large') status = 413;
      let message = (err as Error).message;
      if (status === 500) message = 'Internal error';
      if (status === 413) message = 'Request body too large';
      if (status === 500)
        o.logger.error(`anchor-secrets request failed (${name ?? 'Error'})`);
      res.status(status).json({
        error: { name: status === 500 ? 'Error' : name ?? 'Error', message },
      });
    },
  );
  return router;
}
