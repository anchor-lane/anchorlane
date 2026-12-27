import { discoveryApiRef, fetchApiRef } from '@backstage/core-plugin-api';
import { TestApiProvider } from '@backstage/frontend-test-utils';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ComponentType, useState } from 'react';
import { EnvField } from './EnvField';
import { GitopsField } from './GitopsField';
import { ImageField } from './ImageField';
import { validateEnv } from './envState';
import { cleanSource, SourceField, sourceProblem } from './SourceField';

type Reply = { status?: number; body: unknown };

/** The secrets endpoint, with the calls made to it. */
function backend(replies: Record<string, () => Reply>) {
  const calls: { path: string; body?: any }[] = [];
  const fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = `${init?.method ?? 'GET'} ${url.replace(
      'http://portal/',
      '',
    )}`;
    calls.push({
      path,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    const { status = 200, body } = replies[path]?.() ?? {
      status: 404,
      body: { error: { message: `no reply for ${path}` } },
    };
    return { ok: status < 400, status, json: async () => body };
  });
  return { calls, fetch };
}

function show(
  Field: ComponentType<any>,
  api: ReturnType<typeof backend>,
  extra: object = {},
) {
  const seen: any[] = [];
  const Page = (props: { page: object }) => {
    const [formData, setFormData] = useState<any>();
    return (
      <Field
        {...extra}
        schema={{ title: 'Settings' }}
        idSchema={{ $id: 'field' }}
        formContext={{ formData: props.page }}
        formData={formData}
        onChange={(value: unknown) => {
          seen.push(value);
          setFormData(value);
        }}
      />
    );
  };
  const tree = (page: object) => (
    <TestApiProvider
      apis={[
        [discoveryApiRef, { getBaseUrl: async () => 'http://portal' }],
        [fetchApiRef, { fetch: api.fetch as any }],
      ]}
    >
      <Page page={page} />
    </TestApiProvider>
  );
  const page = { owner: 'group:default/acme', name: 'users' };
  const { rerender } = render(tree(page));
  return {
    seen,
    last: () => seen.at(-1),
    change: (over: object) => rerender(tree({ ...page, ...over })),
  };
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));

describe('EnvField', () => {
  const ENV =
    'LOG_LEVEL=info\nDB_PASSWORD=canary-1\nCACHE_KEY=canary-2\nPORT=80\nbad line canary-3\n';
  const options = { uiSchema: { 'ui:options': { env: 'dev' } } };

  it('sends secret values to the secrets endpoint only', async () => {
    const api = backend({
      'GET acme/users-env/status?env=dev': () => ({ body: { exists: false } }),
      'POST acme/users-env?env=dev': () => ({ body: {} }),
    });
    const field = show(EnvField, api, options);
    type('Contents of the .env file', ENV);
    expect(validateEnv(field.last())).toMatch('Read settings');
    press('Read settings');
    expect(screen.getByText(/Line 5 was left out/)).toBeInTheDocument();
    expect(screen.getByText(/Anchorlane sets it: PORT/)).toBeInTheDocument();
    expect(screen.getByLabelText('DB_PASSWORD is a secret')).toBeDisabled();
    expect(screen.getByLabelText('CACHE_KEY is a secret')).toBeEnabled();
    expect(document.body.textContent).not.toContain('canary');
    expect(validateEnv(field.last())).toMatch('Store the secret');

    press('Store 2 secrets');
    await screen.findByText('2 secrets stored for dev.');
    expect(api.calls.at(-1)?.body).toEqual({
      values: { DB_PASSWORD: 'canary-1', CACHE_KEY: 'canary-2' },
    });
    expect(field.last()).toEqual({
      plain: { LOG_LEVEL: 'info' },
      secretKeys: ['DB_PASSWORD', 'CACHE_KEY'],
      storedFor: 'acme/users/dev',
    });
    expect(validateEnv(field.last())).toBeUndefined();
    expect(JSON.stringify(field.seen)).not.toContain('canary');

    // Another name on the first page: the secrets belong to the old one.
    field.change({ name: 'other' });
    await waitFor(() => expect(field.last()).toBeUndefined());
  });

  it('asks before it replaces stored secrets', async () => {
    const api = backend({
      'GET acme/users-env/status?env=dev': () => ({ body: { exists: true } }),
      'POST acme/users-env?env=dev': () => ({ body: {} }),
    });
    const field = show(EnvField, api, options);
    type('Contents of the .env file', 'API_TOKEN=canary');
    press('Read settings');
    press('Store 1 secret');
    await screen.findByText(/already has stored secrets in dev/);
    expect(api.calls.map(c => c.path)).not.toContain(
      'POST acme/users-env?env=dev',
    );
    press('Replace all of them');
    await screen.findByText('1 secret stored for dev.');
    expect(field.last().storedFor).toBe('acme/users/dev');
  });
});

describe('EnvField in the update form', () => {
  it('adds to the stored secrets of the chosen app and environment', async () => {
    const api = backend({
      'POST acme/users-env?env=prod&mode=merge': () => ({ body: {} }),
    });
    const field = show(EnvField, api, {
      uiSchema: { 'ui:options': { update: true } },
    });
    const page = { owner: undefined, name: undefined };
    field.change({ ...page, app: 'component:acme/users', env: 'prod' });
    type('Settings to add or change, as in a .env file', 'API_TOKEN=canary');
    press('Read settings');
    press('Store 1 secret');
    await screen.findByText('1 secret stored for prod.');
    expect(api.calls).toHaveLength(1);
    expect(field.last().storedFor).toBe('acme/users/prod');
    // Another environment: these secrets are not there.
    field.change({ ...page, app: 'component:acme/users', env: 'dev' });
    await waitFor(() => expect(field.last()).toBeUndefined());
  });
});

