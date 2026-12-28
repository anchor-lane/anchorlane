import { Build, describeBuild } from '../byo/BuildsContent';

/** What the portal knows about a user on the way to a running app. */
export interface Facts {
  /** The team that is shown; undefined when the user is in none. */
  team?: string;
  /** The user was added to the team after signing in. */
  signInAgain?: boolean;
  /** Runs of the forms by this user, newest first. */
  runs: Run[];
  /** Apps of the team in the catalog. */
  apps: App[];
  /** The app that is shown; undefined for a new one. */
  app?: string;
  builds?: Build[];
  /** Why build.yaml cannot be used. */
  buildProblem?: string;
  deployment?: {
    state: 'missing' | 'starting' | 'live' | 'problem';
    message?: string;
  };
}

export interface Run {
  id: string;
  template: string;
  status: 'open' | 'processing' | 'completed' | 'failed' | 'cancelled' | string;
  /** Name of the team or app that was asked for. */
  name?: string;
  /** Team of the app. */
  team?: string;
}

export interface App {
  name: string;
  /** Anchorlane builds it. */
  built: boolean;
  url?: string;
}

export type StepId = 'team' | 'app' | 'merge' | 'build' | 'live';
export interface Step {
  id: StepId;
  title: string;
  /** `now`: the user must do something. `waiting`: Anchorlane or someone else must. */
  state: 'done' | 'now' | 'waiting' | 'problem' | 'later';
  text: string;
  /** The run whose result has the link to the pull request. */
  run?: string;
}

export const APP_TEMPLATES = ['byo-build-app', 'byo-app'];
const running = (run: Run) => ['open', 'processing'].includes(run.status);

/** The app to show first: the newest one that this user registered, else any of the team. */
export function pickApp(facts: Pick<Facts, 'team' | 'runs' | 'apps'>) {
  const run = facts.runs.find(
    r =>
      APP_TEMPLATES.includes(r.template) &&
      r.team === facts.team &&
      r.status === 'completed',
  );
  return run?.name ?? facts.apps[0]?.name;
}

function teamStep({ team, signInAgain, runs }: Facts): Step {
  const step = { id: 'team' as const, title: 'Get a team' };
  if (team && signInAgain) {
    return {
      ...step,
      state: 'now',
      text: `You are now in team ${team}. Reload this page, so that the portal knows it too.`,
    };
  }
  if (team) return { ...step, state: 'done', text: `You are in team ${team}.` };
  const run = runs.find(r => r.template === 'byo-team');
  if (run && running(run)) {
    return {
      ...step,
      state: 'waiting',
      run: run.id,
      text: 'Your request is being prepared.',
    };
  }
  if (run?.status === 'completed') {
    return {
      ...step,
      state: 'waiting',
      run: run.id,
      text: `You asked for the team ${run.name}. The platform team must merge the pull request. The team is ready about five minutes later.`,
    };
  }
  return {
    ...step,
    state: run?.status === 'failed' ? 'problem' : 'now',
    run: run?.status === 'failed' ? run.id : undefined,
    text:
      run?.status === 'failed'
        ? 'Your last request failed, and nothing was created. The log says why.'
        : 'A team says who may work on your apps, and where their code, settings and images are kept.',
  };
}

function buildStep(facts: Facts): Step {
  const step = { id: 'build' as const, title: 'Anchorlane builds it' };
  const { builds = [], buildProblem, deployment } = facts;
  const [build] = builds;
  if (buildProblem) return { ...step, state: 'problem', text: buildProblem };
  if (!build) {
    return {
      ...step,
      state: 'waiting',
      text: 'The first build starts within two minutes.',
    };
  }
  const text = `${describeBuild(build)}.`.replace(/\.\.$/, '.');
  if (build.status === 'failed') return { ...step, state: 'problem', text };
  if (build.deploy === 'proposed') return { ...step, state: 'now', text };
  if (build.deploy === 'committed' || deployment?.state === 'live') {
    return {
      ...step,
      state: 'done',
      text: 'Built, scanned for vulnerabilities and signed.',
    };
  }
  if (build.deploy === 'skipped') return { ...step, state: 'problem', text };
  return {
    ...step,
    state: 'waiting',
    text: `${text} A build takes about two to three minutes.`,
  };
}

function liveStep({ deployment }: Facts): Step {
  const step = { id: 'live' as const, title: 'Open your app' };
  switch (deployment?.state) {
    case 'live':
      return { ...step, state: 'done', text: 'Your app is running.' };
    case 'problem':
      return {
        ...step,
        state: 'problem',
        text: `Your app does not start${
          deployment.message ? `: ${deployment.message}` : ''
        }. Often the port or the health path is wrong, or a setting is missing.`,
      };
    default:
      return {
        ...step,
        state: 'waiting',
        text: 'Your app is being started. This takes about a minute.',
      };
  }
}

/** The steps from nothing to a running app, and where the user is. */
export function journey(facts: Facts): Step[] {
  const team = teamStep(facts);
  const { app: name, apps, runs } = facts;
  const inCatalog = apps.find(a => a.name === name);
  const appRuns = runs.filter(
    r => APP_TEMPLATES.includes(r.template) && r.team === facts.team,
  );
  const run = appRuns.find(r => r.name === name && r.status === 'completed');
  const [last] = appRuns;
  const later = (id: StepId, title: string, text: string): Step => ({
    id,
    title,
    text,
    state: 'later',
  });

  const app: Step = { ...later('app', 'Add your app', ''), state: 'now' };
  if (team.state !== 'done') {
    app.state = 'later';
    app.text = 'Bring your code, or an image that you have.';
  } else if (name && (inCatalog || run)) {
    app.state = 'done';
    app.text = `You added ${name}.`;
  } else if (last && running(last)) {
    app.state = 'waiting';
    app.run = last.id;
    app.text = 'Your app is being added.';
  } else if (last?.status === 'failed') {
    app.state = 'problem';
    app.run = last.id;
    app.text =
      'Your last try failed, and what it created was removed. The log says why.';
  } else {
    app.text = 'What do you have?';
  }

  const merge = later(
    'merge',
    'Merge the pull request',
    'Anchorlane proposes the settings of your app. Nothing runs before you agree.',
  );
  if (app.state === 'done') {
    merge.state = inCatalog ? 'done' : 'now';
    merge.run = run?.id;
    merge.text = inCatalog
      ? 'Merged.'
      : 'Look at the settings and merge them. This page notices it within about two minutes.';
  }

  const built = inCatalog?.built ?? run?.template !== 'byo-app';
  const steps = [team, app, merge];
  if (built) {
    steps.push(
      merge.state === 'done'
        ? buildStep(facts)
        : later(
            'build',
            'Anchorlane builds it',
            'It builds an image from your code, scans it for vulnerabilities and signs it.',
          ),
    );
  }
  const before = steps[steps.length - 1];
  const live = facts.deployment?.state === 'live';
  steps.push(
    merge.state === 'done' && (before.state === 'done' || live)
      ? liveStep(facts)
      : later(
          'live',
          'Open your app',
          'It gets its own address with https, and a dashboard.',
        ),
  );
  return steps;
}

/** The step that needs attention; undefined when the app runs. */
export const nextStep = (steps: Step[]) =>
  steps.find(s => s.state !== 'done' && s.state !== 'later');
