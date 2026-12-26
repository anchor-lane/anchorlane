# 0028. Require permission before anyone uses Anchorlane

- Status: Accepted
- Date: 2026-12-26

## Context

The repository is public as a portfolio project, but it had no license. Without one, nobody has the
right to use the code, yet nothing said so, and the demo script called the project open source. The
owner wants people to ask before they run it on their own systems.

## Decision

`LICENSE` lets everyone read the code and requires written permission to run, copy, change or
distribute it. People ask through the issue template `permission-request.md`. The README, the docs
home page and the website say so next to the install commands. Third-party files keep their licenses.

## Alternatives considered

- **MIT or Apache 2.0.** Rejected: anyone could use it without asking.
- **PolyForm Noncommercial or Business Source License.** Rejected: both allow some use without asking.
- **A private repository.** Rejected: the code is there to be read.

## Consequences

- Anchorlane is not open source and must not be described that way.
- The license is a legal rule, not a technical lock: a public repository can still be cloned.
- GitHub's terms let its users view and fork public repositories on GitHub.
- The license is custom text that no lawyer has reviewed. Get it reviewed before relying on it in a dispute.
- Permission is recorded as the owner's written answer, normally on the issue.
