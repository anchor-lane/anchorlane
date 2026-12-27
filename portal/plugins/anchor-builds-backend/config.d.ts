export interface Config {
  anchor?: {
    builds?: {
      /** Builds of Bring Your Own apps. Default true; false for local development without a cluster. */
      enabled?: boolean;
      /** Seconds between two looks at the repositories of a team. Default 120, at least 30. */
      pollSeconds?: number;
    };
  };
}
