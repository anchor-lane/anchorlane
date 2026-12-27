# Anchorlane's Dockerfile for a frontend without one of its own (ADR 0016, ADR 0030): run the "build"
# script, serve the result with nginx as UID 10001 on port 8080. It is built once per environment,
# because values such as VITE_API_URL end up in the bundle, where everyone can read them.
FROM docker.io/library/node:22.24.0-trixie-slim@sha256:8aab0e10f343ab58893adc2250a47ec2bd1d3bf0d255e2d971a3045abbaea4e1 AS build
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app
COPY . .
RUN --mount=type=secret,id=build-env,required=false --mount=type=secret,id=npmrc,target=/root/.npmrc,required=false <<'SH'
set -eu
if [ -s /run/secrets/build-env ]; then
  while IFS= read -r line; do [ -z "$line" ] || export "$line"; done < /run/secrets/build-env
fi
if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile && pnpm run build
elif [ -f yarn.lock ]; then
  if grep -q '^__metadata:' yarn.lock; then yarn install --immutable; else yarn install --frozen-lockfile; fi
  yarn run build
elif [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then npm ci --no-audit --no-fund && npm run build
else npm install --no-audit --no-fund && npm run build; fi
for dir in dist build out; do
  if [ -f "$dir/index.html" ]; then mv "$dir" /site; exit 0; fi
done
# A micro-frontend remote may have no page of its own.
for dir in dist build out; do
  if [ -n "$(find "$dir" -maxdepth 2 -name 'remoteEntry*.js' 2>/dev/null)" ]; then mv "$dir" /site; exit 0; fi
done
printf '\nAnchorlane cannot find the built site: no dist, build or out folder with an index.html.\nAdd a Dockerfile.\n\n' >&2
exit 1
SH

FROM docker.io/nginxinc/nginx-unprivileged:1.31.7-alpine-slim@sha256:a8cb0f33d51fa107c96fd2bd3a71aaf564ec131e9d2bdf8700944f0ed8b170d7
COPY --from=build /site /usr/share/nginx/html
USER 10001:10001
EXPOSE 8080
# The chart mounts the server configuration. The image's own entrypoint would rewrite it, and the file
# system is read-only.
ENTRYPOINT ["nginx", "-g", "daemon off;"]
