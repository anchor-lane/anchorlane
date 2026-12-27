import {
  hostInKnownHosts,
  matchesSourceRepos,
  normaliseRepoUrl,
  parseRepoUrl,
  repoSecretName,
} from './repoUrl';

/** Mirrored in scaffolder-anchor-actions/src/actions/byo/repoCredentials.test.ts. */
const NAME_FIXTURES: [string, string][] = [
  ['https://github.com/acme/app', 'anchor-repo-acme-aac23a0f5f'],
  ['https://GitHub.com/acme/app.git', 'anchor-repo-acme-aac23a0f5f'],
  ['https://GITHUB.COM/ACME/App', 'anchor-repo-acme-aac23a0f5f'],
  ['git@github.com:acme/app.git', 'anchor-repo-acme-f8980692a9'],
  ['ssh://git@github.com/acme/app', 'anchor-repo-acme-f8980692a9'],
  ['ssh://git@GitHub.com:2222/acme/app.git', 'anchor-repo-acme-c20a98e7b7'],
];
const REJECTED_URLS = [
  'https://github.com/acme/app/',
  'https://github.com/acme/../evil/app',
  'https://github.com/acme/./app',
  'https://github.com/acme/%2e%2e/app',
  'https://github.com/acme/%2E/app',
  'https://github.com/acme%2Fapp',
  'https://github.com/acme%2fapp',
  'https://github.com/acme//app',
  'https://github.com/acme/app?x=1',
  'https://github.com/acme/app#frag',
  'https://github.com/acme/ap p',
  'https://github.com/acme/app\u0000',
  'https://github.com/acme/app\n',
  'https://*.com/acme/app',
  'https://git*.com/acme/app',
  'https://github.com',
  'https://user@github.com/acme/app',
  'https://user:pw@github.com/acme/app',
  'ssh://git:pw@github.com/acme/app',
  'ssh://deploy@github.com/acme/app',
  'ssh://git*@github.com/acme/app',
  'deploy@github.com:acme/app',
  'git@*.com:acme/app',
  'git@github.com:/acme/app',
  'git@github.com:acme/../app',
  'http://github.com/acme/app',
  'ftp://github.com/acme/app',
  'not a url',
];

