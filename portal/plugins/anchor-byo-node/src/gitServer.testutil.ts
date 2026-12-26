import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

/** A real Git server (git http-backend) with one repository and a login, for tests. */
export async function startGitServer(login: {
  username: string;
  password: string;
}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-server-'));
  const bare = path.join(root, 'team', 'gitops.git');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@test', '-C', cwd, ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'trunk');
  git(bare, 'config', 'http.receivepack', 'true');
  const backend = path.join(git(root, '--exec-path'), 'git-http-backend');
  const expected = `Basic ${Buffer.from(
    `${login.username}:${login.password}`,
  ).toString('base64')}`;

  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== expected) {
      res.writeHead(401, { 'www-authenticate': 'Basic' }).end();
      return;
    }
    const url = new URL(req.url!, 'http://localhost');
    const cgi = spawn(backend, {
      env: {
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: login.username,
        REQUEST_METHOD: req.method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
      },
    });
    req.pipe(cgi.stdin);
    const out: Buffer[] = [];
    cgi.stdout.on('data', d => out.push(d));
    cgi.on('close', () => {
      const all = Buffer.concat(out);
      const end = all.indexOf('\r\n\r\n');
      let status = 200;
      for (const line of all.subarray(0, end).toString().split('\r\n')) {
        const [name, value] = line.split(/:\s*/, 2);
        if (name.toLowerCase() === 'status') status = parseInt(value, 10);
        else if (value) res.setHeader(name, value);
      }
      res.writeHead(status).end(all.subarray(end + 4));
    });
  });
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    url: `http://127.0.0.1:${
      (server.address() as AddressInfo).port
    }/team/gitops.git`,
    bare,
    git: (...args: string[]) => git(bare, ...args),
    /** Commits files to trunk with the real Git. */
    commit(files: Record<string, string>, link?: [string, string]) {
      const work = fs.mkdtempSync(path.join(root, 'work-'));
      git(work, 'clone', '-q', bare, '.');
      for (const [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
        fs.writeFileSync(path.join(work, file), content);
      }
      if (link) fs.symlinkSync(link[1], path.join(work, link[0]));
      git(work, 'add', '-A');
      git(work, 'commit', '-q', '-m', 'change');
      git(work, 'push', '-q', 'origin', 'HEAD:trunk');
    },
    async close() {
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
