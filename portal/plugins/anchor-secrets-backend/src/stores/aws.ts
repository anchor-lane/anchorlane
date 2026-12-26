import {
  CreateSecretCommand,
  DescribeSecretCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import { SecretStatus, SecretStore, SecretTarget } from '../types';

export interface AwsStoreOptions {
  region?: string;
  prefix: string;
  kmsKeyId?: string;
  client?: Pick<SecretsManagerClient, 'send'>;
}

/** Tag keys the IAM policy conditions on. */
export const MANAGED_BY_TAG = 'app.kubernetes.io/managed-by';
export const MANAGED_BY_VALUE = 'anchor-secrets';
export const TEAM_TAG = 'anchor.dev/team';

const errName = (e: unknown) => (e as { name?: string })?.name;

/**
 * Cloud mode: entry `<prefix>/byo-<team>-<env>/<name>` holding the values as one JSON object.
 * External Secrets syncs it into Secret `<name>` in that namespace (dataFrom.extract).
 */
export class AwsSecretsManagerStore implements SecretStore {
  private readonly client: Pick<SecretsManagerClient, 'send'>;
  constructor(private readonly opts: AwsStoreOptions) {
    this.client =
      opts.client ?? new SecretsManagerClient({ region: opts.region });
  }

  secretId(t: SecretTarget) {
    return `${this.opts.prefix}/${t.namespace}/${t.name}`;
  }

  /** Refuses (409) to touch an entry that Anchorlane did not create. */
  private async assertManaged(SecretId: string) {
    const d = await this.client.send(new DescribeSecretCommand({ SecretId }));
    const tag = d.Tags?.find(t => t.Key === MANAGED_BY_TAG);
    if (tag?.Value !== MANAGED_BY_VALUE) {
      throw Object.assign(
        new Error('Secret exists and is not managed by anchor-secrets'),
        { code: 409 },
      );
    }
  }

  async put(target: SecretTarget, values: Record<string, string>) {
    const SecretId = this.secretId(target);
    const SecretString = JSON.stringify(values);
    try {
      await this.assertManaged(SecretId);
      await this.client.send(
        new PutSecretValueCommand({ SecretId, SecretString }),
      );
      return;
    } catch (e) {
      if (errName(e) !== 'ResourceNotFoundException') throw e;
    }
    try {
      await this.client.send(
        new CreateSecretCommand({
          Name: SecretId,
          SecretString,
          KmsKeyId: this.opts.kmsKeyId,
          Tags: [
            { Key: MANAGED_BY_TAG, Value: MANAGED_BY_VALUE },
            { Key: TEAM_TAG, Value: target.team },
          ],
        }),
      );
    } catch (e) {
      if (errName(e) !== 'ResourceExistsException') throw e;
      // Lost a create race: write only if the winner is ours.
      await this.assertManaged(SecretId);
      await this.client.send(
        new PutSecretValueCommand({ SecretId, SecretString }),
      );
    }
  }

  async status(target: SecretTarget): Promise<SecretStatus> {
    try {
      const d = await this.client.send(
        new DescribeSecretCommand({ SecretId: this.secretId(target) }),
      );
      if (d.DeletedDate) return { exists: false };
      const when = d.LastChangedDate ?? d.CreatedDate;
      return { exists: true, updatedAt: when?.toISOString() };
    } catch (e) {
      if (errName(e) === 'ResourceNotFoundException') return { exists: false };
      throw e;
    }
  }
}
