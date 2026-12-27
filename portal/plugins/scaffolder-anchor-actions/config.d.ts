export interface Config {
  /**
   * Settings for the Anchorlane scaffolder actions (anchor:*). Every key is optional so the portal
   * starts without them; an action that needs a missing key fails with a clear error when it
   * runs (dry-runs fall back to the local defaults).
   */
  anchor?: {
    /** Base domain of the platform. Default: anchor.localtest.me */
    domain?: string;
    byo?: {
      /** Repository with the team files teams/*.yaml, as an https address. */
      configRepo?: string;
      /**
       * Host of the login service for a registry whose own host does not answer logins, such as
       * `registry.example.com: gitlab.example.com`. The portal sends a registry login nowhere else.
       */
      registryTokenHosts?: { [registryHost: string]: string };
    };
    /** Used by anchor:keycloak:create-client. */
    keycloak?: {
      /** Keycloak base URL, e.g. https://keycloak.anchor.localtest.me */
      baseUrl?: string;
      /** Realm the service clients are created in. Default: anchor */
      realm?: string;
      /** Confidential client whose service account manages clients. Default: anchor-scaffolder */
      clientId?: string;
      /**
       * Secret of that client (from a Kubernetes Secret).
       * @visibility secret
       */
      clientSecret?: string;
    };
    /** Used by anchor:grafana:create-dashboard. */
    grafana?: {
      /** Grafana base URL, e.g. https://grafana.anchor.localtest.me */
      baseUrl?: string;
      /**
       * Grafana service account token (role Editor).
       * @visibility secret
       */
      token?: string;
      /** Folder dashboards are created in, created if missing. Default: Services */
      folder?: string;
    };
    /** Used by anchor:scaffolder:preflight. */
    repositories?: {
      /**
       * GitHub organizations or accounts that templates may create repositories in.
       * Default: the owner of gitops.repoUrl.
       */
      allowedOwners?: string[];
    };
    /** Used by anchor:gitops:add-app. */
    gitops?: {
      /** GitOps repository in scaffolder repoUrl form: github.com?owner=<org>&repo=<repo> */
      repoUrl?: string;
      /** Branch Argo CD reads from. Default: main */
      defaultBranch?: string;
    };
  };
}
