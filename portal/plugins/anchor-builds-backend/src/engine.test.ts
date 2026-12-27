import { ArgoBuildEngine, buildWorkflow, readWorkflow } from './engine';

const node = (displayName: string, phase: string, type = 'Container') => ({
  displayName,
  phase,
  type,
});
const workflow = (phase: string | undefined, nodes: object[], over = {}) => ({
  metadata: { name: 'users-1' },
  status: { phase, nodes: Object.fromEntries(nodes.entries()), ...over },
});

describe('readWorkflow', () => {
  it('knows a build that waits', () => {
    expect(readWorkflow({ metadata: { name: 'a' } }).status).toBe('queued');
    expect(
      readWorkflow(
        workflow('Running', [
          { ...node('a', 'Pending', 'Pod'), message: 'exceeded quota' },
        ]),
      ),
    ).toMatchObject({ status: 'queued', message: 'exceeded quota' });
  });

  it('knows the step that runs', () => {
    expect(
      readWorkflow(
        workflow('Running', [
          node('a', 'Running', 'Pod'),
          node('clone', 'Succeeded'),
          node('build', 'Running'),
          node('scan', 'Running'),
        ]),
      ),
    ).toMatchObject({ status: 'running', step: 'build' });
  });

  it('names the first step that failed', () => {
    const state = readWorkflow(
      workflow(
        'Failed',
        [
          node('sign', 'Failed'),
          node('push', 'Failed'),
          node('scan', 'Failed'),
          node('build', 'Succeeded'),
        ],
        { finishedAt: '2026-01-01T00:00:00Z' },
      ),
    );
    expect(state).toMatchObject({ status: 'failed', step: 'scan' });
    expect(state.finishedAt).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(
      readWorkflow(workflow('Error', [], { message: 'no template' })),
    ).toMatchObject({ status: 'failed', message: 'no template' });
  });

  it('reads the version of a finished build', () => {
    const parameters = [
      { name: 'commit', value: 'a'.repeat(40) },
      { name: 'tag', value: 'a'.repeat(12) },
      { name: 'digest', value: `sha256:${'b'.repeat(64)}` },
    ];
    expect(
      readWorkflow(
        workflow('Succeeded', [
          { ...node('a', 'Succeeded', 'Pod'), outputs: { parameters } },
        ]),
      ),
    ).toMatchObject({
      status: 'succeeded',
      commit: 'a'.repeat(40),
      tag: 'a'.repeat(12),
      digest: `sha256:${'b'.repeat(64)}`,
    });
    for (const [i, value] of ['x', '../../x', '`@me`'].entries()) {
      const wrong = parameters.map((p, k) => (k === i ? { ...p, value } : p));
      expect(
        readWorkflow(
          workflow('Succeeded', [
            {
              ...node('a', 'Succeeded', 'Pod'),
              outputs: { parameters: wrong },
            },
          ]),
        ),
      ).toEqual({
        id: 'users-1',
        finishedAt: undefined,
        status: 'failed',
        message: 'The build gave no valid version',
      });
    }
  });
});

it('a Workflow only names the template and its parameters', () => {
  const { metadata, spec } = buildWorkflow({
    name: 'web-1',
    team: 'acme',
    app: 'web',
    registries: ['ghcr.io/acme'],
    config: {
      source: {
        repo: 'https://git.test/a/web.git',
        branch: 'main',
        folder: 'ui',
      },
      kind: 'frontend',
      image: 'ghcr.io/acme/web',
      env: { VITE_A: '1', VITE_B: 'x y' },
    },
  });
  expect(metadata.namespace).toBe('byo-acme-build');
  expect(Object.keys(spec)).toEqual(['workflowTemplateRef', 'arguments']);
  expect(
    Object.fromEntries(spec.arguments.parameters.map(p => [p.name, p.value])),
  ).toEqual({
    app: 'web',
    'repo-url': 'https://git.test/a/web.git',
    branch: 'main',
    'source-dir': 'ui',
    kind: 'frontend',
    image: 'ghcr.io/acme/web',
    'tag-suffix': '-dev',
    'build-env': 'VITE_A=1\nVITE_B=x y',
    'source-login': expect.stringMatching(/^[0-9a-f]{16}$/),
    'registry-login': expect.stringMatching(/^[0-9a-f]{16}$/),
  });
});

it('a log that is gone is no error', async () => {
  const engine = new ArgoBuildEngine({
    core: {
      listNamespacedPod: async () => ({ items: [] }),
      readNamespacedPodLog: async () => 'text',
    } as any,
    custom: {
      getNamespacedCustomObject: async () => {
        throw Object.assign(new Error('gone'), { code: 404 });
      },
    } as any,
  });
  expect(await engine.log('acme', 'x', 'build')).toBeUndefined();
  expect(await engine.state('acme', 'x')).toBeUndefined();
});

it('leaves the lines of Argo Workflows out of a log', async () => {
  const engine = new ArgoBuildEngine({
    core: {
      listNamespacedPod: async () => ({ items: [{ metadata: { name: 'p' } }] }),
      readNamespacedPodLog: async () =>
        'time=2026-01-01T00:00:00Z level=INFO msg="waiting for dependency" argo=true dependency=x\nPushed a\ntime=now is mine',
    } as any,
    custom: {} as any,
  });
  expect(await engine.log('acme', 'x', 'push')).toBe(
    'Pushed a\ntime=now is mine',
  );
});
