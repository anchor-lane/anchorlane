# 0031. Teams are set up in the portal and approved in Git

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

A team needs a file `teams/<team>.yaml` that says where its code, its settings and its images are kept
([ADR 0018](0018-team-tenancy-and-onboarding.md)). Until now the platform team wrote it by hand. The
people of a team were listed in `portal/catalog/org.yaml`, which is part of the portal image, so every
new team needed a new image.

## Decision

1. **Any signed-in user can ask for a team** with the form "Set up a team". It opens a pull request with
   the team file in the platform's repository. Nothing exists until the platform team merges it.
2. **Members and the platform team can ask for changes** with "Change a team". Only the given fields
   change.
3. **The members are in the team file.** The portal makes the group from it. A team can never have the
   name of a group of the platform.
4. **The team chooses the places.** Its settings can be in a repository on any Git host, and its images
   in one or more registries. If it has no repository, the portal creates one in Anchorlane's GitHub
   organization.
5. **The portal does not contact an address that nobody approved,** except on Git hosts that it is set up
   for (GitHub, GitLab and Bitbucket). Other addresses are checked by their form only.
6. **A team can move its settings** to another repository. The portal first checks that the folders of
   all apps are there, because Argo CD deletes apps whose folder is gone.

## Alternatives considered

- **Teams without approval.** Simpler for one person, but then every user could run code from anywhere in
  the cluster, and have the portal send logins to any address.
- **Teams in a database, managed in the portal.** Faster changes, but the cluster could no longer be
  rebuilt from Git, and nobody would see who changed what.
- **Groups from Keycloak.** A company with many people wants this later. It needs a synchronisation of
  users and groups, and the group would still not say where code may come from.

## Consequences

- The Anchorlane GitHub App needs write access to the repository with the team files.
- That repository shows who is in which team and where they keep their code. For a private list, set
  `install.anchorConfigRepo` to a private repository that Argo CD and the App can read.
- New people still need an account in Keycloak and an entry in `portal/catalog/org.yaml`.
- Someone who was added to a team may have to sign in again.
