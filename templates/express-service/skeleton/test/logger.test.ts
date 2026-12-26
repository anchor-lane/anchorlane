import { createServer } from 'node:http';
import { pinoHttp } from 'pino-http';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createLogger, httpLoggerOptions } from '../src/logger.js';

it('logs the path of a request without its query string or token', async () => {
  const lines: string[] = [];
  const logRequest = pinoHttp(
    httpLoggerOptions(createLogger('info', { write: (line) => void lines.push(line) })),
  );
  const server = createServer((req, res) => {
    logRequest(req, res);
    res.end('ok');
  });
  await request(server)
    .get('/docs/oauth2-redirect.html?state=s&code=one-time-code')
    .set('referer', 'https://svc.test/docs/?code=one-time-code')
    .set('authorization', 'Bearer a-token')
    .expect(200);

  expect(lines).toHaveLength(1);
  const { req } = JSON.parse(lines[0] ?? '') as {
    req: { url: string; method: string; headers: Record<string, string> };
  };
  expect(req).toMatchObject({ method: 'GET', url: '/docs/oauth2-redirect.html' });
  expect(req.headers.referer).toBe('https://svc.test/docs/');
  expect(lines[0]).not.toMatch(/one-time-code|a-token/);
});

it('logs a redirect without the query string or cookies it sends back', async () => {
  const lines: string[] = [];
  const logRequest = pinoHttp(
    httpLoggerOptions(createLogger('info', { write: (line) => void lines.push(line) })),
  );
  const server = createServer((req, res) => {
    logRequest(req, res);
    res.statusCode = 301;
    res.setHeader('location', '/docs/?code=one-time-code');
    res.setHeader('set-cookie', 'id=a-cookie');
    res.end();
  });
  await request(server).get('/docs?code=one-time-code').expect(301);

  expect(JSON.parse(lines[0] ?? '')).toMatchObject({
    res: { statusCode: 301, headers: { location: '/docs/' } },
  });
  expect(lines[0]).not.toMatch(/one-time-code|a-cookie/);
});
