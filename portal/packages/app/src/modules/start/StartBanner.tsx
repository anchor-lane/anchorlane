import { LinkButton } from '@backstage/core-components';
import { Box, Paper, Typography } from '@material-ui/core';
import { nextStep } from './journey';
import { useJourney } from './useJourney';

/** On the home page: the next step, and the way to it. */
export function StartBanner() {
  const { state, error } = useJourney({ once: true });
  if (!state && !error) return null;
  const step = state && nextStep(state.steps);
  const begun =
    !!state?.facts.team ||
    !!state?.facts.runs.some(r => r.template.startsWith('byo-'));
  let text =
    'Bring your code or an image, and get a running address with https. This takes a few minutes, and the portal leads you through every step.';
  if (begun && step) text = `Your next step: ${step.title}. ${step.text}`;
  else if (begun && state) {
    text = `${state.facts.app} is running. You can add another app.`;
  }
  return (
    <Box mb={3} clone>
      <Paper component="section" aria-label="Your next step">
        <Box
          p={3}
          display="flex"
          flexWrap="wrap"
          alignItems="center"
          gridGap={24}
        >
          <div style={{ flex: '1 1 320px' }}>
            <Typography variant="h5" component="h2">
              Test and deploy your app
            </Typography>
            <Typography variant="body1">{text}</Typography>
          </div>
          <LinkButton
            to="/start"
            variant="contained"
            color="primary"
            size="large"
          >
            {begun ? 'Continue' : 'Start here'}
          </LinkButton>
        </Box>
      </Paper>
    </Box>
  );
}
