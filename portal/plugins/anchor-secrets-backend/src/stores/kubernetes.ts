import { CoreV1Api, KubeConfig, V1Secret } from '@kubernetes/client-node';
import { SecretStatus, SecretStore, SecretTarget } from '../types';

export const MANAGED_BY = 'anchor-secrets';
export const UPDATED_AT_ANNOTATION = 'anchor.dev/updated-at';

/** The slice of CoreV1Api used here, so tests can pass a fake. */
export type SecretsApi = Pick<
  CoreV1Api,
  'readNamespacedSecret' | 'createNamespacedSecret' | 'replaceNamespacedSecret'
>;

const isNotFound = (e: unknown) =>
  typeof e === 'object' &&
  e !== null &&
  ((e as { code?: number }).code === 404 ||
    (e as { statusCode?: number }).statusCode === 404);

/** Local mode: Secret `<name>` in namespace `<team>-<env>`, written with the portal's in-cluster service account. */
export class KubernetesSecretStore implements SecretStore {
  private api?: SecretsApi;
  constructor(api?: SecretsApi) {
    this.api = api;
  }

  private client(): SecretsApi {
    if (!this.api) {
      const kc = new KubeConfig();
      kc.loadFromDefault(); // in-cluster service account, or ~/.kube/config for `yarn start`
      this.api = kc.makeApiClient(CoreV1Api);
    }
    return this.api;
  }

  async put(target: SecretTarget, values: Record<string, string>) {
    await this.write({ ...target, type: 'Opaque', values });
  }

  async merge(target: SecretTarget, values: Record<string, string>) {
    await this.write({ ...target, type: 'Opaque', values, keepOthers: true });
  }

  /** Create or replace a Secret that Anchorlane owns. */
  async write(target: {
    namespace: string;
    name: string;
    team: string;
    type: 'Opaque' | 'kubernetes.io/dockerconfigjson';
    values: Record<string, string>;
    /** Keep the values that are not given. */
    keepOthers?: boolean;
  }) {
    const api = this.client();
    const body: V1Secret = {
      apiVersion: 'v1',
      kind: 'Secret',
      type: target.type,
      metadata: {
        name: target.name,
        namespace: target.namespace,
        labels: {
          'app.kubernetes.io/managed-by': MANAGED_BY,
          'anchor.dev/team': target.team,
        },
        annotations: { [UPDATED_AT_ANNOTATION]: new Date().toISOString() },
      },
      stringData: target.values,
    };
    let existing: V1Secret | undefined;
    try {
      existing = await api.readNamespacedSecret({
        name: target.name,
        namespace: target.namespace,
      });
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
    if (!existing) {
      await api.createNamespacedSecret({ namespace: target.namespace, body });
      return;
    }
    if (
      existing.metadata?.labels?.['app.kubernetes.io/managed-by'] !== MANAGED_BY
    ) {
      // Never overwrite a Secret some other tool owns.
      throw Object.assign(
        new Error('Secret exists and is not managed by anchor-secrets'),
        { code: 409 },
      );
    }
    // stringData wins over data. The version makes this fail if someone else writes meanwhile.
    if (target.keepOthers) body.data = existing.data;
    body.metadata!.resourceVersion = existing.metadata?.resourceVersion;
    await api.replaceNamespacedSecret({
      name: target.name,
      namespace: target.namespace,
      body,
    });
  }

  async status(
    target: Pick<SecretTarget, 'namespace' | 'name'>,
  ): Promise<SecretStatus> {
    try {
      const s = await this.client().readNamespacedSecret({
        name: target.name,
        namespace: target.namespace,
      });
      return {
        exists: true,
        updatedAt:
          s.metadata?.annotations?.[UPDATED_AT_ANNOTATION] ??
          s.metadata?.creationTimestamp?.toISOString?.(),
      };
    } catch (e) {
      if (isNotFound(e)) return { exists: false };
      throw e;
    }
  }
}
