# Anchorlane's Dockerfile for a Node.js service without one of its own (ADR 0016, ADR 0030).
# Install with the lockfile's package manager, run the "build" script if there is one, and start what
# the "start" script starts, on distroless as UID 10001. No npm in the final image: it often has
# known vulnerabilities, and nothing needs it there.
FROM docker.io/library/node:22.24.0-trixie-slim@sha256:8aab0e10f343ab58893adc2250a47ec2bd1d3bf0d255e2d971a3045abbaea4e1 AS build
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app
COPY . .
# Values from the form for this environment, and an .npmrc for a private npm registry. Both are
# mounts: they are in no layer.
RUN --mount=type=secret,id=build-env,required=false --mount=type=secret,id=npmrc,target=/root/.npmrc,required=false <<'SH'
set -eu
if [ -s /run/secrets/build-env ]; then
  while IFS= read -r line; do [ -z "$line" ] || export "$line"; done < /run/secrets/build-env
fi
has() { node -e 'process.exit(require("./package.json").scripts?.[process.argv[1]] ? 0 : 1)' "$1"; }
if [ -f pnpm-lock.yaml ]; then
  pnpm install --frozen-lockfile
  if has build; then pnpm run build; fi
  pnpm prune --prod --ignore-scripts
elif [ -f yarn.lock ]; then
  if grep -q '^__metadata:' yarn.lock; then yarn install --immutable; else yarn install --frozen-lockfile; fi
  if has build; then yarn run build; fi
elif [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then
  npm ci --no-audit --no-fund
  if has build; then npm run build; fi
  npm prune --omit=dev --ignore-scripts --no-audit --no-fund
else
  npm install --no-audit --no-fund
  if has build; then npm run build; fi
  npm prune --omit=dev --ignore-scripts --no-audit --no-fund
fi
SH
# Turns "start" into the arguments of node: the final image has no shell to read it.
RUN <<'SH' node --input-type=module -
import fs from 'node:fs';
import path from 'node:path';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const fail = why => {
  console.error(`\nAnchorlane cannot start this app: ${why}\nChange "start" in package.json to "node <file>", or add a Dockerfile.\n`);
  process.exit(1);
};
const main = typeof pkg.main === 'string' ? pkg.main : 'index.js';
const start = pkg.scripts?.start ?? `node ${main}`;
if (/[|&;<>()$`\\*?"'\n]/.test(start)) fail(`its "start" script needs a shell: ${start}`);
const words = start.trim().split(/\s+/);
const env = {};
while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) {
  const [name, ...value] = words.shift().split('=');
  env[name] = value.join('=');
}
let args = words.slice(1);
if (words[0] !== 'node') {
  // A command of a package, such as "next start".
  const bin = path.join('node_modules/.bin', words[0] ?? '');
  if (!words[0] || !fs.existsSync(bin)) fail(`"${words[0]}" is not a production dependency`);
  const file = fs.realpathSync(bin);
  if (!/^#!.*\bnode\b/.test(fs.readFileSync(file, 'utf8').slice(0, 100))) fail(`"${words[0]}" is not a Node.js program`);
  args = [path.relative('/app', file), ...args];
}
fs.mkdirSync('/start');
fs.writeFileSync('/start/start.json', JSON.stringify({ args, env }));
fs.writeFileSync('/start/start.cjs', `const { args, env } = require('./start.json');
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, args, { stdio: 'inherit', env: { ...env, ...process.env } });
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => child.kill(signal));
child.on('error', error => { console.error(error); process.exit(1); });
child.on('exit', (code, signal) => process.exit(signal ? 128 + require('node:os').constants.signals[signal] : code));
`);
console.log(`Starts with: node ${args.join(' ')}`);
SH

FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533
WORKDIR /app
# HOST: many frameworks listen on 127.0.0.1 unless told otherwise, which nothing outside can reach.
ENV NODE_ENV=production HOST=0.0.0.0
COPY --from=build /app ./
COPY --from=build /start /start
USER 10001:10001
CMD ["/start/start.cjs"]
