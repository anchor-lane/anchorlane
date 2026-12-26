import { JsonObject, JsonValue } from '@backstage/types';
import YAML from 'yaml';

export interface GitopsEntry {
  name: string;
  team: string;
  env: string;
  /** Owner (org) and repo of the service repository. */
  owner: string;
  repo: string;
  repoHost: string;
  chartPath: string;
  domain: string;
  issuerUrl: string;
  /** Overrides merged over the service-contract defaults. */
  values?: JsonObject;
  /** image.tag already on the PR branch (CI may have bumped it); kept unless values set one. */
  currentImageTag?: string;
}

const isObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Recursive merge of plain objects; arrays and scalars from `override` replace `base`. */
export function deepMerge(base: JsonObject, override: JsonObject): JsonObject {
  const result: JsonObject = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const current = result[key];
    result[key] =
      isObject(current) && isObject(value) ? deepMerge(current, value) : value;
  }
  return result;
}

/** Helm values: the service contract defaults, then the caller's overrides. */
export function buildValues(entry: GitopsEntry): JsonObject {
  const defaults: JsonObject = {
    image: {
      repository: `ghcr.io/${entry.owner.toLowerCase()}/${entry.name}`,
      tag: 'pending',
    },
    ingress: { host: `${entry.name}.${entry.env}.${entry.domain}` },
    oidc: { issuerUrl: entry.issuerUrl, audience: entry.name },
    database: { enabled: true },
  };
  const merged = deepMerge(defaults, entry.values ?? {});
  const overrideImage = entry.values?.image;
  const tagOverridden =
    isObject(overrideImage) && overrideImage.tag !== undefined;
  if (entry.currentImageTag && !tagOverridden && isObject(merged.image)) {
    merged.image = { ...merged.image, tag: entry.currentImageTag };
  }
  return merged;
}

export function renderConfigYaml(entry: GitopsEntry): string {
  const header = [
    '# Read by the "services" ApplicationSet in the platform (ADR 0007): this folder becomes the',
    `# Argo CD Application ${entry.name}-${entry.env} in namespace ${entry.team}-${entry.env}.`,
    '# Written by anchor:gitops:add-app.',
  ].join('\n');
  const body = YAML.stringify({
    name: entry.name,
    team: entry.team,
    repoURL: `https://${entry.repoHost}/${entry.owner}/${entry.repo}.git`,
    chartPath: entry.chartPath,
    targetRevision: 'main',
  });
  return `${header}\n${body}`;
}

export function renderValuesYaml(entry: GitopsEntry): string {
  const header = [
    `# Helm values for ${entry.name} in ${entry.env} (service contract, "Helm chart values").`,
    '# CI replaces image.tag with the git SHA of each build on main.',
  ].join('\n');
  return `${header}\n${YAML.stringify(buildValues(entry))}`;
}

/** image.tag from an existing values.yaml, if it parses and has one. */
export function readImageTag(
  valuesYaml: string | undefined,
): string | undefined {
  if (!valuesYaml) return undefined;
  try {
    const parsed = YAML.parse(valuesYaml) as JsonValue;
    if (isObject(parsed) && isObject(parsed.image)) {
      const tag = parsed.image.tag;
      return typeof tag === 'string' || typeof tag === 'number'
        ? String(tag)
        : undefined;
    }
  } catch {
    // An unparsable file is rewritten from the defaults.
  }
  return undefined;
}
