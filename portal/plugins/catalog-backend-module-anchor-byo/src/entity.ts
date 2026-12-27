import {
  ANNOTATION_LOCATION,
  ANNOTATION_ORIGIN_LOCATION,
  DEFAULT_NAMESPACE,
  Entity,
} from '@backstage/catalog-model';
import { APP_NAME_PATTERN } from '@internal/plugin-anchor-byo-common';
import { ByoTeam } from '@internal/plugin-anchor-byo-node';
import YAML from 'yaml';

export const TEAM_ANNOTATION = 'anchor.dev/byo-team';
/** Set when Anchorlane builds the app: its page then shows the builds. */
export const BUILD_ANNOTATION = 'anchor.dev/build';

/** Location type of the entries that come from the provider. */
const LOCATION = 'anchor-byo';

const TYPE = /^[a-z][a-z0-9-]{0,40}$/;
const TAG = /^[a-z0-9:+#]+(-[a-z0-9:+#]+)*$/;
const REF = /^[A-Za-z0-9]([A-Za-z0-9:/_.-]{0,120}[A-Za-z0-9])?$/;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim()
    ? value.trim().slice(0, max)
    : undefined;
const matching = (value: unknown, pattern: RegExp, fallback: string) =>
  typeof value === 'string' && pattern.test(value) ? value : fallback;

function readLinks(value: unknown) {
  return (Array.isArray(value) ? value : [])
    .map(record)
    .filter(l => typeof l.url === 'string' && /^https?:\/\/\S+$/i.test(l.url))
    .slice(0, 10)
    .map(l => ({ url: l.url as string, title: text(l.title, 80) }));
}

/**
 * The catalog entry of a team's app, from the catalog-info.yaml in its folder. Only the fields that
 * describe the app are taken from the file. The owner, the name and the annotations come from the
 * platform, so that an entry cannot claim another team's app, or point the portal at other
 * addresses. Each team has its own namespace, so two teams may use the same name.
 *
 * Throws an error that says what to change in the file.
 */
export function readAppEntity(options: {
  team: string;
  /** Folder name in the GitOps repository. */
  app: string;
  content: string;
  /** Anchorlane builds the app: the folder has a build.yaml. */
  built?: boolean;
}): Entity {
  const { team, app, content, built } = options;
  if (!APP_NAME_PATTERN.test(app))
    throw new Error('the folder name is invalid');
  let file: Record<string, unknown>;
  try {
    // No aliases: a few of them can fill the memory.
    // No check for equal keys either: it takes seconds for a file of many keys.
    file = record(YAML.parse(content, { maxAliasCount: 0, uniqueKeys: false }));
  } catch {
    throw new Error('it is not one valid YAML document');
  }
  if (file.kind !== 'Component') throw new Error('the kind must be Component');
  const metadata = record(file.metadata);
  const spec = record(file.spec);
  if (metadata.name !== app) throw new Error(`metadata.name must be ${app}`);
  if (
    ![team, `group:${team}`, `group:default/${team}`].includes(
      String(spec.owner),
    )
  ) {
    throw new Error(`spec.owner must be ${team}`);
  }
  const location = `${LOCATION}:${team}/${app}`;
  const system = matching(spec.system, REF, '');
  return {
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'Component',
    metadata: {
      namespace: team,
      name: app,
      title: text(metadata.title, 80),
      description: text(metadata.description, 500),
      tags: [
        ...new Set(
          (Array.isArray(metadata.tags) ? metadata.tags : []).filter(
            (t): t is string =>
              typeof t === 'string' && t.length <= 63 && TAG.test(t),
          ),
        ),
      ].slice(0, 20),
      links: readLinks(metadata.links),
      annotations: {
        [ANNOTATION_LOCATION]: location,
        [ANNOTATION_ORIGIN_LOCATION]: location,
        [TEAM_ANNOTATION]: team,
        ...(built && { [BUILD_ANNOTATION]: 'true' }),
        'backstage.io/kubernetes-label-selector': `app.kubernetes.io/name=${app},anchor.dev/team=${team}`,
        'argocd/app-name': `${team}--${app}-dev`,
        'grafana/dashboard-selector': `tags @> '${app}' && tags @> '${team}'`,
      },
    },
    spec: {
      type: matching(spec.type, TYPE, 'service'),
      lifecycle: matching(spec.lifecycle, TYPE, 'experimental'),
      owner: `group:default/${team}`,
      ...(system && {
        // A bare name would be looked up in the team's own namespace.
        system: system.includes('/') ? system : `default/${system}`,
      }),
    },
  };
}

/** True for an entry of this team that the provider made. */
export const isTeamEntry = (entity: Entity, team: string) =>
  entity.metadata.namespace === team &&
  !!entity.metadata.annotations?.[ANNOTATION_ORIGIN_LOCATION]?.startsWith(
    `${LOCATION}:${team}/`,
  );

/** The group of a team, from its file teams/<team>.yaml. */
export function teamGroup(team: ByoTeam): Entity {
  const location = `${LOCATION}:${team.name}`;
  return {
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'Group',
    metadata: {
      namespace: DEFAULT_NAMESPACE,
      name: team.name,
      description: team.description,
      annotations: {
        [ANNOTATION_LOCATION]: location,
        [ANNOTATION_ORIGIN_LOCATION]: location,
      },
    },
    spec: {
      type: 'team',
      children: [],
      members: (team.members ?? []).map(name => `user:default/${name}`),
    },
  };
}
