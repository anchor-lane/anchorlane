import {
  createFrontendPlugin,
  createRouteRef,
  PageBlueprint,
} from '@backstage/frontend-plugin-api';
import StartIcon from '@material-ui/icons/PlayCircleFilled';

/** The menu lists only pages that have one. */
const startRouteRef = createRouteRef();

/** The page "Start here": one place that leads a user to a running app. */
export const startPlugin = createFrontendPlugin({
  pluginId: 'start',
  extensions: [
    PageBlueprint.make({
      params: {
        path: '/start',
        routeRef: startRouteRef,
        title: 'Start here',
        icon: <StartIcon fontSize="inherit" />,
        loader: async () => {
          const { StartPage } = await import('./StartPage');
          return <StartPage />;
        },
      },
    }),
  ],
});
