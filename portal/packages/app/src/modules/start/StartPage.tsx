import {
  Content,
  Link,
  LinkButton,
  Progress,
} from '@backstage/core-components';
import { useTaskEventStream } from '@backstage/plugin-scaffolder-react';
import {
  Box,
  Button,
  Grid,
  MenuItem,
  Paper,
  TextField,
  Typography,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import CheckIcon from '@material-ui/icons/CheckCircle';
import ErrorIcon from '@material-ui/icons/Error';
import WaitIcon from '@material-ui/icons/HourglassEmpty';
import CircleIcon from '@material-ui/icons/RadioButtonUnchecked';
import { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { nextStep, Step } from './journey';
import { JourneyState, useJourney } from './useJourney';

const EXAMPLE = 'https://github.com/anchor-lane/acme-users';

const useStyles = makeStyles(theme => ({
  page: { maxWidth: 860 },
  steps: { listStyle: 'none', margin: 0, padding: 0 },
  step: {
    display: 'flex',
    gap: theme.spacing(2),
    padding: theme.spacing(2, 0),
  },
  current: {
    display: 'flex',
    gap: theme.spacing(2),
    padding: theme.spacing(3),
    margin: theme.spacing(1, -3),
    [theme.breakpoints.down('sm')]: { margin: theme.spacing(1, 0) },
  },
  body: { flex: 1, minWidth: 0, overflowWrap: 'anywhere' },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing(2),
    marginTop: theme.spacing(2),
  },
  choice: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    gap: theme.spacing(1),
  },
}));

const form = (template: string, team?: string) =>
  `/create/templates/default/${template}${
    team
      ? `?formData=${encodeURIComponent(
          JSON.stringify({ owner: `group:default/${team}` }),
        )}`
      : ''
  }`;

const ICONS: Record<Step['state'], [string, ReactNode]> = {
  done: ['Done', <CheckIcon key="i" style={{ color: '#1b7f3b' }} />],
  now: ['Your turn', <CircleIcon key="i" color="primary" />],
  waiting: ['Waiting', <WaitIcon key="i" color="primary" />],
  problem: ['Needs a look', <ErrorIcon key="i" color="error" />],
  later: ['Later', <CircleIcon key="i" color="disabled" />],
};

/** Button to the pull request that a run opened, or to the run while that is not known. */
function PullRequestButton({ run }: { run: string }) {
  const { output } = useTaskEventStream(run);
  const url = output?.links?.find(l =>
    /pull request/i.test(l.title ?? ''),
  )?.url;
  const safe = url && /^https:\/\//i.test(url) ? url : undefined;
  return (
    <LinkButton
      to={safe ?? `/create/tasks/${encodeURIComponent(run)}`}
      variant="contained"
      color="primary"
    >
      {safe ? 'Open the pull request' : 'Show what to merge'}
    </LinkButton>
  );
}

const LogButton = ({ run }: { run: string }) => (
  <LinkButton
    to={`/create/tasks/${encodeURIComponent(run)}`}
    variant="outlined"
  >
    Show the log
  </LinkButton>
);

function Choices({ team, golden }: { team: string; golden: boolean }) {
  const classes = useStyles();
  const choices: [string, string, ReactNode][] = [
    [
      'I have the code',
      'Anchorlane builds every new commit. Node.js, Python and Vite apps need no Dockerfile. Have ready: the address of the repository, and a login that can push images to your registry.',
      <LinkButton
        key="b"
        to={form('byo-build-app', team)}
        variant="contained"
        color="primary"
      >
        Use my code
      </LinkButton>,
    ],
    [
      'I have an image',
      'Your own pipeline builds it. Have ready: the name and version of the image, and a login if it is private.',
      <LinkButton key="b" to={form('byo-app', team)} variant="outlined">
        Use my image
      </LinkButton>,
    ],
    [
      'I only want to try it',
      'Copy our small example into your own account. Then come back and choose "Use my code". All other fields can stay as they are.',
      <LinkButton key="b" to={EXAMPLE} variant="outlined">
        Get the example
      </LinkButton>,
    ],
  ];
  return (
    <>
      <Box mt={1}>
        <Grid container spacing={3}>
          {choices.map(([title, text, button]) => (
            <Grid item xs={12} md={4} key={title}>
              <div className={classes.choice}>
                <Typography variant="subtitle1" component="h3">
                  {title}
                </Typography>
                <Typography variant="body2" style={{ flex: 1 }}>
                  {text}
                </Typography>
                <div>{button}</div>
              </div>
            </Grid>
          ))}
        </Grid>
      </Box>
      {golden && (
        <Box mt={2}>
          <Typography variant="body2">
            To start a new service from nothing, use one of the{' '}
            <Link to="/create">templates</Link>.
          </Typography>
        </Box>
      )}
    </>
  );
}

