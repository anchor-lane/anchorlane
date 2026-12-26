import { mockServices } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { createMockActionContext } from '@backstage/plugin-scaffolder-node-test-utils';
import { JsonObject } from '@backstage/types';
import { ActionContext } from '@backstage/plugin-scaffolder-node';
import { SetupServer } from 'msw/node';

export interface RecordedRequest {
  method: string;
  path: string;
  search: string;
  headers: Headers;
  body: string;
}

/** Records every request the msw server sees (handled or not). */
export function recordRequests(server: SetupServer): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    const entry: RecordedRequest = {
      method: request.method,
      path: url.pathname,
      search: url.search,
      headers: request.headers,
      body: '',
    };
    requests.push(entry);
    request
      .clone()
      .text()
      .then((text: string) => {
        entry.body = text;
      })
      .catch(() => undefined);
  });
  return requests;
}

export const writes = (requests: RecordedRequest[]) =>
  requests.filter(r => r.method !== 'GET');

export function mockContext(
  input: JsonObject,
  options: { isDryRun?: boolean; templateEntityRef?: string } = {},
) {
  const logger = mockServices.logger.mock();
  const ctx = createMockActionContext({
    input,
    logger,
    templateInfo: options.templateEntityRef
      ? { entityRef: options.templateEntityRef, baseUrl: 'file:///templates/x' }
      : undefined,
  });
  // Typed loosely on purpose: tests also feed invalid input to check the handler's validation.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const context: ActionContext<any, any> = {
    ...ctx,
    isDryRun: options.isDryRun ?? false,
  };
  return {
    ctx: context,
    logger,
    /** Every string passed to the logger, for "never logs secrets" checks. */
    logged: () =>
      [logger.info, logger.warn, logger.error, logger.debug]
        .flatMap(fn => (fn as jest.Mock).mock.calls)
        .map(args => JSON.stringify(args))
        .join('\n'),
    outputs: () =>
      Object.fromEntries((ctx.output as jest.Mock).mock.calls) as Record<
        string,
        unknown
      >,
  };
}

export const config = (data: JsonObject) => new ConfigReader(data);
