import { createHash } from 'node:crypto';
import { JsonObject, JsonValue } from '@backstage/types';
// Copies of the canonical templates in observability/dashboards/, bundled so they ship inside the
// backend build. dashboardTemplate.test.ts fails when they drift apart.
import byoAppTemplate from '../../assets/byo-app.json';
import redServiceTemplate from '../../assets/red-service.json';

export interface DashboardValues {
  name: string;
  namespace: string;
  title: string;
}

function substitute(
  value: JsonValue,
  tokens: Record<string, string>,
): JsonValue {
  if (typeof value === 'string') {
    return Object.entries(tokens).reduce(
      (text, [token, replacement]) => text.split(token).join(replacement),
      value,
    );
  }
  if (Array.isArray(value)) return value.map(item => substitute(item, tokens));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        substitute(item!, tokens),
      ]),
    );
  }
  return value;
}

/**
 * Renders the RED dashboard for one service. Placeholders are replaced inside string values
 * of the parsed JSON (never in the raw text), so a title cannot break the JSON structure.
 */
export function renderRedDashboard(values: DashboardValues): JsonObject {
  const rendered = substitute(redServiceTemplate as JsonObject, {
    __ANCHOR_SERVICE__: values.name,
    __ANCHOR_NAMESPACE__: values.namespace,
    __ANCHOR_TITLE__: values.title,
  }) as JsonObject;
  return { ...rendered, id: null, uid: values.name };
}

/**
 * Dashboard uid of a Bring Your Own app. App names are only unique within a team, a uid is unique
 * in Grafana and has at most 40 characters, so the uid ends in a hash of both names.
 */
export function byoDashboardUid(team: string, name: string): string {
  const hash = createHash('sha256').update(`${team}/${name}`).digest('hex');
  return `byo-${name.slice(0, 25)}-${hash.slice(0, 10)}`;
}

/** Renders the dashboard of a Bring Your Own app; it switches between the dev and prod namespaces. */
export function renderByoDashboard(values: {
  name: string;
  team: string;
  title: string;
}): JsonObject {
  const uid = byoDashboardUid(values.team, values.name);
  const rendered = substitute(byoAppTemplate as JsonObject, {
    __ANCHOR_SERVICE__: values.name,
    __ANCHOR_TEAM__: values.team,
    __ANCHOR_TITLE__: values.title,
    __ANCHOR_UID__: uid,
  }) as JsonObject;
  return { ...rendered, id: null, uid };
}
