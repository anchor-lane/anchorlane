# 0030. Builds: no credentials in the build step, and the portal closes the loop

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

[ADR 0016](0016-in-cluster-builds-argo-workflows-buildkit.md) chose Argo Workflows and BuildKit for
building the teams' repositories. It left open how the steps share files and secrets, who watches the
repositories, and who writes the new version to Git.

A trial on the local cluster (kind on rootless Podman) gave these numbers for a small Express app:

| Step | Time | Memory at the peak |
|---|---|---|
| Build with rootless BuildKit | 37 to 45 s | about 400 MB |
| Scan with its own copy of the database | 59 s | 1.7 GB with file cache, 1.9 GB on disk |
| SBOM, push and signature | about 8 s | small |

## Decision

1. **One pod per build, one container per step, and secrets per container.** The container that runs
   the team's code (its Dockerfile and npm scripts) gets no credentials. The login for the source, the
   login for the registry and the signing key are each mounted only where they are used.
2. **Scan before push, on a copy.** The scan step copies the image to a volume that the build step does
   not mount, and scans the copy. Only that copy is pushed, and its digest is signed and deployed. The
   image must be for one platform: with several, a scanner looks at one and a node may run another.
3. **One scan server** in the namespace `anchor-builds` holds the vulnerability database. It needs a
   token. Its cache trusts the layer IDs that an image states about itself, so a prepared image could
   leave a false result for others. Each build therefore uses results of its own.
4. **The portal watches the repositories and writes the new version to Git.** This replaces the
   CronWorkflow in ADR 0016. The portal already reaches every Git host with limits and the right logins,
   among them the GitHub App, whose key must not enter a build.
5. **Signatures use Anchorlane's key and stay out of Sigstore's public log,** which would publish the
   names of private images. The key is copied into each build namespace, for the signing step only.
6. **The standard Dockerfiles use the lockfile's package manager and the app's own `start` script.**
   The final image has no package manager. The scan found a critical, fixable vulnerability in the npm
   of the official Node.js image on the first try.
7. **One build at a time by default.** The number is a platform setting.
8. **Workflows can only name our template** (`templateReferencing: Strict`).

## Alternatives considered

- **A plain Kubernetes Job** with the same containers. It worked in the trial and needs no controller.
  Argo Workflows adds the queue, the clean-up, and one object with the results and their history.
- **One pod per step.** Steps would then need a shared volume claim. In the cloud that ties them to one
  machine anyway, and each pod costs start time.
- **A pod that polls every app every five minutes.** Many short pods on a laptop, and the Git logins
  would have to be in the build namespace.
- **Signing in a separate namespace.** The team's registry login would have to go there. It protects the
  key against someone who can create pods in the build namespace, and only the portal can.
- **Layer cache in the registry.** Faster builds, but the build step would need the registry login.

## Consequences

- Every build starts without a cache.
- The steps of a build can see BuildKit, because rootless BuildKit cannot give them a process namespace
  of their own. It holds nothing secret.
- A build can use the internet but not reach into the cluster, except DNS, the scan server and the
  Kubernetes API, where it has no login.
- The build step and the steps after it share one pod. Someone who breaks out of BuildKit, but not out of
  the container, can make a later step start early. It then finds no scanned image and stops.
- The scan protects honest teams. Someone who hides a package from it on purpose gets past any scanner.
- Someone who breaks out of the container reaches the node, and with it the signing key. Separate build
  nodes would help; a laptop has one node.
- Base images come from public registries without a login, so their rate limits apply.
- Cloud mode has no builds yet: the signing key belongs in AWS KMS there.
