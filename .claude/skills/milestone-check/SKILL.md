---
name: milestone-check
description: Check progress against the Anchorlane implementation roadmap. Use when the user asks "where are we", "is week N done", "what's next", or before declaring a milestone complete. Verifies each "done when" criterion in docs/roadmap.md against the repo and the live cluster.
---

# Milestone check

1. Read `docs/roadmap.md`; find the first milestone with unchecked items (or the one the
   user named).
2. For each unchecked criterion, gather evidence. Evidence means a command output or a file
   that exists and works, not that code was written:
   - Files: does the path exist and contain the real thing (not a placeholder README)?
   - Cluster: `kubectl --context kind-anchorlane get applications -n argocd`, pods, ingress, curl
     the URL.
   - Portal: sign-in works through Keycloak, catalog shows entities, template runs.
   - CI: `gh run list` on the generated repo.
3. Report a table: criterion | status (done / partial / not started / can't verify) | evidence.
4. Tick boxes in `docs/roadmap.md` only for criteria with evidence. Ask before ticking
   anything you couldn't verify.
5. Suggest the next 1-3 concrete tasks, the agent to hand each to, and anything blocking
   (missing CLI, missing GitHub App, port binding).
