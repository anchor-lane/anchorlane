import { Facts, journey, nextStep, pickApp, Run } from './journey';

const run = (
  template: string,
  status: string,
  over: Partial<Run> = {},
): Run => ({
  id: `run-${template}`,
  template,
  status,
  ...over,
});
const at = (facts: Partial<Facts>) => {
  const all: Facts = { runs: [], apps: [], ...facts };
  const steps = journey({ app: pickApp(all), ...all });
  const next = nextStep(steps);
  return {
    next: next && `${next.id} ${next.state}`,
    text: next?.text,
    run: next?.run,
    steps: steps.map(s => s.id),
  };
};
const mine = { name: 'web', team: 'acme' };
const build = (over: object) =>
  ({ id: 'b', commit: 'a', status: 'succeeded', ...over } as any);
const web = { name: 'web', built: true, url: 'https://web.test' };
const team = 'acme';
const added = [run('byo-build-app', 'completed', mine)];

describe('the journey of a new user', () => {
  it('begins with a team', () => {
    expect(at({}).next).toBe('team now');
    const wait = at({ runs: [run('byo-team', 'completed', { name: 'acme' })] });
    expect(wait).toMatchObject({ next: 'team waiting', run: 'run-byo-team' });
    expect(wait.text).toContain('You asked for the team acme');
    expect(at({ runs: [run('byo-team', 'processing')] }).next).toBe(
      'team waiting',
    );
    expect(at({ runs: [run('byo-team', 'failed')] })).toMatchObject({
      next: 'team problem',
      run: 'run-byo-team',
    });
    expect(at({ team, signInAgain: true }).text).toContain('Reload this page');
  });

  it('goes on with an app, until its pull request is merged', () => {
    expect(at({ team }).next).toBe('app now');
    expect(at({ team, runs: [run('byo-app', 'failed', mine)] }).next).toBe(
      'app problem',
    );
    expect(at({ team, runs: [run('byo-app', 'open', mine)] }).next).toBe(
      'app waiting',
    );
    expect(at({ team, runs: added })).toMatchObject({
      next: 'merge now',
      run: 'run-byo-build-app',
    });
    // The app of another team is another journey.
    expect(at({ team: 'shop', runs: added }).next).toBe('app now');
  });

  it('follows the build and the start', () => {
    const with_ = (over: Partial<Facts>) =>
      at({ team, runs: added, apps: [web], ...over });
    expect(with_({}).next).toBe('build waiting');
    expect(with_({ buildProblem: 'wrong branch' })).toMatchObject({
      next: 'build problem',
      text: 'wrong branch',
    });
    expect(
      with_({ builds: [build({ status: 'running', step: 'scan' })] }).text,
    ).toMatch('Scanning for vulnerabilities');
    expect(
      with_({ builds: [build({ status: 'failed', step: 'push' })] }),
    ).toMatchObject({
      next: 'build problem',
      text: 'The image could not be pushed.',
    });
    expect(with_({ builds: [build({ deploy: 'proposed' })] }).next).toBe(
      'build now',
    );
    const builds = [build({ deploy: 'committed' })];
    expect(with_({ builds, deployment: { state: 'missing' } }).next).toBe(
      'live waiting',
    );
    const problem = with_({
      builds,
      deployment: { state: 'problem', message: 'crash loop' },
    });
    expect(problem.next).toBe('live problem');
    expect(problem.text).toContain('crash loop');
    expect(with_({ builds, deployment: { state: 'live' } }).next).toBe(
      undefined,
    );
  });

  it('has no build for a ready-made image', () => {
    const apps = [{ name: 'web', built: false }];
    const runs = [run('byo-app', 'completed', mine)];
    expect(at({ team, runs }).steps).not.toContain('build');
    expect(at({ team, runs, apps }).next).toBe('live waiting');
    expect(
      at({ team, runs, apps, deployment: { state: 'live' } }).next,
    ).toBeUndefined();
  });

  it('starts again for another app', () => {
    const facts = { team, runs: added, apps: [web], app: undefined };
    expect(nextStep(journey(facts))).toMatchObject({ id: 'app', state: 'now' });
  });
});
