import { createFrontendModule } from '@backstage/frontend-plugin-api';
import {
  HomePageLayoutBlueprint,
  HomePageWidgetBlueprint,
} from '@backstage/plugin-home-react/alpha';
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

/**
 * The next step stands above the widgets and not among them: people arrange those, and the portal keeps
 * their arrangement, so a new widget would stay hidden from everyone who was here before.
 */
const homeLayout = HomePageLayoutBlueprint.make({
  params: {
    loader: async () => {
      const { HomeLayout } = await import('./HomeLayout');
      return props => <HomeLayout {...props} />;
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
  extensions: [homeLayout, gettingStartedWidget],
});
