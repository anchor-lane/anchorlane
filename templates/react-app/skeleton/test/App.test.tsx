import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useAuth } from 'react-oidc-context';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

vi.mock('react-oidc-context', () => ({ useAuth: vi.fn() }));

const config = {
  oidc: { issuerUrl: 'https://keycloak.test/realms/anchor', clientId: 'web' },
  apiBaseUrl: 'https://orders-api.dev.test',
};

const signinRedirect = vi.fn().mockResolvedValue(undefined);
const signoutRedirect = vi.fn().mockResolvedValue(undefined);

function mockAuth(state: Record<string, unknown>) {
  vi.mocked(useAuth).mockReturnValue({
    isLoading: false,
    isAuthenticated: false,
    user: null,
    error: undefined,
    signinRedirect,
    signoutRedirect,
    ...state,
  } as unknown as ReturnType<typeof useAuth>);
}

const signedIn = {
  isAuthenticated: true,
  user: { access_token: 'token-123', profile: { sub: 'u1', preferred_username: 'alice' } },
};

describe('App', () => {
  beforeEach(() => {
    signinRedirect.mockClear();
    signoutRedirect.mockClear();
  });

  it('offers sign-in when signed out', async () => {
    mockAuth({});
    render(<App config={config} />);

    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signinRedirect).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /GET/ })).not.toBeInTheDocument();
  });

  it('shows a sign-in error', () => {
    mockAuth({ error: new Error('access_denied') });
    render(<App config={config} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Sign-in failed: access_denied');
  });

  it('calls the backend with the access token when signed in', async () => {
    mockAuth(signedIn);
    const fetchMock = vi.fn().mockResolvedValue(Response.json([{ id: 1, name: 'first' }]));
    vi.stubGlobal('fetch', fetchMock);
    render(<App config={config} />);

    expect(screen.getByText('alice')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'GET https://orders-api.dev.test/items' }),
    );

    expect(fetchMock).toHaveBeenCalledWith('https://orders-api.dev.test/items', {
      headers: { authorization: 'Bearer token-123', accept: 'application/json' },
    });
    expect(await screen.findByLabelText('response')).toHaveTextContent('HTTP 200');
    expect(screen.getByLabelText('response')).toHaveTextContent('"first"');
  });

  it('shows the status of a rejected call', async () => {
    mockAuth(signedIn);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ message: 'Forbidden' }, { status: 403 })));
    render(<App config={config} />);

    await userEvent.click(screen.getByRole('button', { name: /GET/ }));
    expect(await screen.findByLabelText('response')).toHaveTextContent('HTTP 403');
  });

  it('reports network and CORS failures', async () => {
    mockAuth(signedIn);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    render(<App config={config} />);

    await userEvent.click(screen.getByRole('button', { name: /GET/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Request failed: Failed to fetch');
  });

  it('explains how to configure a backend when there is none', () => {
    mockAuth(signedIn);
    render(<App config={{ ...config, apiBaseUrl: '' }} />);
    expect(screen.getByText(/No backend configured/)).toBeInTheDocument();
  });

  it('signs out', async () => {
    mockAuth(signedIn);
    render(<App config={config} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signoutRedirect).toHaveBeenCalledOnce();
  });
});
