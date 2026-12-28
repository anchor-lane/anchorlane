import {
  mockCredentials,
  mockErrorHandler,
  mockServices,
} from '@backstage/backend-test-utils';
import express from 'express';
import { AddressInfo } from 'net';
import { createRouter } from './router';

jest.setTimeout(20_000);

describe('anchor-builds router', () => {
  const service = {
    overview: jest.fn(async () => ({ builds: [] } as any)),
    buildNow: jest.fn(async () => ({ id: 'users-1' } as any)),
    log: jest.fn(async () => 'text'),
  };
  const deployments = {
    get: jest.fn(async () => ({ state: 'live' as const })),
  };
  const call = async (
    refs: string[],
    method: string,
    path: string,
    auth = true,
  ) => {
    const app = express();
    app.use(
      createRouter({
        httpAuth: mockServices.httpAuth({
          defaultCredentials: mockCredentials.none(),
        }),
        userInfo: {
          getUserInfo: async () => ({
            userEntityRef: 'user:default/ann',
            ownershipEntityRefs: refs,
          }),
        },
        service,
        deployments,
        platformGroup: 'platform',
      }),
    );
    app.use(mockErrorHandler());
    const server = app.listen(0);
    try {
      const res = await fetch(
        `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
        {
          method,
          headers: auth
            ? { authorization: mockCredentials.user.header('user:default/ann') }
            : {},
        },
      );
      return res.status;
    } finally {
      server.close();
    }
  };

  it('serves members and the platform team only', async () => {
    const acme = ['group:default/acme'];
    const paths: [string, string, number][] = [
      ['GET', '/acme/users', 200],
      ['GET', '/acme/users/deployment', 200],
      ['POST', '/acme/users/builds', 201],
      ['GET', '/acme/users/builds/users-1/log?step=scan', 200],
    ];
    for (const [method, path, status] of paths) {
      expect(await call(acme, method, path)).toBe(status);
      expect(await call(['group:default/platform'], method, path)).toBe(status);
      jest.clearAllMocks();
      expect(await call(['group:default/other'], method, path)).toBe(403);
      expect(await call(acme, method, path, false)).toBe(401);
      expect(service.overview).not.toHaveBeenCalled();
      expect(service.buildNow).not.toHaveBeenCalled();
      expect(service.log).not.toHaveBeenCalled();
      expect(deployments.get).not.toHaveBeenCalled();
    }
    expect(await call(acme, 'GET', '/acme/users/builds/x/log?step=main')).toBe(
      400,
    );
    expect(await call(acme, 'GET', '/acme/Users')).toBe(400);
  });
});
