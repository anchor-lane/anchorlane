/** App name: a DNS label. No double dash, because Applications are named <team>--<app>-<env>. */
export const APP_NAME_PATTERN = /^(?!.*--)[a-z][a-z0-9-]{1,38}[a-z0-9]$/;

/** Secret that holds an app's secret settings, in each of the team's environments. */
export const envSecretName = (app: string) => `${app}-env`;
