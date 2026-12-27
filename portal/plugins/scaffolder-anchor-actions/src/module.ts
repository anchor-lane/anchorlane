import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { scaffolderActionsExtensionPoint } from '@backstage/plugin-scaffolder-node';
import { createByoAddAppAction } from './actions/byo/addApp';
import { createByoCheckAppAction } from './actions/byo/checkApp';
import {
  createByoAddTeamAction,
  createByoCheckTeamAction,
  createByoUpdateTeamAction,
} from './actions/byo/team';
import { createByoUpdateAppAction } from './actions/byo/updateApp';
import { createByoRepoCredentialsAction } from './actions/byo/repoCredentials';
import { createGitopsAddAppAction } from './actions/gitops/addApp';
import { createGrafanaCreateDashboardAction } from './actions/grafana/createDashboard';
import { createKeycloakCreateClientAction } from './actions/keycloak/createClient';
import { createPreflightAction } from './actions/scaffolder/preflight';
import { createRollbackAction } from './actions/scaffolder/rollback';

/**
 * Registers the Anchorlane scaffolder actions. Their settings (anchor.keycloak, anchor.grafana,
 * anchor.gitops) are read when an action runs, so the portal starts without them.
 */
export const scaffolderModuleAnchorActions = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'anchor-actions',
  register(reg) {
    reg.registerInit({
      deps: {
        scaffolder: scaffolderActionsExtensionPoint,
        config: coreServices.rootConfig,
      },
      async init({ scaffolder, config }) {
        scaffolder.addActions(
          createKeycloakCreateClientAction({ config }),
          createGrafanaCreateDashboardAction({ config }),
          createGitopsAddAppAction({ config }),
          createByoRepoCredentialsAction({ config }),
          createByoCheckAppAction({ config }),
          createByoAddAppAction({ config }),
          createByoUpdateAppAction({ config }),
          createByoCheckTeamAction({ config }),
          createByoAddTeamAction({ config }),
          createByoUpdateTeamAction({ config }),
          createPreflightAction({ config }),
          createRollbackAction({ config }),
        );
      },
    });
  },
});
