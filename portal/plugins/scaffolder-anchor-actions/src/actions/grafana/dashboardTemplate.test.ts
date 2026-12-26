import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  byoDashboardUid,
  renderByoDashboard,
  renderRedDashboard,
} from './dashboardTemplate';

const canonical = resolve(
  __dirname,
  '../../../../../../observability/dashboards/red-service.json',
);
const bundled = resolve(__dirname, '../../assets/red-service.json');

type Panel = {
  type: string;
  datasource?: { uid: string };
  targets?: { expr: string; datasource: { uid: string } }[];
};

describe('RED dashboard template', () => {
  it('bundled copy matches observability/dashboards/red-service.json', () => {
    expect(readFileSync(bundled, 'utf8')).toBe(readFileSync(canonical, 'utf8'));
  });

  const dashboard = renderRedDashboard({
    name: 'orders-api',
    namespace: 'team-orders-dev',
    title: 'orders-api "RED" {{ not a template }}',
  });

  it('fills uid, title, tags and variables and leaves no placeholder', () => {
    expect(JSON.stringify(dashboard)).not.toContain('__ANCHOR_');
    expect(dashboard.uid).toBe('orders-api');
    expect(dashboard.id).toBeNull();
    expect(dashboard.title).toBe('orders-api "RED" {{ not a template }}');
    expect(dashboard.tags).toEqual(
      expect.arrayContaining(['anchor', 'orders-api']),
    );
    const vars = (
      dashboard.templating as { list: { name: string; query: string }[] }
    ).list;
    expect(Object.fromEntries(vars.map(v => [v.name, v.query]))).toEqual({
      namespace: 'team-orders-dev',
      service: 'orders-api',
    });
  });

  it('queries the contract metrics for this namespace and service on datasource prometheus', () => {
    const panels = (dashboard.panels as Panel[]).filter(p => p.type !== 'row');
    expect(panels.length).toBeGreaterThanOrEqual(8);
    const exprs = panels.flatMap(p => p.targets ?? []).map(t => t.expr);
    for (const expr of exprs) {
      expect(expr).toMatch(/http_request(s_total|_duration_seconds_bucket)\{/);
      expect(expr).toContain('namespace="$namespace", service="$service"');
    }
    expect(exprs.some(e => e.includes('status=~"5.."'))).toBe(true);
    expect(
      exprs.some(e => e.includes('by (route)') || e.includes('le, route')),
    ).toBe(true);
    for (const q of ['0.5', '0.95', '0.99']) {
      expect(exprs.some(e => e.startsWith(`histogram_quantile(${q},`))).toBe(
        true,
      );
    }
    for (const panel of panels) {
      expect(panel.datasource?.uid).toBe('prometheus');
    }
  });
});

describe('Bring Your Own dashboard template', () => {
  it('bundled copy matches observability/dashboards/byo-app.json', () => {
    const copy = (path: string) =>
      readFileSync(resolve(__dirname, path), 'utf8');
    expect(copy('../../assets/byo-app.json')).toBe(
      copy('../../../../../../observability/dashboards/byo-app.json'),
    );
  });

  it('fills every placeholder and offers the dev and prod namespaces', () => {
    const dashboard = renderByoDashboard({
      name: 'users',
      team: 'acme',
      title: 'users (acme)',
    });
    expect(JSON.stringify(dashboard)).not.toContain('__ANCHOR_');
    const vars = (
      dashboard.templating as { list: { name: string; query: string }[] }
    ).list;
    expect(Object.fromEntries(vars.map(v => [v.name, v.query]))).toEqual({
      namespace: 'byo-acme-dev,byo-acme-prod',
      app: 'users',
    });
  });

  it('needs no metric from the app itself', () => {
    const panels = renderByoDashboard({ name: 'a', team: 'b', title: 'c' })
      .panels as Panel[];
    const exprs = panels.flatMap(p => p.targets ?? []).map(t => t.expr);
    expect(exprs.length).toBeGreaterThan(15);
    for (const expr of exprs) {
      expect(expr).toContain('$namespace');
      expect(expr).toContain('$app');
      expect(expr).not.toMatch(/\bhttp_request/);
    }
  });

  it('gives every team and app its own uid of at most 40 characters', () => {
    expect(byoDashboardUid('acme', 'b-c')).not.toBe(
      byoDashboardUid('acme-b', 'c'),
    );
    expect(
      byoDashboardUid('t'.repeat(30), 'n'.repeat(40)).length,
    ).toBeLessThanOrEqual(40);
  });
});
