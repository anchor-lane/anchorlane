import {
  buildNamespace,
  BuildConfig,
  loginKey,
  normaliseRepoUrl,
} from '@internal/plugin-anchor-byo-node';
import { matchRegistry } from '@internal/plugin-anchor-byo-common';
import {
  CoreV1Api,
  CustomObjectsApi,
  KubeConfig,
} from '@kubernetes/client-node';
import { BuildStatus } from './store';

export const STEPS = [
  'clone',
  'build',
  'scan',
  'sbom',
  'push',
  'sign',
] as const;
export type Step = (typeof STEPS)[number];

export const TEMPLATE = 'anchor-build';
const MAX_LOG = 256 * 1024;
/** Lines that Argo Workflows itself writes into the log of a step. */
const ARGO_LINE = /^time=\S+ level=\w+ msg=.* argo=true\b/;

export interface BuildState {
  id: string;
  status: BuildStatus;
  step?: string;
  message?: string;
  commit?: string;
  tag?: string;
  digest?: string;
  finishedAt?: Date;
}

/** Runs builds. Behind an interface, so tests can use a fake. */
export interface BuildEngine {
  /** Starts a build under this name. */
  start(options: {
    name: string;
    team: string;
    app: string;
    config: BuildConfig;
    registries: string[];
  }): Promise<void>;
  /** Undefined when the build is no longer known. */
  state(team: string, id: string): Promise<BuildState | undefined>;
  /** The end of a step's output; undefined when there is none (any more). */
  log(team: string, id: string, step: Step): Promise<string | undefined>;
}

interface WorkflowNode {
  type?: string;
  displayName?: string;
  phase?: string;
  message?: string;
  outputs?: { parameters?: { name: string; value?: string }[] };
}
interface Workflow {
  metadata?: { name?: string };
  status?: {
    phase?: string;
    message?: string;
    finishedAt?: string | null;
    nodes?: Record<string, WorkflowNode>;
  };
}

const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const TAG = /^[0-9a-f]{12}(-dev|-prod)?$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** What a Workflow object says about its build. */
export function readWorkflow(workflow: unknown): BuildState {
  const { metadata, status = {} } = workflow as Workflow;
  const nodes = Object.values(status.nodes ?? {});
  const steps = STEPS.map(name =>
    nodes.find(n => n.type === 'Container' && n.displayName === name),
  );
  const at = (phase: string[]) => {
    const i = steps.findIndex(s => s && phase.includes(s.phase ?? ''));
    return i < 0 ? undefined : i;
  };
  const id = metadata?.name ?? '';
  const outputs = new Map(
    nodes
      .flatMap(n => n.outputs?.parameters ?? [])
      .map(p => [p.name, p.value] as const),
  );
  const common = {
    id,
    commit: outputs.get('commit') || undefined,
    tag: outputs.get('tag') || undefined,
    digest: outputs.get('digest') || undefined,
    finishedAt: status.finishedAt ? new Date(status.finishedAt) : undefined,
  };
  switch (status.phase) {
    case 'Succeeded':
      // These go into Git, a branch name and a pull request.
      if (
        !COMMIT.test(common.commit ?? '') ||
        !TAG.test(common.tag ?? '') ||
        !DIGEST.test(common.digest ?? '')
      ) {
        return {
          id,
          finishedAt: common.finishedAt,
          status: 'failed',
          message: 'The build gave no valid version',
        };
      }
      return { ...common, status: 'succeeded' };
    case 'Failed':
    case 'Error': {
      // Later steps fail too, because the one before them did.
      const failed = at(['Failed', 'Error']);
      return {
        ...common,
        status: 'failed',
        step: failed === undefined ? undefined : STEPS[failed],
        message:
          failed === undefined
            ? status.message ?? 'The build could not run'
            : undefined,
      };
    }
    case 'Running': {
      const pod = nodes.find(n => n.type === 'Pod');
      if (!pod || pod.phase === 'Pending') {
        return { ...common, status: 'queued', message: pod?.message };
      }
      const done = steps.filter(s => s?.phase === 'Succeeded').length;
      return { ...common, status: 'running', step: STEPS[done] };
    }
    default:
      return { ...common, status: 'queued' };
  }
}

const isNotFound = (e: unknown) =>
  (e as { code?: number })?.code === 404 ||
  (e as { statusCode?: number })?.statusCode === 404;

const WORKFLOWS = {
  group: 'argoproj.io',
  version: 'v1alpha1',
  plural: 'workflows',
};

/** The Workflow for a build. It can only name our template and fill in its parameters. */
export function buildWorkflow(options: {
  name: string;
  team: string;
  app: string;
  config: BuildConfig;
  registries: string[];
}) {
  const { name, team, app, config, registries } = options;
  const { source, kind, image, env } = config;
  const registry = matchRegistry(image, registries) ?? '';
  const parameters: Record<string, string> = {
    app,
    'repo-url': source.repo,
    branch: source.branch,
    'source-dir': source.folder,
    kind,
    image,
    // A frontend is built for one environment.
    'tag-suffix': kind === 'frontend' ? '-dev' : '',
    'build-env': Object.entries(env)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n'),
    'source-login': loginKey(normaliseRepoUrl(source.repo)),
    'registry-login': loginKey(registry),
  };
  return {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'Workflow',
    metadata: {
      name,
      namespace: buildNamespace(team),
      labels: {
        'app.kubernetes.io/managed-by': 'anchor-builds',
        'anchor.dev/team': team,
        'anchor.dev/app': app,
      },
    },
    spec: {
      workflowTemplateRef: { name: TEMPLATE },
      arguments: {
        parameters: Object.entries(parameters).map(([key, value]) => ({
          name: key,
          value,
        })),
      },
    },
  };
}

export type EngineCoreApi = Pick<
  CoreV1Api,
  'listNamespacedPod' | 'readNamespacedPodLog'
>;
export type EngineCustomApi = Pick<
  CustomObjectsApi,
  'getNamespacedCustomObject' | 'createNamespacedCustomObject'
>;

export class ArgoBuildEngine implements BuildEngine {
  constructor(
    private apis?: { core: EngineCoreApi; custom: EngineCustomApi },
  ) {}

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

  async start(options: Parameters<BuildEngine['start']>[0]) {
    await this.client().custom.createNamespacedCustomObject({
      ...WORKFLOWS,
      namespace: buildNamespace(options.team),
      body: buildWorkflow(options),
    });
  }

  async state(team: string, id: string) {
    try {
      return readWorkflow(
        await this.client().custom.getNamespacedCustomObject({
          ...WORKFLOWS,
          namespace: buildNamespace(team),
          name: id,
        }),
      );
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
  }

  async log(team: string, id: string, step: Step) {
    const namespace = buildNamespace(team);
    const { core } = this.client();
    try {
      const { items } = await core.listNamespacedPod({
        namespace,
        labelSelector: `workflows.argoproj.io/workflow=${id}`,
      });
      const pod = items[0]?.metadata?.name;
      if (!pod) return undefined;
      const log = await core.readNamespacedPodLog({
        namespace,
        name: pod,
        container: step,
        tailLines: 1000,
        // Counted from the start of these lines, so read more and keep the end.
        limitBytes: 16 * MAX_LOG,
      });
      return log
        .split('\n')
        .filter(line => !ARGO_LINE.test(line))
        .join('\n')
        .slice(-MAX_LOG);
    } catch (e) {
      // 400: the container has not started yet.
      if (isNotFound(e) || (e as { code?: number })?.code === 400) {
        return undefined;
      }
      throw e;
    }
  }
}
