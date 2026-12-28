import {
  HttpAuthService,
  UserInfoService,
} from '@backstage/backend-plugin-api';
import { InputError, NotAllowedError } from '@backstage/errors';
import { APP_NAME_PATTERN } from '@internal/plugin-anchor-byo-common';
import { mayWrite } from '@internal/plugin-anchor-byo-node';
import express from 'express';
import Router from 'express-promise-router';
import { ArgoDeployments } from './deployment';
import { Step, STEPS } from './engine';
import { BuildService } from './service';

const TEAM = /^(?!.*--)[a-z]([a-z0-9-]{0,28}[a-z0-9])?$/;

/** Only members of the team, and the platform team, see builds: a log may show the team's code. */
export function createRouter(o: {
  httpAuth: HttpAuthService;
  userInfo: UserInfoService;
  service: Pick<BuildService, 'overview' | 'buildNow' | 'log'>;
  deployments: Pick<ArgoDeployments, 'get'>;
  platformGroup: string;
}): express.Router {
  const router = Router();

  async function authorize(req: express.Request) {
    const { team, app } = req.params;
    if (!TEAM.test(team) || !APP_NAME_PATTERN.test(app)) {
      throw new InputError('This is not the name of a team and an app');
    }
    const credentials = await o.httpAuth.credentials(req, { allow: ['user'] });
    const info = await o.userInfo.getUserInfo(credentials);
    if (!mayWrite(info, team, o.platformGroup)) {
      throw new NotAllowedError(`You are not a member of team ${team}`);
    }
    return { team, app, user: info.userEntityRef };
  }

  router.get('/:team/:app', async (req, res) => {
    const { team, app } = await authorize(req);
    res.json(await o.service.overview(team, app));
  });

  // For every app of a team, also those that Anchorlane does not build.
  router.get('/:team/:app/deployment', async (req, res) => {
    const { team, app } = await authorize(req);
    res.json(await o.deployments.get(team, app));
  });

  router.post('/:team/:app/builds', async (req, res) => {
    const { team, app, user } = await authorize(req);
    res.status(201).json(await o.service.buildNow(team, app, user));
  });

  router.get('/:team/:app/builds/:id/log', async (req, res) => {
    const { team, app } = await authorize(req);
    const step = STEPS.find(s => s === req.query.step) as Step | undefined;
    if (!step) throw new InputError(`step must be one of ${STEPS.join(', ')}`);
    const log = await o.service.log(team, app, req.params.id, step);
    res.json({ log: log ?? null });
  });

  return router;
}
