import { describe, expect, it, vi } from 'vitest';
import { loadConfig, parseConfig } from '../src/config';

const valid = {
  oidc: { issuerUrl: 'https://keycloak.test/realms/anchor/', clientId: 'web' },
  apiBaseUrl: 'https://orders-api.dev.test/',
};

describe('parseConfig', () => {
  it('accepts a valid config and trims trailing slashes', () => {
    expect(parseConfig(valid)).toEqual({
      oidc: { issuerUrl: 'https://keycloak.test/realms/anchor', clientId: 'web' },
      apiBaseUrl: 'https://orders-api.dev.test',
    });
  });

  it('allows an empty or missing apiBaseUrl', () => {
    expect(parseConfig({ ...valid, apiBaseUrl: '' }).apiBaseUrl).toBe('');
    expect(parseConfig({ oidc: valid.oidc }).apiBaseUrl).toBe('');
  });

  it.each([
    ['no oidc', { apiBaseUrl: '' }, /oidc must be an object/],
    ['empty clientId', { oidc: { ...valid.oidc, clientId: '' } }, /oidc.clientId/],
    ['a non-URL issuer', { oidc: { ...valid.oidc, issuerUrl: 'keycloak' } }, /oidc.issuerUrl must be a URL/],
    ['a plain-http issuer', { oidc: { ...valid.oidc, issuerUrl: 'http://kc.test/realms/anchor' } }, /https/],
    ['a plain-http API', { ...valid, apiBaseUrl: 'http://api.test' }, /apiBaseUrl must use https/],
  ])('rejects %s', (_, value, message) => {
    expect(() => parseConfig(value)).toThrow(message);
  });
});

describe('loadConfig', () => {
  it('fetches /config.json without caching', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(valid));
    await expect(loadConfig(fetchMock)).resolves.toMatchObject({ oidc: { clientId: 'web' } });
    expect(fetchMock).toHaveBeenCalledWith('/config.json', { cache: 'no-store' });
  });

  it('reports an HTTP error', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('nope', { status: 404 }));
    await expect(loadConfig(fetchMock)).rejects.toThrow('GET /config.json failed with HTTP 404');
  });

  it('reports an invalid file', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ oidc: {} }));
    await expect(loadConfig(fetchMock)).rejects.toThrow('Invalid /config.json: oidc.clientId');
  });
});
