import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import { useMemo } from 'react';

export interface Access {
  gitops: {
    url: string;
    host: 'github' | 'gitlab' | 'bitbucket' | 'other';
    access: 'app' | 'token' | 'missing';
  };
  registries: { registry: string; login: boolean }[];
}

export type Env = 'dev' | 'prod';

/** Calls to the secrets endpoint: the only place that secret values are sent to. */
export function useByoApi() {
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  return useMemo(() => {
    const call = async (team: string, path: string, body?: object) => {
      const base = await discovery.getBaseUrl('anchor-secrets');
      const response = await fetch(
        `${base}/${encodeURIComponent(team)}/${path}`,
        body && {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      const answer = await response.json().catch(() => undefined);
      if (!response.ok) {
        throw new Error(
          answer?.error?.message ?? `The portal answered ${response.status}`,
        );
      }
      return answer;
    };
    const secret = (name: string, env: Env) =>
      `${encodeURIComponent(name)}?env=${env}`;
    return {
      access: (team: string): Promise<Access> => call(team, 'byo/access'),
      saveGitopsLogin: (team: string, username: string, token: string) =>
        call(team, 'byo/gitops-login', { username, token }),
      saveRegistryLogin: (
        team: string,
        registry: string,
        username: string,
        token: string,
      ) => call(team, 'byo/registry-login', { registry, username, token }),
      secretExists: async (team: string, name: string, env: Env) =>
        (await call(team, `${encodeURIComponent(name)}/status?env=${env}`))
          .exists as boolean,
      saveSecret: (
        team: string,
        name: string,
        env: Env,
        values: Record<string, string>,
        /** Keep the stored settings that are not in `values`. */
        merge = false,
      ) =>
        call(team, `${secret(name, env)}${merge ? '&mode=merge' : ''}`, {
          values,
        }),
    };
  }, [discovery, fetch]);
}

export const messageOf = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong';
