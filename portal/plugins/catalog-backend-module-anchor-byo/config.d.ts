export interface Config {
  anchor?: {
    byo?: {
      /**
       * Show the apps that teams bring in the catalog. Needs access to the cluster, so it is off for
       * a portal that runs outside it. Default: true
       */
      catalog?: boolean;
    };
  };
}
