import type { NextFunction, Request, Response } from 'express';
import { Counter, Histogram, Registry, collectDefaultMetrics } from '@prometheus-io/client';

/** RED metrics with the names and labels every Anchorlane service shares (service contract, "Metrics"). */
export const registry = new Registry();
collectDefaultMetrics({ register: registry });

const labelNames = ['method', 'route', 'status'] as const;

const requestsTotal = new Counter({
  name: 'http_requests_total',
  help: 'HTTP requests handled, by route template and status code.',
  labelNames,
  registers: [registry],
});

const requestDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds, by route template and status code.',
  labelNames,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

// NestJS answers unknown paths from its own catch-all route; count those like Express 404s.
const catchAllRoutes = new Set(['/{*splat}']);

/** The matched route template (`/items/:id`), never the raw path, to keep label cardinality low. */
function routeOf(req: Request): string {
  const route = req.route as { path?: unknown } | undefined;
  if (typeof route?.path !== 'string' || catchAllRoutes.has(route.path)) return 'unmatched';
  return `${req.baseUrl}${route.path}`;
}

export function httpMetrics(req: Request, res: Response, next: NextFunction): void {
  const stopTimer = requestDuration.startTimer();
  res.once('finish', () => {
    const labels = { method: req.method, route: routeOf(req), status: String(res.statusCode) };
    requestsTotal.inc(labels);
    stopTimer(labels);
  });
  next();
}
