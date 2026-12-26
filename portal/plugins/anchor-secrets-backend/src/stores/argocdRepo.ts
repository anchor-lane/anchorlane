import {
  CoreV1Api,
  CustomObjectsApi,
  KubeConfig,
  V1ConfigMap,
  V1Secret,
} from '@kubernetes/client-node';
import { readFileSync } from 'fs';
import {
  ARGOCD_NAMESPACE,
  ArgocdRepoBackend,
  RepoCredentialRecord,
  RepoSecretData,
} from '../repoCredentials';
import { MANAGED_BY, UPDATED_AT_ANNOTATION } from './kubernetes';

/** Per-team index ConfigMap in the portal namespace: anchor-repo-credentials-<team>. */
export const indexConfigMapName = (team: string) =>
  `anchor-repo-credentials-${team}`;
export const INDEX_ATTEMPTS = 5;
export const KNOWN_HOSTS_CONFIGMAP = 'argocd-ssh-known-hosts-cm';

export type RepoCoreApi = Pick<
  CoreV1Api,
  | 'createNamespacedSecret'
  | 'replaceNamespacedSecret'
  | 'deleteNamespacedSecret'
  | 'readNamespacedConfigMap'
  | 'createNamespacedConfigMap'
  | 'replaceNamespacedConfigMap'
  | 'deleteNamespacedConfigMap'
>;
export type RepoCustomApi = Pick<CustomObjectsApi, 'getNamespacedCustomObject'>;

const codeOf = (e: unknown) =>
  (e as { code?: number; statusCode?: number })?.code ??
  (e as { statusCode?: number })?.statusCode;
const isNotFound = (e: unknown) => codeOf(e) === 404;

const defaultSleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function parseIndexData(
  team: string,
  data: Record<string, string> | undefined,
): Record<string, RepoCredentialRecord> {
  const out: Record<string, RepoCredentialRecord> = {};
  for (const [k, raw] of Object.entries(data ?? {})) {
    try {
      out[k] = JSON.parse(raw) as RepoCredentialRecord;
    } catch {
      // an unreadable entry still counts against the cap
      out[k] = { team, url: '', updatedAt: '', updatedBy: '' };
    }
  }
  return out;
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** Namespace of the portal pod, for the index ConfigMap. */
export function detectPortalNamespace(configured?: string): string {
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
 * Writes Argo CD repository Secrets into `argocd`. The service account may only create, update
 * and delete Secrets there (no get), so nothing is read back; one index ConfigMap per team in
 * the portal namespace records which credentials exist (no values).
 */
export class KubernetesArgocdRepoBackend implements ArgocdRepoBackend {
  private core?: RepoCoreApi;
  private custom?: RepoCustomApi;

  constructor(
    private readonly portalNamespace: string,
    apis?: { core: RepoCoreApi; custom: RepoCustomApi },
    private readonly sleep: (ms: number) => Promise<unknown> = defaultSleep,
  ) {
    this.core = apis?.core;
    this.custom = apis?.custom;
  }

  private clients() {
    if (!this.core || !this.custom) {
      const kc = new KubeConfig();
      kc.loadFromDefault();
      this.core = kc.makeApiClient(CoreV1Api);
      this.custom = kc.makeApiClient(CustomObjectsApi);
    }
    return { core: this.core, custom: this.custom };
  }

  async getSourceRepos(project: string): Promise<string[] | undefined> {
    try {
      const obj = (await this.clients().custom.getNamespacedCustomObject({
        group: 'argoproj.io',
        version: 'v1alpha1',
        namespace: ARGOCD_NAMESPACE,
        plural: 'appprojects',
        name: project,
      })) as { spec?: { sourceRepos?: string[] } };
      return obj.spec?.sourceRepos ?? [];
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
  }

  async getKnownHosts(): Promise<string> {
    try {
      const cm = await this.clients().core.readNamespacedConfigMap({
        name: KNOWN_HOSTS_CONFIGMAP,
        namespace: ARGOCD_NAMESPACE,
      });
      return cm.data?.ssh_known_hosts ?? '';
    } catch (e) {
      if (isNotFound(e)) return '';
      throw e;
    }
  }

  async writeRepoSecret(s: RepoSecretData): Promise<void> {
    const { core } = this.clients();
    const data: Record<string, string> = {
      type: b64('git'),
      url: b64(s.url),
      project: b64(s.project),
    };
    if (s.sshPrivateKey !== undefined) {
      data.sshPrivateKey = b64(s.sshPrivateKey);
    } else {
      data.username = b64(s.username ?? '');
      data.password = b64(s.password ?? '');
    }
    const body: V1Secret = {
      apiVersion: 'v1',
      kind: 'Secret',
      type: 'Opaque',
      metadata: {
        name: s.name,
        namespace: ARGOCD_NAMESPACE,
        labels: {
          'argocd.argoproj.io/secret-type': 'repository',
          'app.kubernetes.io/managed-by': MANAGED_BY,
          'anchor.dev/team': s.team,
        },
        annotations: { [UPDATED_AT_ANNOTATION]: s.updatedAt },
      },
      data,
    };
    try {
      await core.createNamespacedSecret({ namespace: ARGOCD_NAMESPACE, body });
      return;
    } catch (e) {
      if (codeOf(e) !== 409) throw e;
    }
    // Exists. No get permission, so replace without resourceVersion; admission checks the
    // old object's managed-by label and denies taking over somebody else's Secret.
    try {
      await core.replaceNamespacedSecret({
        name: s.name,
        namespace: ARGOCD_NAMESPACE,
        body,
      });
    } catch (e) {
      const code = codeOf(e);
      if (code === 403 || code === 422) {
        throw Object.assign(new Error('Replace denied'), { code: 409 });
      }
      throw e;
    }
  }

  async deleteRepoSecret(name: string): Promise<boolean> {
    try {
      await this.clients().core.deleteNamespacedSecret({
        name,
        namespace: ARGOCD_NAMESPACE,
      });
      return true;
    } catch (e) {
      const code = codeOf(e);
      if (code === 404) return false;
      // RBAC or admission refuses anything but our own labelled Secrets.
      if (code === 403 || code === 422) {
        throw Object.assign(new Error('Delete denied'), { code: 409 });
      }
      throw e;
    }
  }

  private async readIndexMap(team: string): Promise<V1ConfigMap | undefined> {
    try {
      return await this.clients().core.readNamespacedConfigMap({
        name: indexConfigMapName(team),
        namespace: this.portalNamespace,
      });
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
  }

  async readIndex(team: string): Promise<Record<string, RepoCredentialRecord>> {
    return parseIndexData(team, (await this.readIndexMap(team))?.data);
  }

  async updateIndex(
    team: string,
    mutate: (entries: Record<string, RepoCredentialRecord>) => void,
  ): Promise<void> {
    const { core } = this.clients();
    const name = indexConfigMapName(team);
    const namespace = this.portalNamespace;
    let lastError: unknown;
    for (let attempt = 0; attempt < INDEX_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        await this.sleep(
          Math.round(20 * attempt + Math.random() * 40 * attempt),
        );
      }
      try {
        const existing = await this.readIndexMap(team);
        const records = parseIndexData(team, existing?.data);
        mutate(records);
        const data = Object.fromEntries(
          Object.entries(records).map(([k, v]) => [k, JSON.stringify(v)]),
        );
        if (Object.keys(data).length === 0) {
          if (existing) {
            await core.deleteNamespacedConfigMap({
              name,
              namespace,
              body: {
                preconditions: {
                  resourceVersion: existing.metadata?.resourceVersion,
                },
              },
            });
          }
        } else if (!existing) {
          await core.createNamespacedConfigMap({
            namespace,
            body: {
              apiVersion: 'v1',
              kind: 'ConfigMap',
              metadata: {
                name,
                namespace,
                labels: {
                  'app.kubernetes.io/managed-by': MANAGED_BY,
                  'anchor.dev/team': team,
                },
              },
              data,
            },
          });
        } else {
          await core.replaceNamespacedConfigMap({
            name,
            namespace,
            body: {
              ...existing,
              metadata: {
                ...existing.metadata,
                labels: {
                  ...existing.metadata?.labels,
                  'app.kubernetes.io/managed-by': MANAGED_BY,
                  'anchor.dev/team': team,
                },
              },
              data,
            },
          });
        }
        return;
      } catch (e) {
        lastError = e;
        // 409: lost a race (stale resourceVersion, or created meanwhile). 404: it vanished
        // between read and write. Both are settled by reading again.
        if (codeOf(e) !== 409 && codeOf(e) !== 404) throw e;
      }
    }
    throw lastError;
  }
}