function StepActions({ step, state }: { step: Step; state: JourneyState }) {
  const classes = useStyles();
  const { facts, golden } = state;
  const { team, app, apps } = facts;
  const found = apps.find(a => a.name === app);
  const page = `/catalog/${team}/component/${app}`;
  const open = step.state === 'now' || step.state === 'problem';
  switch (step.id) {
    case 'team':
      if (step.state === 'done') return null;
      if (team) {
        return (
          <div className={classes.actions}>
            <Button
              variant="contained"
              color="primary"
              onClick={() => window.location.reload()}
            >
              Reload
            </Button>
            <Typography variant="body2">
              Still here after that? Sign out under Settings and sign in again.
            </Typography>
          </div>
        );
      }
      return (
        <>
          <div className={classes.actions}>
            {step.state === 'waiting' && step.run && (
              <PullRequestButton run={step.run} />
            )}
            {open && (
              <LinkButton
                to={form('byo-team')}
                variant="contained"
                color="primary"
              >
                Set up a team
              </LinkButton>
            )}
            {step.state === 'problem' && step.run && (
              <LogButton run={step.run} />
            )}
          </div>
          <Box mt={2}>
            <Typography variant="body2">
              Does your team exist already? Ask someone in it to add you with{' '}
              <Link to={form('byo-update-team')}>Change a team</Link>.
            </Typography>
          </Box>
        </>
      );
    case 'app':
      if (step.state === 'waiting' && step.run) {
        return (
          <div className={classes.actions}>
            <LogButton run={step.run} />
          </div>
        );
      }
      if (!open || !team) return null;
      return (
        <>
          {step.run && (
            <div className={classes.actions}>
              <LogButton run={step.run} />
            </div>
          )}
          <Choices team={team} golden={golden} />
        </>
      );
    case 'merge':
      return open ? (
        <div className={classes.actions}>
          {step.run && <PullRequestButton run={step.run} />}
        </div>
      ) : null;
    case 'build':
      return step.state === 'later' ? null : (
        <div className={classes.actions}>
          <LinkButton
            to={`${page}/builds`}
            variant={open ? 'contained' : 'outlined'}
            color={open ? 'primary' : 'default'}
          >
            {step.state === 'problem'
              ? 'See what went wrong'
              : 'Show the builds'}
          </LinkButton>
        </div>
      );
    case 'live':
      if (step.state === 'later') return null;
      return (
        <div className={classes.actions}>
          {step.state === 'done' && found?.url && (
            <LinkButton to={found.url} variant="contained" color="primary">
              Open {app}
            </LinkButton>
          )}
          {step.state === 'problem' && (
            <LinkButton
              to="/create/templates/default/byo-update-app"
              variant="contained"
              color="primary"
            >
              Change its settings
            </LinkButton>
          )}
          <LinkButton to={page} variant="outlined">
            Page of the app
          </LinkButton>
        </div>
      );
    default:
      return null;
  }
}

