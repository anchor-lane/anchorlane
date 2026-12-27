import { readBuildFile, writeBuildFile } from './buildFile';

const team = {
  name: 'acme',
  gitopsRepoUrl: 'https://git.test/acme/gitops',
  registries: ['ghcr.io/acme'],
  sourceRepos: ['https://git.test/acme/gitops', 'https://git.test/acme/*'],
};
const file = (over = '') => `
source:
  repo: https://git.test/acme/users.git
  branch: main
kind: service
image: ghcr.io/acme/users
${over}`;

describe('build.yaml', () => {
  it('is read back as it was written', () => {
    const config = readBuildFile(
      file('env: { VITE_API_URL: https://api.test, N: 1, NO: "no" }'),
      team,
    );
    expect(config).toEqual({
      source: {
        repo: 'https://git.test/acme/users.git',
        branch: 'main',
        folder: '.',
      },
      kind: 'service',
      image: 'ghcr.io/acme/users',
      env: { VITE_API_URL: 'https://api.test', N: '1', NO: 'no' },
    });
    expect(readBuildFile(writeBuildFile(config), team)).toEqual(config);
  });

  it.each([
    [
      'https://git.test/acme/users.git',
      'https://evil.test/a/b',
      'not on the list',
    ],
    [
      'https://git.test/acme/users.git',
      'https://git.test/acme/a/b',
      'not on the list',
    ],
    [
      'https://git.test/acme/users.git',
      'https://10.0.0.1/a/b',
      'not on the list',
    ],
    [
      'https://git.test/acme/users.git',
      'git@git.test:acme/users',
      'source.repo',
    ],
    [
      'https://git.test/acme/users.git',
      'https://x@git.test/acme/users',
      'source.repo',
    ],
    ['branch: main', 'branch: --upload-pack=x', 'branch name'],
    ['branch: main', 'folder: ../x', 'folder in the repository'],
    ['branch: main', 'folder: /etc', 'folder in the repository'],
    ['kind: service', 'kind: job', 'service or frontend'],
    ['ghcr.io/acme/users', 'evil.test/acme/users', 'not in a registry'],
    ['ghcr.io/acme/users', 'ghcr.io/acme-evil/users', 'not in a registry'],
    [
      'kind: service',
      'kind: service\nenv: { DB_PASSWORD: x }',
      'looks like a secret',
    ],
    [
      'kind: service',
      'kind: service\nenv: { A: "{{workflow.name}}" }',
      'must not contain',
    ],
    ['kind: service', 'kind: service\nenv: { A: "x\\ny" }', 'one line'],
    ['kind: service', 'kind: service\nenv: { A: { b: 1 } }', 'one line'],
    ['kind: service', 'kind: [', 'valid YAML'],
    ['acme/users.git', 'acme/gitops.git', 'GitOps repository'],
    [
      'kind: service',
      `kind: service\nenv: { A: ${'x'.repeat(2001)} }`,
      'longer than',
    ],
  ])('refuses %s changed to %s', (from, to, message) => {
    expect(() => readBuildFile(file().replace(from, to), team)).toThrow(
      message,
    );
  });
});