describe('repoUrl', () => {
  it('normalises like Argo CD NormalizeGitURL', () => {
    expect(normaliseRepoUrl('https://GitHub.com/ACME/App.git')).toBe(
      'https://github.com/acme/app',
    );
    expect(normaliseRepoUrl('git@GitHub.com:acme/app.git')).toBe(
      'git@github.com/acme/app',
    );
    expect(normaliseRepoUrl('ssh://git@github.com/acme/app')).toBe(
      'git@github.com/acme/app',
    );
    expect(normaliseRepoUrl('ssh://git@github.com:2222/acme/app.git')).toBe(
      'git@github.com:2222/acme/app',
    );
    // Argo CD keeps a trailing slash, so it is not stripped here either.
    expect(normaliseRepoUrl('https://github.com/acme/app/')).toBe(
      'https://github.com/acme/app/',
    );
  });

  it.each(NAME_FIXTURES)('names %s as %s', (url, name) => {
    expect(repoSecretName('acme', url)).toBe(name);
  });

  it('maps case and scheme variants to one name', () => {
    expect(
      new Set(
        ['https://github.com/acme/app', 'HTTPS://GITHUB.COM/ACME/APP.GIT'].map(
          u => repoSecretName('acme', u),
        ),
      ).size,
    ).toBe(1);
    expect(repoSecretName('acme', 'git@github.com:acme/app')).toBe(
      repoSecretName('acme', 'ssh://git@github.com/acme/app'),
    );
  });

  it('pins the secret name format', () => {
    expect(repoSecretName('acme', 'https://github.com/acme/app')).toMatch(
      /^anchor-repo-acme-[0-9a-f]{10}$/,
    );
    expect(
      repoSecretName('a'.repeat(40), 'https://x.io/a').length,
    ).toBeLessThanOrEqual(63);
  });

  it.each(REJECTED_URLS)('rejects %j without echoing it', url => {
    let message = '';
    try {
      parseRepoUrl(url);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('pw');
    expect(message).not.toContain('deploy');
    expect(message).not.toContain(url);
  });

  it('classifies ssh forms and requires the user git', () => {
    expect(parseRepoUrl('git@github.com:acme/app.git')).toMatchObject({
      kind: 'ssh',
      host: 'github.com',
    });
    expect(parseRepoUrl('ssh://git@git.x.io:2222/acme/app')).toMatchObject({
      kind: 'ssh',
      host: 'git.x.io',
      port: '2222',
    });
    expect(() => parseRepoUrl('ssh://Git@git.x.io/acme/app')).toThrow(
      /user "git"/,
    );
  });

  describe('sourceRepos matching (Argo CD IsSourcePermitted)', () => {
    const u = 'https://github.com/acme/app';
    const m = (url: string, repos: string[]) =>
      matchesSourceRepos(normaliseRepoUrl(url), repos);

    it('matches globs with * not crossing /', () => {
      expect(m(u, ['https://github.com/acme/*'])).toBe(true);
      expect(m(u, ['https://github.com/other/*'])).toBe(false);
      expect(m(u, ['https://github.com/*'])).toBe(false);
      expect(
        m('https://github.com/acme/team/app', ['https://github.com/acme/*']),
      ).toBe(false);
      expect(m(u, ['https://github.com/*/app'])).toBe(true);
      expect(m(u, ['https://github.com/acme/a*'])).toBe(true);
    });

    it('lets ** cross /', () => {
      expect(m(u, ['https://github.com/**'])).toBe(true);
      expect(
        m('https://github.com/acme/team/app', ['https://github.com/acme/**']),
      ).toBe(true);
      expect(m('https://gitlab.com/acme/app', ['https://github.com/**'])).toBe(
        false,
      );
    });

    it('treats ? as one non-/ character', () => {
      expect(m(u, ['https://github.com/acme/ap?'])).toBe(true);
      expect(m(u, ['https://github.com/acme/a?'])).toBe(false);
      expect(
        m('https://github.com/acme/a/b', ['https://github.com/acme/a?b']),
      ).toBe(false);
    });

    it('treats a lone * as everything', () => {
      expect(m(u, ['*'])).toBe(true);
    });

    it('lets deny entries win, normalised like allow entries', () => {
      expect(m(u, ['*', '!https://github.com/acme/app'])).toBe(false);
      expect(
        m(u, ['https://github.com/acme/*', '!https://github.com/acme/app.git']),
      ).toBe(false);
      expect(
        m(u, ['!https://github.com/acme/app', 'https://github.com/acme/*']),
      ).toBe(false);
      // Uppercase deny pattern against the lower-cased URL.
      expect(
        m(u, ['https://github.com/acme/*', '!HTTPS://GitHub.com/ACME/App']),
      ).toBe(false);
      expect(
        m(u, ['https://github.com/acme/*', '!https://github.com/acme/other']),
      ).toBe(true);
    });

    it('matches scp and ssh:// forms against each other', () => {
      expect(
        m('ssh://git@github.com/acme/app', ['git@github.com:acme/*']),
      ).toBe(true);
      expect(
        m('git@github.com:acme/app.git', ['ssh://git@github.com/acme/*']),
      ).toBe(true);
      expect(m('git@github.com:acme/app', ['https://github.com/acme/*'])).toBe(
        false,
      );
    });

    it('matches case-insensitively and ignores a .git suffix on the entry', () => {
      expect(
        m('https://GitHub.com/Acme/App', ['https://github.com/acme/app.git']),
      ).toBe(true);
      expect(m(u, ['HTTPS://GITHUB.COM/ACME/*'])).toBe(true);
    });

    it('fails closed on {} [] and escapes: allow entries match nothing, deny entries deny all', () => {
      expect(m(u, ['https://github.com/{acme,other}/app'])).toBe(false);
      expect(m(u, ['https://github.com/acme/[a]pp'])).toBe(false);
      expect(m(u, ['https://github.com/acme/\\app'])).toBe(false);
      expect(m(u, ['*', '!https://github.com/{x,y}/app'])).toBe(false);
    });

    it('permits nothing for an empty list', () => {
      expect(m(u, [])).toBe(false);
    });
  });

  it('finds hosts in known_hosts, honouring ports', () => {
    const kh =
      '# c\ngithub.com ssh-ed25519 AAAA\n[git.x.io]:2222,1.2.3.4 ssh-rsa BBBB\n|1|abc|def ssh-rsa CCCC\n';
    expect(hostInKnownHosts(kh, 'github.com')).toBe(true);
    expect(hostInKnownHosts(kh, 'GitHub.com')).toBe(true);
    expect(hostInKnownHosts(kh, 'git.x.io', '2222')).toBe(true);
    expect(hostInKnownHosts(kh, 'git.x.io')).toBe(false);
    expect(hostInKnownHosts(kh, 'gitlab.com')).toBe(false);
  });
});
