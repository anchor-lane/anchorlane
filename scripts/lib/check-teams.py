#!/usr/bin/env python3
"""Checks on the team files in a directory (default teams/), run by scripts/lint-platform.sh.

  - the file name equals the team name: <name>.yaml (or <name>.example.yaml for examples)
  - gitopsRepoURL is unique across the real (non-example) team files
  - writes <out>/<file>.values.yaml (the byo-team chart values) so the caller can render each
    file against the chart schema
Usage: check-teams.py <teams-dir> <out-dir>
"""
import os
import sys

import yaml

teams_dir, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
errors, seen = [], {}
# Groups of the platform itself (portal/catalog/org.yaml): a team with such a name would get their rights.
RESERVED = {"platform", "team-orders"}
for fn in sorted(os.listdir(teams_dir)):
    if not fn.endswith(".yaml"):
        continue
    team = yaml.safe_load(open(os.path.join(teams_dir, fn))) or {}
    example = fn.endswith(".example.yaml")
    name = team.get("name")
    want = f"{name}.example.yaml" if example else f"{name}.yaml"
    if fn != want:
        errors.append(f"{fn}: file name must be {want} (name: {name!r})")
    if name in RESERVED:
        errors.append(f"{fn}: the name {name} belongs to the platform")
    url = team.get("gitopsRepoURL")
    if not example:
        if url in seen:
            errors.append(f"{fn}: gitopsRepoURL {url} is already used by {seen[url]}")
        seen.setdefault(url, fn)
    values = {k: v for k, v in team.items() if k != "name"}
    values["team"] = name
    with open(os.path.join(out, fn + ".values.yaml"), "w") as f:
        yaml.safe_dump(values, f)
if errors:
    print("\n".join(errors), file=sys.stderr)
    sys.exit(1)