function StepRow(props: { step: Step; current: boolean; state: JourneyState }) {
  const { step, current, state } = props;
  const classes = useStyles();
  const [label, icon] = ICONS[step.state];
  const body = (
    <>
      <span role="img" aria-label={label} title={label}>
        {icon}
      </span>
      <div className={classes.body}>
        <Typography
          variant={current ? 'h5' : 'subtitle1'}
          component="h2"
          color={step.state === 'later' ? 'textSecondary' : 'inherit'}
        >
          {step.title}
        </Typography>
        <Typography
          variant="body2"
          color={step.state === 'later' ? 'textSecondary' : 'inherit'}
        >
          {step.text}
        </Typography>
        <StepActions step={step} state={state} />
      </div>
    </>
  );
  return (
    <li aria-current={current ? 'step' : undefined}>
      {current ? (
        <Paper className={classes.current}>{body}</Paper>
      ) : (
        <div className={classes.step}>{body}</div>
      )}
    </li>
  );
}

/** From nothing to a running app, on one page. */
export function StartPage() {
  const classes = useStyles();
  const [params, setParams] = useSearchParams();
  const isNew = params.has('new');
  const { state, error } = useJourney({
    team: params.get('team') ?? undefined,
    app: isNew ? null : params.get('app') ?? undefined,
  });
  if (!state) {
    return (
      <Content>
        {error ? (
          <Typography color="error" role="alert">
            {error}
          </Typography>
        ) : (
          <Progress />
        )}
      </Content>
    );
  }
  const { steps, facts, teams } = state;
  const next = nextStep(steps);
  const names = [
    ...new Set([
      ...(facts.app ? [facts.app] : []),
      ...facts.apps.map(a => a.name),
    ]),
  ];
  return (
    <Content>
      <div className={classes.page}>
        <Typography variant="h4" component="h1" gutterBottom>
          Test and deploy your app
        </Typography>
        <Typography variant="body1" paragraph>
          Follow the steps from top to bottom. The portal sees what is done, so
          you can leave and come back at any time.
        </Typography>
        {error && (
          <Typography color="error" role="alert" paragraph>
            The portal could not look again: {error}
          </Typography>
        )}
        {(teams.length > 1 || names.length > 0) && (
          <div className={classes.actions}>
            {teams.length > 1 && (
              <TextField
                id="start-team"
                select
                label="Team"
                value={facts.team}
                onChange={e => setParams({ team: e.target.value })}
                style={{ minWidth: 180 }}
              >
                {teams.map(t => (
                  <MenuItem key={t} value={t}>
                    {t}
                  </MenuItem>
                ))}
              </TextField>
            )}
            {names.length > 0 && (
              <TextField
                id="start-app"
                select
                label="App"
                value={facts.app ?? ''}
                onChange={e =>
                  setParams({
                    team: facts.team!,
                    ...(e.target.value
                      ? { app: e.target.value }
                      : { new: '1' }),
                  })
                }
                SelectProps={{ displayEmpty: true }}
                InputLabelProps={{ shrink: true }}
                style={{ minWidth: 180 }}
              >
                {names.map(n => (
                  <MenuItem key={n} value={n}>
                    {n}
                  </MenuItem>
                ))}
                <MenuItem value="">A new app</MenuItem>
              </TextField>
            )}
          </div>
        )}
        <ol className={classes.steps} aria-label="Steps to a running app">
          {steps.map(step => (
            <StepRow
              key={step.id}
              step={step}
              state={state}
              current={step.id === (next?.id ?? 'live')}
            />
          ))}
        </ol>
        {!next && (
          <Box mt={3}>
            <Typography variant="h6" component="h2">
              What you can do next
            </Typography>
            <Typography variant="body1" component="div">
              <ul>
                {facts.apps.find(a => a.name === facts.app)?.built && (
                  <li>
                    Push a commit to your code. It is built and deployed by
                    itself.
                  </li>
                )}
                <li>
                  <Link to="/create/templates/default/byo-update-app">
                    Change its version or settings
                  </Link>
                </li>
                <li>
                  <Link to={`?team=${facts.team}&new=1`}>Add another app</Link>
                </li>
              </ul>
            </Typography>
          </Box>
        )}
      </div>
    </Content>
  );
}
