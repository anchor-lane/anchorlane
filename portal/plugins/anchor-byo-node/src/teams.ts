import {
  CoreV1Api,
  CustomObjectsApi,
  KubeConfig,
} from '@kubernetes/client-node';

/** Set on the team's AppProject by infra/platform/byo-team, from teams/<team>.yaml. */
export const GITOPS_REPO_ANNOTATION = 'anchor.dev/gitops-repo-url';
export const REGISTRIES_ANNOTATION = 'anchor.dev/registries';
export const DESCRIPTION_ANNOTATION = 'anchor.dev/description';
export const MEMBERS_ANNOTATION = 'anchor.dev/members';

const ARGOCD_NAMESPACE = 'argocd';
const PROJECTS = {
  group: 'argoproj.io',
  version: 'v1alpha1',
  namespace: ARGOCD_NAMESPACE,
  plural: 'appprojects',
};

export interface ByoTeam {
  name: string;
  /** Exact URL from the team file. Only the platform team can change it. */
  gitopsRepoUrl: string;
  /** Registry prefixes the team's images may come from, such as ghcr.io/acme. */
  registries: string[];
  /** Repository addresses the team may use as sources, as Argo CD globs. */
  sourceRepos: string[];
  description?: string;
  /** User names in the portal's catalog. */
  members?: string[];
}

export type TeamSecret = Record<string, string>;

/** Cluster access, behind an interface so tests can use a fake. */
export interface ByoCluster {
  /** Undefined when the team is not onboarded. */
  getTeam(team: string): Promise<ByoTeam | undefined>;
  listTeams(): Promise<ByoTeam[]>;
  /** Decoded values of a Secret that the portal wrote; undefined when there is none. */
  readSecret(namespace: string, name: string): Promise<TeamSecret | undefined>;
}

interface AppProject {
  spec?: { sourceRepos?: string[] };
  metadata?: { name?: string; annotations?: Record<string, string> };
}

/** Undefined unless this is the project of a team with a GitOps repository. */
export function teamFromProject(project: unknown): ByoTeam | undefined {
  const { name, annotations } = (project as AppProject)?.metadata ?? {};
  const gitopsRepoUrl = annotations?.[GITOPS_REPO_ANNOTATION];
  if (!name?.startsWith('byo-') || !gitopsRepoUrl) return undefined;
  const list = (annotation: string): string[] => {
    try {
      const value = JSON.parse(annotations?.[annotation] ?? '[]');
      return Array.isArray(value)
        ? value.filter((v): v is string => typeof v === 'string' && v !== '')
        : [];
    } catch {
      return [];
    }
  };
  return {
    name: name.slice('byo-'.length),
    gitopsRepoUrl,
    registries: list(REGISTRIES_ANNOTATION),
    sourceRepos: (project as AppProject).spec?.sourceRepos ?? [],
    description: annotations?.[DESCRIPTION_ANNOTATION] || undefined,
    members: list(MEMBERS_ANNOTATION),
  };
}

const isNotFound = (e: unknown) =>
  (e as { code?: number })?.code === 404 ||
  (e as { statusCode?: number })?.statusCode === 404;

export type ByoCoreApi = Pick<CoreV1Api, 'readNamespacedSecret'>;
export type ByoCustomApi = Pick<
  CustomObjectsApi,
  'getNamespacedCustomObject' | 'listNamespacedCustomObject'
>;

export class KubernetesByoCluster implements ByoCluster {
  constructor(private apis?: { core: ByoCoreApi; custom: ByoCustomApi }) {}

  private client() {
    if (!this.apis) {
      const kc = new KubeConfig();
      kc.loadFromDefault();
      this.apis = {
        core: kc.makeApiClient(CoreV1Api),
        custom: kc.makeApiClient(CustomObjectsApi),
      };
    }
    return this.apis;
  }

  async getTeam(team: string) {
    try {
      return teamFromProject(
        await this.client().custom.getNamespacedCustomObject({
          ...PROJECTS,
          name: `byo-${team}`,
        }),
      );
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
  }

  async listTeams() {
    const list = (await this.client().custom.listNamespacedCustomObject(
      PROJECTS,
    )) as { items?: unknown[] };
    return (list.items ?? [])
      .map(teamFromProject)
      .filter((t): t is ByoTeam => t !== undefined);
  }

  async readSecret(namespace: string, name: string) {
    try {
      const secret = await this.client().core.readNamespacedSecret({
        namespace,
        name,
      });
      return Object.fromEntries(
        Object.entries(secret.data ?? {}).map(([k, v]) => [
          k,
          Buffer.from(v, 'base64').toString('utf8'),
        ]),
      );
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
  }
}
