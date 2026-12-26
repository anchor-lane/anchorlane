/** @jest-environment node */
import { GitopsRepo } from './gitopsRepo';
import { startGitServer } from './gitServer.testutil';

jest.setTimeout(30_000); // runs a real Git server

const login = { username: 'bot', password: 's3cret-token' };

describe('GitopsRepo, against a real Git server', () => {
  let server: Awaited<ReturnType<typeof startGitServer>>;
  beforeEach(async () => {
    server = await startGitServer(login);
  });
  afterEach(() => server.close());

  const add = (branch: string, files: Record<string, string>) =>
    GitopsRepo.open(server.url, login, repo =>
      repo.pushBranch({ branch, files, message: `feat: ${branch}` }),
    );

  it('reads files of the newest commit', async () => {
    server.commit({ 'README.md': 'old' });
    server.commit({ 'README.md': 'new', 'dev/users/values.yaml': 'a: 1\n' }, [
      'dev/link',
      '/etc/passwd',
    ]);
    await GitopsRepo.open(server.url, login, async repo => {
      expect(repo.defaultBranch).toBe('trunk');
      expect(await repo.readFile('README.md')).toBe('new');
      expect(await repo.readFile('dev/users/values.yaml')).toBe('a: 1\n');
      expect(await repo.readFile('dev/users/values.yaml', 2)).toBeUndefined();
      expect(await repo.readFile('dev/link')).toBeUndefined();
      expect(await repo.readFile('dev/none/values.yaml')).toBeUndefined();
      expect(await repo.folders()).toEqual(['dev']);
      expect(await repo.folders('dev')).toEqual(['users']);
      expect(await repo.folders('prod')).toEqual([]);
    });
  });

  it('refuses a small download that unpacks to a lot', async () => {
    server.commit({ 'dev/bomb': '0'.repeat(60 * 1024 * 1024) });
    const use = jest.fn();
    await expect(GitopsRepo.open(server.url, login, use)).rejects.toThrow(
      'cannot be read: it has a file over 1 MB',
    );
    expect(use).not.toHaveBeenCalled();
  });

  it('knows whether a login may push', async () => {
    server.commit({ a: '1' });
    await expect(
      GitopsRepo.requirePush(server.url, login),
    ).resolves.toBeUndefined();
    await expect(
      GitopsRepo.requirePush(server.url, { ...login, password: 'x' }),
    ).rejects.toThrow('refused the login');
  });

  it('pushes a branch and keeps everything else', async () => {
    server.commit({
      'README.md': 'hi',
      'dev/users/values.yaml': 'users',
      'dev/users/extra.txt': 'keep',
    });
    const before = server.git('rev-parse', 'trunk');
    await add('add-config', {
      'dev/config/config.yaml': 'name: config\n',
      'dev/users/values.yaml': 'changed',
      'prod/config/values.yaml': 'é\n',
    });
    expect(server.git('rev-parse', 'trunk')).toBe(before);
    expect(server.git('rev-parse', 'add-config^')).toBe(before);
    expect(
      server.git('ls-tree', '-r', '--name-only', 'add-config').split('\n'),
    ).toEqual([
      'README.md',
      'dev/config/config.yaml',
      'dev/users/extra.txt',
      'dev/users/values.yaml',
      'prod/config/values.yaml',
    ]);
    expect(server.git('show', 'add-config:prod/config/values.yaml')).toBe('é');
    expect(server.git('fsck', '--strict')).toBe('');
  });

  it('does not touch a branch that exists', async () => {
    server.commit({ 'README.md': 'hi' });
    await add('add-users', { 'a.txt': '1' });
    const first = server.git('rev-parse', 'add-users');
    await expect(add('add-users', { 'a.txt': '2' })).rejects.toThrow(
      'already has a branch add-users',
    );
    expect(server.git('rev-parse', 'add-users')).toBe(first);
  });

  it('deletes a branch', async () => {
    server.commit({ 'README.md': 'hi' });
    await add('add-users', { 'a.txt': '1' });
    await GitopsRepo.open(server.url, login, r => r.deleteBranch('add-users'));
    expect(server.git('branch', '--list', 'add-users')).toBe('');
  });

  it('refuses paths outside the repository', async () => {
    server.commit({ 'README.md': 'hi' });
    for (const file of ['../x', '/etc/x', 'a/../../x', 'a//b', '.git/../x']) {
      await expect(add('bad', { [file]: '1' })).rejects.toThrow('Invalid path');
    }
  });

  it('explains an empty repository, a wrong login and a missing repository', async () => {
    const open = (url: string, password = login.password) =>
      GitopsRepo.open(url, { ...login, password }, async () => {});
    await expect(open(server.url)).rejects.toThrow('is empty');
    server.commit({ 'README.md': 'hi' });
    const refused = open(server.url, 'wrong-token');
    await expect(refused).rejects.toThrow('refused the login');
    await expect(refused).rejects.not.toThrow('wrong-token');
    await expect(open(server.url.replace('gitops', 'nothing'))).rejects.toThrow(
      'does not know',
    );
    await expect(open('http://127.0.0.1:1/x.git')).rejects.toThrow(
      'cannot be reached',
    );
  });
});
