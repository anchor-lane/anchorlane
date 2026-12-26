#!/usr/bin/env python3
"""Helm values for the root Application: generated values deep-merged with an optional file.

Usage: merge-values.py [--profile <profile.yaml>] <override.yaml or ""> key=value...
Keys may be dotted (install.anchorOrg=acme). Precedence, lowest first: key=value pairs, the
profile file (ADR 0021), the override file. Prints YAML.
Used by scripts/bootstrap.sh so ANCHOR_PLATFORM_VALUES may contain keys (install:, cloud:) that the
generated values also set, without producing a duplicate YAML key.
"""
import sys

import yaml


def merge(base, over):
    for k, v in over.items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            merge(base[k], v)
        else:
            base[k] = v
    return base


args = sys.argv[1:]
files = []
if args[0] == "--profile":
    files.append(args[1])
    args = args[2:]
override, pairs = args[0], args[1:]
if override:
    files.append(override)

values = {}
for pair in pairs:
    key, _, val = pair.partition("=")
    node = values
    *path, last = key.split(".")
    for p in path:
        node = node.setdefault(p, {})
    node[last] = val
for path in files:
    with open(path) as f:
        merge(values, yaml.safe_load(f) or {})
yaml.safe_dump(values, sys.stdout, default_flow_style=False, sort_keys=False)
