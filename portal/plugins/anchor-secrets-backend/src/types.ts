export type Env = 'dev' | 'prod';

export interface SecretTarget {
  team: string;
  name: string;
  env: Env;
  /** `<team>-<env>` */
  namespace: string;
}

export interface SecretStatus {
  exists: boolean;
  updatedAt?: string;
}

/** Storage backend. Values go in, only key-free metadata comes out. */
export interface SecretStore {
  /** Create or replace the whole secret. Idempotent. */
  put(target: SecretTarget, values: Record<string, string>): Promise<void>;
  /** Adds or changes some values and keeps the others. Missing where values cannot be read back. */
  merge?(target: SecretTarget, values: Record<string, string>): Promise<void>;
  status(target: SecretTarget): Promise<SecretStatus>;
}