const access = (over: object = {}) => ({
  gitops: {
    url: 'https://gitlab.com/acme/gitops',
    host: 'gitlab',
    access: 'missing',
  },
  registries: [{ registry: 'ghcr.io/acme', login: false }],
  ...over,
});

describe('GitopsField', () => {
  it('asks for a token, keeps it out of the form, and continues', async () => {
    let state = access();
    const api = backend({
      'GET acme/byo/access': () => ({ body: state }),
      'POST acme/byo/gitops-login': () => {
        state = access({ gitops: { ...state.gitops, access: 'token' } });
        return { body: { stored: true } };
      },
    });
    const field = show(GitopsField, api);
    await screen.findByText(/opens a merge request/);
    expect(field.last()).toBeUndefined();
    type('Username', 'bot');
    type('Token', 'canary');
    press('Save login');
    await screen.findByText('A token is stored.');
    expect(api.calls.find(c => c.body)?.body).toEqual({
      username: 'bot',
      token: 'canary',
    });
    await waitFor(() =>
      expect(field.last()).toBe('https://gitlab.com/acme/gitops'),
    );
    expect(JSON.stringify(field.seen)).not.toContain('canary');
  });

  it('does not ask for a username on Bitbucket', async () => {
    const gitops = { ...access().gitops, host: 'bitbucket' };
    const api = backend({
      'GET acme/byo/access': () => ({ body: access({ gitops }) }),
      'POST acme/byo/gitops-login': () => ({ body: { stored: true } }),
    });
    show(GitopsField, api);
    await screen.findByLabelText('Token');
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument();
    type('Token', 'canary');
    press('Save login');
    await waitFor(() =>
      expect(api.calls.find(c => c.body)?.body).toEqual({
        username: 'x-token-auth',
        token: 'canary',
      }),
    );
  });

  it('shows why the team cannot be used', async () => {
    const api = backend({
      'GET acme/byo/access': () => ({
        status: 404,
        body: { error: { message: 'Team acme is not set up' } },
      }),
    });
    show(GitopsField, api);
    expect(await screen.findByRole('alert')).toHaveTextContent('not set up');
  });
});

describe('ImageField', () => {
  it('accepts a fixed version from a registry of the team', async () => {
    const api = backend({ 'GET acme/byo/access': () => ({ body: access() }) });
    const field = show(ImageField, api);
    await screen.findByLabelText('Image');
    type('Image', 'users');
    type('Version', 'latest');
    expect(screen.getByText(/Use a fixed version/)).toBeInTheDocument();
    expect(field.last()).toBeUndefined();
    type('Version', '1.0.0');
    await waitFor(() =>
      expect(field.last()).toEqual({
        repository: 'ghcr.io/acme/users',
        tag: '1.0.0',
      }),
    );
    type('Image', 'Users:1');
    await waitFor(() => expect(field.last()).toBeUndefined());
  });

  it('needs a registry login for a private image', async () => {
    let state = access();
    const api = backend({
      'GET acme/byo/access': () => ({ body: state }),
      'POST acme/byo/registry-login': () => {
        state = access({
          registries: [{ registry: 'ghcr.io/acme', login: true }],
        });
        return { body: { stored: true } };
      },
    });
    const field = show(ImageField, api);
    await screen.findByLabelText('Image');
    type('Image', 'users');
    type('Version', '1.0.0');
    fireEvent.click(screen.getByLabelText('The image is private'));
    await waitFor(() => expect(field.last()).toBeUndefined());
    type('Username', 'bot');
    type('Token', 'canary');
    press('Save login');
    await waitFor(() =>
      expect(field.last()).toEqual({
        repository: 'ghcr.io/acme/users',
        tag: '1.0.0',
        registry: 'ghcr.io/acme',
      }),
    );
    expect(api.calls.find(c => c.body)?.body.registry).toBe('ghcr.io/acme');
    expect(JSON.stringify(field.seen)).not.toContain('canary');
  });
});

describe('SourceField', () => {
  it.each([
    [
      'https://ann@bitbucket.org/acme/users.git',
      'https://bitbucket.org/acme/users.git',
    ],
    ['https://ann:canary@git.test/a/b', 'https://git.test/a/b'],
    ['https://ann:can@ry@git.test/a/b', 'https://git.test/a/b'],
    [
      'git@gitlab.com:acme/sub/users.git',
      'https://gitlab.com/acme/sub/users.git',
    ],
    [
      'git@ssh.bitbucket.org:acme/users.git',
      'https://bitbucket.org/acme/users.git',
    ],
    [
      'ssh://git@git.test:7999/acme/users.git',
      'https://git.test/acme/users.git',
    ],
    [' https://github.com/acme/users ', 'https://github.com/acme/users'],
  ])('accepts %s', (pasted, link) => {
    expect(cleanSource(pasted)).toBe(link);
    expect(sourceProblem(link)).toBeUndefined();
  });

  it('never puts a pasted login into the form', () => {
    const field = show(SourceField, backend({}));
    type('Settings', 'https://ann:canary@git.test/a/b');
    expect(field.last()).toBe('https://git.test/a/b');
    expect(JSON.stringify(field.seen)).not.toContain('canary');
    type('Settings', '');
    expect(field.last()).toBeUndefined();
  });

  it('says what to enter', () => {
    for (const text of [
      'http://git.test/a/b',
      'my-blogs',
      'https://git.test',
    ]) {
      expect(sourceProblem(cleanSource(text))).toMatch('Enter the address');
    }
    expect(sourceProblem(undefined)).toBeUndefined();
  });
});
