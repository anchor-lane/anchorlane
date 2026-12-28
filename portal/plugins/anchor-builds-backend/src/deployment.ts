import { CustomObjectsApi, KubeConfig } from '@kubernetes/client-node';

export interface Deployment {
  /**
   * `missing`: Argo CD does not know the app yet. `starting`: it is on its way. `live`: the newest
   * version runs. `problem`: it does not become healthy.
   */
  state: 'missing' | 'starting' | 'live' | 'problem';
  message?: string;
}

/** A new app has no measurements yet, and Argo CD calls it degraded for a moment. */
const START_MS = 5 * 60_000;
const MAX_MESSAGE = 500;

interface Application {
  metadata?: { creationTimestamp?: string | Date };
  status?: {
    sync?: { status?: string };
    health?: { status?: string; message?: string };
    conditions?: { type?: string; message?: string }[];
    operationState?: { phase?: string; message?: string };
  };
}

/** What an Argo CD Application says about its app. */
export function readApplication(
  application: unknown,
  now = Date.now(),
): Deployment {
  const { metadata, status = {} } = application as Application;
  const health = status.health?.status;
  if (health === 'Healthy' && status.sync?.status === 'Synced') {
    return { state: 'live' };
  }
  const age = now - new Date(metadata?.creationTimestamp ?? now).getTime();
  const error = status.conditions?.find(c => c.type?.endsWith('Error'));
  const failed =
    health === 'Degraded' ||
    !!error ||
    ['Failed', 'Error'].includes(status.operationState?.phase ?? '');
  if (!failed || age < START_MS) return { state: 'starting' };
  const message =
    status.health?.message ?? error?.message ?? status.operationState?.message;
  return { state: 'problem', message: message?.slice(0, MAX_MESSAGE) };
}

export type ApplicationsApi = Pick<
  CustomObjectsApi,
  'getNamespacedCustomObject'
>;

/** Reads the state of teams' apps in dev from Argo CD. */
export class ArgoDeployments {
  constructor(private api?: ApplicationsApi) {}

  async get(team: string, app: string): Promise<Deployment> {
    if (!this.api) {
      const kc = new KubeConfig();
      kc.loadFromDefault();
      this.api = kc.makeApiClient(CustomObjectsApi);
    }
    try {
      return readApplication(
        await this.api.getNamespacedCustomObject({
          group: 'argoproj.io',
          version: 'v1alpha1',
          namespace: 'argocd',
          plural: 'applications',
          name: `${team}--${app}-dev`,
        }),
      );
    } catch (e) {
      if ((e as { code?: number })?.code === 404) return { state: 'missing' };
      throw e;
    }
  }
}
