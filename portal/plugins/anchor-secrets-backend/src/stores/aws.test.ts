import { AwsSecretsManagerStore } from './aws';

const target = {
  team: 'acme',
  name: 'db',
  env: 'prod' as const,
  namespace: 'byo-acme-prod',
};
const named = (name: string) => Object.assign(new Error(name), { name });

function fake(script: (cmd: any) => unknown) {
  const sent: any[] = [];
  return {
    sent,
    client: {
      send: async (cmd: any) => {
        sent.push(cmd);
        return script(cmd);
      },
    } as never,
  };
}

describe('AwsSecretsManagerStore', () => {
  const managed = {
    Tags: [{ Key: 'app.kubernetes.io/managed-by', Value: 'anchor-secrets' }],
  };

  it('describes, then puts, when the entry is ours', async () => {
    const f = fake(() => managed);
    await new AwsSecretsManagerStore({
      prefix: 'anchor',
      client: f.client,
    }).put(target, { K: 'v' });
    expect(f.sent).toHaveLength(2);
    expect(f.sent[0].constructor.name).toBe('DescribeSecretCommand');
    expect(f.sent[1].input).toEqual({
      SecretId: 'anchor/byo-acme-prod/db',
      SecretString: '{"K":"v"}',
    });
  });

  it('refuses with 409, and does not write, when the entry is untagged', async () => {
    const f = fake(() => ({ Tags: [{ Key: 'other', Value: 'x' }] }));
    await expect(
      new AwsSecretsManagerStore({ prefix: 'anchor', client: f.client }).put(
        target,
        { K: 'v' },
      ),
    ).rejects.toMatchObject({ code: 409 });
    expect(f.sent.map(c => c.constructor.name)).toEqual([
      'DescribeSecretCommand',
    ]);
  });

  it('creates the entry, with tags, when missing', async () => {
    const f = fake(cmd => {
      if (cmd.constructor.name === 'DescribeSecretCommand')
        throw named('ResourceNotFoundException');
      return {};
    });
    await new AwsSecretsManagerStore({
      prefix: 'p',
      kmsKeyId: 'k',
      client: f.client,
    }).put(target, { K: 'v' });
    const create = f.sent[1].input;
    expect(create.Name).toBe('p/byo-acme-prod/db');
    expect(create.KmsKeyId).toBe('k');
    expect(create.Tags).toContainEqual({
      Key: 'anchor.dev/team',
      Value: 'acme',
    });
    expect(create.Tags).toContainEqual({
      Key: 'app.kubernetes.io/managed-by',
      Value: 'anchor-secrets',
    });
  });

  const race = (tags: object) => {
    let describes = 0;
    return fake(cmd => {
      const n = cmd.constructor.name;
      if (n === 'DescribeSecretCommand' && describes++ === 0)
        throw named('ResourceNotFoundException');
      if (n === 'CreateSecretCommand') throw named('ResourceExistsException');
      return tags;
    });
  };

  it('on a create race writes when the winner is ours', async () => {
    const f = race(managed);
    await new AwsSecretsManagerStore({
      prefix: 'anchor',
      client: f.client,
    }).put(target, { K: 'v' });
    expect(f.sent).toHaveLength(4);
  });

  it('on a create race refuses when the winner is not ours', async () => {
    const f = race({ Tags: [] });
    await expect(
      new AwsSecretsManagerStore({ prefix: 'anchor', client: f.client }).put(
        target,
        { K: 'v' },
      ),
    ).rejects.toMatchObject({ code: 409 });
    expect(f.sent).toHaveLength(3);
  });

  it('propagates other errors', async () => {
    const f = fake(() => {
      throw named('AccessDeniedException');
    });
    await expect(
      new AwsSecretsManagerStore({ prefix: 'anchor', client: f.client }).put(
        target,
        { K: 'v' },
      ),
    ).rejects.toThrow();
  });

  it('reports status', async () => {
    const when = new Date('2026-12-22T02:00:00Z');
    const ok = fake(() => ({ LastChangedDate: when }));
    expect(
      await new AwsSecretsManagerStore({
        prefix: 'anchor',
        client: ok.client,
      }).status(target),
    ).toEqual({
      exists: true,
      updatedAt: when.toISOString(),
    });
    const missing = fake(() => {
      throw named('ResourceNotFoundException');
    });
    expect(
      await new AwsSecretsManagerStore({
        prefix: 'anchor',
        client: missing.client,
      }).status(target),
    ).toEqual({ exists: false });
  });
});
