export interface ApiResult {
  status: number;
  body: unknown;
}

/**
 * Calls an Anchorlane service with the user's access token. Services validate it against the
 * Keycloak realm (service contract, "Auth") and check their own client roles in it.
 */
export async function callApi(
  baseUrl: string,
  path: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResult> {
  const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: keep the text.
  }
  return { status: response.status, body };
}
