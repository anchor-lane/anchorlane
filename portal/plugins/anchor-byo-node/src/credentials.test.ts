/** @jest-environment node */
import { ConfigReader } from '@backstage/config';
import { ScmIntegrations } from '@backstage/integration';
import { githubAppLogin } from './credentials';

describe('githubAppLogin', () => {
  const integrations = ScmIntegrations.fromConfig(new ConfigReader({}));
  const provider = {
    getCredentials: async () => ({ type: 'app' as const, token: 't' }),
  };
  const url = 'https://github.com/acme/gitops.git';

  it('uses the App only where it may push', async () => {
    const allowed = jest.fn(async () => undefined);
    expect(await githubAppLogin(url, integrations, provider, allowed)).toEqual({
      username: 'x-access-token',
      password: 't',
    });
    // Backstage gives another installation's token for a repository without the App.
    const refused = async () => {
      throw new Error('403');
    };
    expect(
      await githubAppLogin(url, integrations, provider, refused),
    ).toBeUndefined();
  });

  it('sends the App token to no other host', async () => {
    const canPush = jest.fn();
    expect(
      await githubAppLogin(
        'https://git.example.com/acme/gitops.git',
        integrations,
        provider,
        canPush,
      ),
    ).toBeUndefined();
    expect(canPush).not.toHaveBeenCalled();
  });
});
