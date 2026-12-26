import { useState } from 'react';
import { useAuth } from 'react-oidc-context';
import { callApi, type ApiResult } from './api';
import type { AppConfig } from './config';

/** Example request: GET /items, the example resource of the Anchorlane service templates. */
const EXAMPLE_PATH = '/items';

export function App({ config }: { config: AppConfig }) {
  const auth = useAuth();

  if (auth.isLoading) {
    return <p className="status">Loading…</p>;
  }

  return (
    <>
      <header>
        <h1>${{ values.name }}</h1>
        {auth.isAuthenticated ? (
          <button type="button" onClick={() => void auth.signoutRedirect()}>
            Sign out
          </button>
        ) : (
          <button type="button" onClick={() => void auth.signinRedirect()}>
            Sign in
          </button>
        )}
      </header>
      <main>
        {auth.error && (
          <p role="alert" className="error">
            Sign-in failed: {auth.error.message}
          </p>
        )}
        {auth.isAuthenticated && auth.user ? (
          <>
            <p>
              Signed in as <strong>{auth.user.profile.preferred_username ?? auth.user.profile.sub}</strong>.
            </p>
            <ApiExample baseUrl={config.apiBaseUrl} accessToken={auth.user.access_token} />
          </>
        ) : (
          <p>Sign in with your Anchorlane account to call the backend.</p>
        )}
      </main>
    </>
  );
}

function ApiExample({ baseUrl, accessToken }: { baseUrl: string; accessToken: string }) {
  const [result, setResult] = useState<ApiResult>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  if (!baseUrl) {
    return (
      <p>
        No backend configured. Set <code>api.baseUrl</code> in the Helm values (GitOps repo) or{' '}
        <code>apiBaseUrl</code> in <code>public/config.json</code> for local development.
      </p>
    );
  }

  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setResult(await callApi(baseUrl, EXAMPLE_PATH, accessToken));
    } catch (e) {
      // fetch rejects on network and CORS errors.
      setResult(undefined);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2>Backend</h2>
      <button type="button" disabled={busy} onClick={() => void run()}>
        GET {baseUrl}
        {EXAMPLE_PATH}
      </button>
      {error && (
        <p role="alert" className="error">
          Request failed: {error}
        </p>
      )}
      {result && (
        <pre aria-label="response">
          HTTP {result.status}
          {'\n'}
          {JSON.stringify(result.body, null, 2)}
        </pre>
      )}
    </section>
  );
}
