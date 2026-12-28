import { createFrontendModule } from '@backstage/frontend-plugin-api';
import { HomePageWidgetBlueprint } from '@backstage/plugin-home-react/alpha';
import { MarkdownContent } from '@backstage/core-components';

const content = `
## Welcome to Anchorlane

Anchorlane turns a short form into a running service: repo, CI, image, Helm chart,
Keycloak client, Grafana dashboard and Argo CD deployment.

- **Deploy your app**: [Start here](/start) leads you through it
- **Create a new service**: pick a template in [Create](/create)
- **Find software**: everything Anchorlane knows about is in the [Catalog](/catalog)
- **Read the docs**: architecture, ADRs and the service contract are in [Docs](/docs)

New repos in the GitHub org appear in the catalog within 15 minutes once they
contain a \`catalog-info.yaml\`.
`;

const startWidget = HomePageWidgetBlueprint.make({
  name: 'start',
  params: {
    name: 'StartHere',
    title: 'Test and deploy your app',
    description: 'Your next step on the way to a running app',
    components: async () => {
      const { StartWidget } = await import('../start/StartWidget');
      return { Content: () => <StartWidget /> };
    },
  },
});

const gettingStartedWidget = HomePageWidgetBlueprint.make({
  name: 'getting-started',
  params: {
    name: 'GettingStarted',
    title: 'Getting Started',
    description: 'What Anchorlane does and where to start',
    components: async () => ({
      Content: () => <MarkdownContent content={content} />,
    }),
  },
});

export const homeModule = createFrontendModule({
  pluginId: 'home',
  extensions: [startWidget, gettingStartedWidget],
});
