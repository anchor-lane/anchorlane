import { LinkButton, Progress } from '@backstage/core-components';
import { Box, Typography } from '@material-ui/core';
import { nextStep } from './journey';
import { useJourney } from './useJourney';

/** On the home page: the next step, and the way to it. */
export function StartWidget() {
  const { state, error } = useJourney({});
  if (!state && !error) return <Progress />;
  const step = state && nextStep(state.steps);
  const begun = !!state?.facts.team || !!state?.facts.runs.length;
  let text =
    'Bring your code or an image, and get a running address with https. This takes a few minutes, and the portal leads you through every step.';
  if (begun && step) text = `Your next step: ${step.title}. ${step.text}`;
  else if (begun && state) {
    text = `${state.facts.app} is running. You can add another app.`;
  }
  return (
    <Box display="flex" flexWrap="wrap" alignItems="center" gridGap={24}>
      <Typography variant="body1" style={{ flex: '1 1 320px' }}>
        {text}
      </Typography>
      <LinkButton to="/start" variant="contained" color="primary" size="large">
        {begun ? 'Continue' : 'Start here'}
      </LinkButton>
    </Box>
  );
}
