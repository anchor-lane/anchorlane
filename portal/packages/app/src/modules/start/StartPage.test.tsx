import {
  discoveryApiRef,
  fetchApiRef,
  identityApiRef,
} from '@backstage/core-plugin-api';
import { TestApiProvider } from '@backstage/frontend-test-utils';
import { catalogApiRef } from '@backstage/plugin-catalog-react';
import { scaffolderApiRef } from '@backstage/plugin-scaffolder-react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { StartPage } from './StartPage';
import { StartBanner } from './StartBanner';

const pullRequest = 'https://git.test/acme/gitops/pull/1';
const group = (name: string, from = 'anchor-byo:acme') => ({
  metadata: {
    name,
    annotations: { 'backstage.io/managed-by-location': from },
  },
  relations: [{ type: 'hasMember', targetRef: 'user:default/ann' }],
});
const task = (template: string, parameters: object) => ({
  id: 'task-1',
  status: 'completed',
  createdAt: '2026-01-01T00:00:00Z',
  spec: {
    templateInfo: { entityRef: `template:default/${template}` },
    parameters,
  },
});

function show(
  what: JSX.Element,
  o: {
    groups?: object[];
    apps?: object[];
    tasks?: object[];
    replies?: Record<string, object>;
    url?: string;
  } = {},
) {
  const fetch = jest.fn(async (url: string) => {
    const path = url.replace('http://portal/', '');
    const body = o.replies?.[path];
    return body
      ? { ok: true, status: 200, json: async () => body }
      : {
          ok: false,
          status: 403,
          json: async () => ({
            error: { message: 'You are not a member of team acme' },
          }),
        };
  });
  const apis = [
    [
      identityApiRef,
      {
        getBackstageIdentity: async () => ({
          userEntityRef: 'user:default/ann',
        }),
      },
    ],
    [
      catalogApiRef,
      {
        getEntities: async ({ filter }: any) => ({
          items: (filter.kind === 'group' ? o.groups : o.apps) ?? [],
        }),
      },
    ],
    [
      scaffolderApiRef,
      {
        listTasks: async () => ({ tasks: o.tasks ?? [] }),
        getTask: async () => ({ spec: { steps: [] } }),
        streamLogs: () => ({
          subscribe: (observer: any) => {
            observer.next({
              type: 'completion',
              createdAt: '2026-01-01T00:00:00Z',
              body: {
                message: 'done',
                output: {
                  links: [{ title: 'Pull request', url: pullRequest }],
                },
              },
            });
            return { unsubscribe: () => {} };
          },
        }),
      },
    ],
    [discoveryApiRef, { getBaseUrl: async () => 'http://portal' }],
    [fetchApiRef, { fetch }],
  ] as any;
  render(
    <TestApiProvider apis={apis}>
      <MemoryRouter initialEntries={[o.url ?? '/start']}>{what}</MemoryRouter>
    </TestApiProvider>,
  );
}
const target = (name: string | RegExp) =>
  screen.getByRole('button', { name }).getAttribute('href');
const access = { 'acme/byo/access': { gitops: {}, registries: [] } };
const app = (built: boolean) => ({
  metadata: {
    name: 'web',
    annotations: built ? { 'anchor.dev/build': 'true' } : {},
    links: [{ title: 'App (dev)', url: 'https://web.dev.acme.test' }],
  },
});

describe('Start here', () => {
  it('sends someone without a team to the form for one', async () => {
    show(<StartPage />, { groups: [group('platform', 'file:org.yaml')] });
    await screen.findByText('Get a team');
    expect(target('Set up a team')).toBe('/create/templates/default/byo-team');
    expect(screen.queryByText('Use my code')).not.toBeInTheDocument();
  });

  it('offers the ways to add an app, with the team filled in', async () => {
    show(<StartPage />, { groups: [group('acme')], replies: access });
    await screen.findByText('Use my code');
    const url = new URL(target('Use my code')!, 'http://x');
    expect(url.pathname).toBe('/create/templates/default/byo-build-app');
    expect(JSON.parse(url.searchParams.get('formData')!)).toEqual({
      owner: 'group:default/acme',
    });
    expect(screen.queryByText('templates')).not.toBeInTheDocument();
  });

  it('asks a new member to reload', async () => {
    show(<StartPage />, { groups: [group('acme')] });
    await screen.findByText('Reload');
    expect(screen.queryByText('Use my code')).not.toBeInTheDocument();
  });

  it('links to the pull request that waits', async () => {
    show(<StartPage />, {
      groups: [group('acme')],
      replies: access,
      tasks: [
        task('byo-build-app', { name: 'web', owner: 'group:default/acme' }),
      ],
    });
    await screen.findByText('Open the pull request');
    expect(target(/^Open the pull request/)).toBe(pullRequest);
  });

  it('ends at the running app', async () => {
    const o = {
      groups: [group('acme')],
      apps: [app(true)],
      replies: {
        ...access,
        'acme/web': { builds: [{ status: 'succeeded', deploy: 'committed' }] },
        'acme/web/deployment': { state: 'live' },
      },
    };
    show(<StartPage />, o);
    await screen.findByText('Open web');
    expect(target(/^Open web/)).toBe('https://web.dev.acme.test');
    expect(screen.getByText('Add another app')).toHaveAttribute(
      'href',
      '/start?team=acme&new=1',
    );
  });

  it('tells the next step on the home page', async () => {
    show(<StartBanner />);
    expect(await screen.findByText('Start here')).toBeInTheDocument();
    expect(target('Start here')).toBe('/start');
  });
});
