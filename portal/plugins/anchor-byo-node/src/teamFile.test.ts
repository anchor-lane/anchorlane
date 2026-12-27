import YAML from 'yaml';
import {
  changeTeamFile,
  checkTeamName,
  gitopsAddress,
  memberName,
  registryAddress,
  sourcePattern,
  writeTeamFile,
} from './teamFile';

describe('team files', () => {
  it.each([
    [sourcePattern, 'https://gitlab.com/acme', 'https://gitlab.com/acme/*'],
    [
      sourcePattern,
      'https://ann@GitLab.com/Acme/',
      'https://gitlab.com/Acme/*',
    ],
    [sourcePattern, 'https://git.test/a/b/*', 'https://git.test/a/b/*'],
    [sourcePattern, 'https://git.test/a/b.git', 'https://git.test/a/b.git'],
    [gitopsAddress, 'https://git.test/a/b', 'https://git.test/a/b.git'],
    [registryAddress, 'https://GHCR.io/Acme/', 'ghcr.io/acme'],
    [registryAddress, 'registry.test:5000/a/b', 'registry.test:5000/a/b'],
    [memberName, 'user:default/ann', 'ann'],
  ])('%p reads %s', (read, input, expected) => {
    expect(read(input)).toBe(expected);
  });

  it.each([
    [sourcePattern, 'https://gitlab.com'],
    [sourcePattern, 'https://*/a'],
    [sourcePattern, 'https://gitlab.com/*'],
    [sourcePattern, 'http://gitlab.com/a'],
    [sourcePattern, 'https://gitlab.com/{a,b}/c'],
    [gitopsAddress, 'https://git.test/a/*'],
    [gitopsAddress, 'https://git.test/a/../b'],
    [registryAddress, 'acme'],
    [registryAddress, 'ghcr.io/a b'],
    [memberName, 'group:default/platform'],
    [checkTeamName, 'platform'],
    [checkTeamName, 'keycloak'],
    [gitopsAddress, 'https://10.0.0.1/a/b'],
    [checkTeamName, 'team-orders'],
    [checkTeamName, 'byo-x'],
    [checkTeamName, 'A'],
  ])('%p refuses %s', (read, input) => {
    expect(() => read(input)).toThrow();
  });

  it('changes only what is given', () => {
    const text = `# by hand
name: acme
members: [ann]
gitopsRepoURL: https://git.test/a/gitops.git
sourcePatterns:
  - https://git.test/a/* # ours
quota: large
`;
    const { text: next, done } = changeTeamFile(text, {
      add: { members: ['bob', 'ann'], registries: ['ghcr.io/acme'] },
      remove: { members: ['ann'] },
    });
    expect(YAML.parse(next)).toEqual({
      ...YAML.parse(text),
      members: ['bob'],
      registries: ['ghcr.io/acme'],
    });
    expect(next).toContain('# by hand');
    expect(next).toContain('# ours');
    expect(done).toEqual([
      'Members added: `bob`',
      'Members removed: `ann`',
      'Registries added: `ghcr.io/acme`',
    ]);
    expect(changeTeamFile(text, {}).done).toEqual([]);
    expect(() =>
      changeTeamFile(text, { remove: { registries: ['x'] } }),
    ).toThrow('x is not in the list');
    expect(() =>
      changeTeamFile(text, {
        remove: { sourcePatterns: ['https://git.test/a/*'] },
      }),
    ).toThrow('at least one source');
  });

  it('text from a user stays text', () => {
    const file = writeTeamFile({
      name: 'acme',
      description: 'a: b # c\nmembers: [x]',
      members: ['ann', 'ann', 'no', '1_000'],
      gitopsRepoURL: 'https://git.test/a/b.git',
      sourcePatterns: ['https://git.test/a/*'],
      registries: [],
    });
    expect(YAML.parse(file)).toMatchObject({
      description: 'a: b # c\nmembers: [x]',
      members: ['ann', 'no', '1_000'],
    });
    // As Argo CD reads it.
    expect(YAML.parse(file, { version: '1.1' }).members).toEqual([
      'ann',
      'no',
      '1_000',
    ]);
  });
});
