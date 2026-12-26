#!/usr/bin/env python3
"""Helm values for the root Application: generated values deep-merged with an optional file.

Usage: merge-values.py <override.yaml or ""> key=value...
Keys may be dotted (install.anchorOrg=acme). Values in the override file win. Prints YAML.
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


values = {}
for pair in sys.argv[2:]:
    key, _, val = pair.partition("=")
    node = values
    *path, last = key.split(".")
    for p in path:
        node = node.setdefault(p, {})
    node[last] = val
if sys.argv[1]:
    with open(sys.argv[1]) as f:
        merge(values, yaml.safe_load(f) or {})
yaml.safe_dump(values, sys.stdout, default_flow_style=False, sort_keys=False)
