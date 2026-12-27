import {
  ConflictError,
  InputError,
  NotAllowedError,
  ServiceUnavailableError,
} from '@backstage/errors';
import fs from 'fs';
import git, { TreeEntry } from 'isomorphic-git';
import os from 'os';
import path from 'path';
import { GitLogin } from './credentials';
import { gitHttp, platformGitHttp } from './gitHttp';

const AUTHOR = {
  name: 'Anchorlane',
  email: 'anchorlane@users.noreply.github.com',
};

/** Paths written or read here: plain relative ones. */
const SAFE_PATH =
  /^(?!.*(^|\/)\.{1,2}(\/|$))[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

/** Turns an isomorphic-git error into one a person can act on. Never contains the login. */
function explain(error: unknown): Error {
  const e = error as {
    code?: string;
    data?: { statusCode?: number };
    message?: string;
    name?: string;
    cause?: { code?: string };
  };
  const status = e?.code === 'HttpError' ? e.data?.statusCode : undefined;
  if (status === 401 || status === 403 || e?.code === 'UserCanceledError') {
    return new NotAllowedError(
      "The Git host refused the login for the team's GitOps repository. Enter a token that can write to it.",
    );
  }
  if (status === 404) {
    return new InputError(
      "The Git host does not know the team's GitOps repository, or the token may not see it.",
    );
  }
  if (status) {
    return new ServiceUnavailableError(
      `The Git host answered with HTTP ${status}`,
    );
  }
  if (e?.code === 'PushRejectedError' || e?.code === 'GitPushError') {
    return new ConflictError(
      'The Git host refused the push. A branch rule may forbid it, or the branch changed meanwhile.',
    );
  }
  if (e?.name === 'TypeError' && e.message === 'fetch failed') {
    return new ServiceUnavailableError(
      `The Git host cannot be reached (${e.cause?.code ?? 'no answer'})`,
    );
  }
  return error instanceof Error ? error : new Error('Git failed');
}

/**
 * The newest state of a repository. Files are read from Git objects and never written out, so
 * nothing in the repository (a symbolic link, for example) can reach the portal's disk.
 */
export class GitopsRepo {
  private constructor(
    private readonly dir: string,
    readonly url: string,
    readonly login: GitLogin | undefined,
    readonly defaultBranch: string,
    /** Newest commit of the default branch. */
    readonly head: string,
  ) {}

  private static remote(url: string, login?: GitLogin) {
    return {
      http: gitHttp,
      url,
      onAuth: () => login ?? { cancel: true },
      onAuthFailure: () => ({ cancel: true }),
    };
  }

  /**
   * Fails unless this login may push. A public repository can be read with any login, so reading it
   * proves nothing.
   */
  static async requirePush(url: string, login: GitLogin): Promise<void> {
    try {
      await git.listServerRefs({
        ...GitopsRepo.remote(url, login),
        forPush: true,
        protocolVersion: 1, // version 2 has no pushing
      });
    } catch (e) {
      throw explain(e);
    }
  }

  /** Branches of a repository and their newest commits, without downloading it. */
  static async branches(url: string, login?: GitLogin) {
    try {
      const refs = await git.listServerRefs({
        ...GitopsRepo.remote(url, login),
        symrefs: true,
      });
      const branches = new Map<string, string>();
      for (const { ref, oid } of refs) {
        if (ref.startsWith('refs/heads/')) branches.set(ref.slice(11), oid);
      }
      const target = refs.find(r => r.ref === 'HEAD')?.target;
      return {
        branches,
        defaultBranch: target?.replace(/^refs\/heads\//, ''),
      };
    } catch (e) {
      throw explain(e);
    }
  }

  /** Downloads the newest commit, runs `use`, and removes the download. */
  static async open<T>(
    url: string,
    login: GitLogin | undefined,
    use: (repo: GitopsRepo) => Promise<T>,
    /** The platform's own repository, which is trusted and may be larger. */
    platform = false,
  ): Promise<T> {
    const { branches, defaultBranch } = await GitopsRepo.branches(url, login);
    const head = defaultBranch && branches.get(defaultBranch);
    if (!head) {
      throw new InputError(
        "The team's GitOps repository is empty. Give it a first commit, such as a README.",
      );
    }
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gitops-'));
    try {
      try {
        await git.clone({
          ...GitopsRepo.remote(url, login),
          ...(platform && { http: platformGitHttp }),
          fs,
          dir,
          ref: defaultBranch,
          singleBranch: true,
          depth: 1,
          noTags: true,
          noCheckout: true,
        });
      } catch (e) {
        throw explain(e);
      }
      const oid = await git.resolveRef({
        fs,
        dir,
        ref: `refs/remotes/origin/${defaultBranch}`,
      });
      return await use(new GitopsRepo(dir, url, login, defaultBranch, oid));
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  }

  /** What isomorphic-git has read, so that it opens the download once. */
  private readonly cache = {};
  private readonly trees = new Map<string, Promise<TreeEntry[]>>();

  /** Entries of a folder; none when it does not exist. Each folder is read once. */
  private tree(folder = ''): Promise<TreeEntry[]> {
    let entries = this.trees.get(folder);
    if (!entries) {
      entries = this.readTree(folder);
      this.trees.set(folder, entries);
    }
    return entries;
  }

  private async readTree(folder: string): Promise<TreeEntry[]> {
    let oid = this.head;
    if (folder) {
      const slash = folder.lastIndexOf('/');
      const parent = await this.tree(folder.slice(0, Math.max(slash, 0)));
      const name = folder.slice(slash + 1);
      const entry = parent.find(e => e.path === name);
      if (entry?.type !== 'tree') return [];
      oid = entry.oid;
    }
    const { dir, cache } = this;
    return (await git.readTree({ fs, dir, cache, oid })).tree;
  }

  /** Names of the folders in a folder; none when it does not exist. */
  async folders(filepath?: string): Promise<string[]> {
    return (await this.tree(filepath))
      .filter(e => e.type === 'tree')
      .map(e => e.path);
  }

  /** Text of a normal file; undefined when there is none or it is over `maxBytes`. */
  async readFile(
    filepath: string,
    maxBytes = 256 * 1024,
  ): Promise<string | undefined> {
    const slash = filepath.lastIndexOf('/');
    const entry = (
      await this.tree(slash < 0 ? undefined : filepath.slice(0, slash))
    ).find(e => e.path === filepath.slice(slash + 1));
    if (entry?.type !== 'blob' || !/^0?100/.test(entry.mode)) return undefined;
    const { blob } = await git.readBlob({
      fs,
      dir: this.dir,
      cache: this.cache,
      oid: entry.oid,
    });
    return blob.byteLength > maxBytes
      ? undefined
      : Buffer.from(blob).toString('utf8');
  }

  /** Tree with these files added or replaced; everything else stays as it is. */
  private async writeTree(
    base: TreeEntry[],
    files: Map<string, string>,
    prefix = '',
  ): Promise<string> {
    const entries = new Map(base.map(e => [e.path, e]));
    const below = new Map<string, Map<string, string>>();
    for (const [file, content] of files) {
      const [first, ...rest] = file.split('/');
      if (rest.length === 0) {
        const oid = await git.writeBlob({
          fs,
          dir: this.dir,
          blob: Buffer.from(content, 'utf8'),
        });
        entries.set(first, { mode: '100644', path: first, oid, type: 'blob' });
      } else {
        const sub = below.get(first) ?? new Map<string, string>();
        below.set(first, sub.set(rest.join('/'), content));
      }
    }
    for (const [folder, sub] of below) {
      const full = `${prefix}${folder}`;
      const existing =
        entries.get(folder)?.type === 'tree' ? await this.tree(full) : [];
      const oid = await this.writeTree(existing, sub, `${full}/`);
      entries.set(folder, { mode: '040000', path: folder, oid, type: 'tree' });
    }
    return git.writeTree({ fs, dir: this.dir, tree: [...entries.values()] });
  }

  /** One commit on top of the default branch, not pushed yet. */
  private async commit(
    ref: string,
    files: Record<string, string>,
    message: string,
  ): Promise<string> {
    for (const file of Object.keys(files)) {
      if (!SAFE_PATH.test(file)) throw new InputError(`Invalid path ${file}`);
    }
    const { dir, head } = this;
    const tree = await this.writeTree(
      await this.tree(),
      new Map(Object.entries(files)),
    );
    await git.writeRef({ fs, dir, ref, value: head, force: true });
    return git.commit({
      fs,
      dir,
      message,
      author: AUTHOR,
      tree,
      parent: [head],
      ref,
    });
  }

  /** Never forced: if the branch changed meanwhile, the host refuses the push. */
  private async push(ref: string) {
    try {
      await git.push({
        ...GitopsRepo.remote(this.url, this.login),
        fs,
        dir: this.dir,
        ref,
        remoteRef: ref,
      });
    } catch (e) {
      throw explain(e);
    }
  }

  /** Pushes a new branch with one commit on top of the default branch. */
  async pushBranch(options: {
    branch: string;
    files: Record<string, string>;
    message: string;
  }): Promise<string> {
    const { branch, files, message } = options;
    const ref = `refs/heads/${branch}`;
    const commit = await this.commit(ref, files, message);
    const { branches } = await GitopsRepo.branches(this.url, this.login);
    if (branches.has(branch)) {
      throw new ConflictError(
        `The GitOps repository already has a branch ${branch}. Merge it, or close its pull request and delete the branch.`,
      );
    }
    await this.push(ref);
    return commit;
  }

  /** Commits to the default branch itself. Fails with a ConflictError if a branch rule forbids it. */
  async pushCommit(
    files: Record<string, string>,
    message: string,
  ): Promise<string> {
    const ref = `refs/heads/${this.defaultBranch}`;
    const commit = await this.commit(ref, files, message);
    await this.push(ref);
    return commit;
  }

  async deleteBranch(branch: string) {
    try {
      await git.push({
        ...GitopsRepo.remote(this.url, this.login),
        fs,
        dir: this.dir,
        // Ignored for a deletion, but it must exist in the download.
        ref: `refs/remotes/origin/${this.defaultBranch}`,
        remoteRef: `refs/heads/${branch}`,
        delete: true,
      });
    } catch (e) {
      throw explain(e);
    }
  }
}
