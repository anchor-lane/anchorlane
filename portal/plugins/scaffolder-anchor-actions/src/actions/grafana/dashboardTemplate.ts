import { JsonObject, JsonValue } from '@backstage/types';
// A copy of observability/dashboards/red-service.json (the canonical template), bundled so it
// ships inside the backend build. dashboardTemplate.test.ts fails when the two drift apart.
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
