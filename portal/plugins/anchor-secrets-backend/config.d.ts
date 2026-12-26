export interface Config {
  /** Settings for the Anchorlane secrets intake (plugin anchor-secrets, ADR 0017). */
  anchor?: {
    secrets?: {
      /**
       * Where values are written. `kubernetes`: a Secret in <team>-<env> (local kind).
       * `aws`: AWS Secrets Manager entry <prefix>/<team>-<env>/<name> (cloud, synced by
       * External Secrets). Default: kubernetes.
       */
      store?: 'kubernetes' | 'aws';
      /** Keycloak/catalog group whose members may write secrets for any team. Default: platform */
      platformGroup?: string;
      /**
       * Regular expression a team name must match, on top of DNS-1123.
       * Default: ^[a-z][a-z0-9-]{1,40}$
       */
      teamPattern?: string;
      /**
       * Namespace of the portal, where the per-team ConfigMaps anchor-repo-credentials-<team>
       * (index of Argo CD repository credentials, no values) live. Default: the pod's
       * namespace, else `portal`.
       */
      portalNamespace?: string;
      repoCredentials?: {
        /** Most Argo CD repository credentials per team. Default: 20 */
        maxPerTeam?: number;
      };
      /** Most keys in one request. Default: 50 */
      maxKeys?: number;
      /** Most bytes of all values together. Default: 65536 */
      maxBytes?: number;
      aws?: {
        /** AWS region. Falls back to the SDK default chain (AWS_REGION). */
        region?: string;
        /** Name prefix, same as the External Secrets convention. Default: anchor */
        prefix?: string;
        /** KMS key id for new entries. Default: the account's aws/secretsmanager key. */
        kmsKeyId?: string;
      };
    };
  };
}
