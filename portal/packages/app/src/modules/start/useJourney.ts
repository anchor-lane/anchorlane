import {
  discoveryApiRef,
  fetchApiRef,
  identityApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import { catalogApiRef } from '@backstage/plugin-catalog-react';
import { scaffolderApiRef } from '@backstage/plugin-scaffolder-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf, useByoApi } from '../byo/api';
import { App, Facts, journey, pickApp, Run, Step } from './journey';

const LOCATION = 'backstage.io/managed-by-location';
const POLL_MS = 10_000;

/** `demo` for `group:default/demo`. */
const shortName = (ref: unknown) =>
  typeof ref === 'string' ? ref.split('/').pop()?.split(':').pop() : undefined;

export interface JourneyState {
  steps: Step[];
  facts: Facts;
  /** All teams of the user that bring their own apps. */
  teams: string[];
  /** The user is also in a team that uses the platform's templates. */
  golden: boolean;
}

/** Works out where the user is. Asks again while something is on its way. */
export function useJourney(options: {
  team?: string;
  /** `null` for a new app. */
  app?: string | null;
}) {
  const { team: wantedTeam, app: wantedApp } = options;
  const catalog = useApi(catalogApiRef);
  const scaffolder = useApi(scaffolderApiRef);
  const identity = useApi(identityApiRef);
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  const byo = useByoApi();
  /** Teams that the portal lets this user act for. */
  const allowed = useRef(new Set<string>());
  const [state, setState] = useState<JourneyState>();
  const [error, setError] = useState<string>();

  const load = useCallback(async (): Promise<JourneyState> => {
    const builds = async (path: string) => {
      const base = await discovery.getBaseUrl('anchor-builds');
      const response = await fetch(`${base}/${path}`);
      return response.ok ? response.json() : undefined;
    };
    const [{ userEntityRef }, groups, tasks] = await Promise.all([
      identity.getBackstageIdentity(),
      catalog.getEntities({
        filter: { kind: 'group' },
        fields: ['metadata', 'relations'],
      }),
      scaffolder.listTasks({ filterByOwnership: 'owned', limit: 50 }),
    ]);
    const mine = groups.items.filter(g =>
      g.relations?.some(
        r =>
          r.type === 'hasMember' &&
          r.targetRef.toLowerCase() === userEntityRef.toLowerCase(),
      ),
    );
    const own = (g: (typeof mine)[number]) =>
      !!g.metadata.annotations?.[LOCATION]?.startsWith('anchor-byo:');
    const teams = mine
      .filter(own)
      .map(g => g.metadata.name)
      .sort((a, b) => a.localeCompare(b));

    const runs = [...tasks.tasks]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((task): Run => {
        const { templateInfo, parameters } = task.spec as {
          templateInfo?: { entityRef?: string };
          parameters?: Record<string, unknown>;
        };
        return {
          id: task.id,
          status: task.status,
          template: shortName(templateInfo?.entityRef) ?? '',
          name: shortName(parameters?.name),
          team: shortName(parameters?.owner),
        };
      });
    // The team that was used last, unless another one was chosen.
    const last = runs.find(r => r.team && teams.includes(r.team))?.team;
    const team =
      wantedTeam && teams.includes(wantedTeam) ? wantedTeam : last ?? teams[0];

    let apps: App[] = [];
    let signInAgain = false;
    if (team) {
      if (!allowed.current.has(team)) {
        try {
          await byo.access(team);
          allowed.current.add(team);
        } catch (e) {
          signInAgain = /not a member/i.test(messageOf(e));
        }
      }
      const { items } = await catalog.getEntities({
        filter: { kind: 'component', 'metadata.namespace': team },
        fields: ['metadata'],
      });
      apps = items.map(({ metadata }) => ({
        name: metadata.name,
        built: metadata.annotations?.['anchor.dev/build'] === 'true',
        url: metadata.links?.find(l => l.title === 'App (dev)')?.url,
      }));
    }
    const app =
      wantedApp === null
        ? undefined
        : wantedApp ?? pickApp({ team, runs, apps });
    const facts: Facts = { team, signInAgain, runs, apps, app };
    const found = apps.find(a => a.name === app);
    if (team && found && !signInAgain) {
      const path = `${encodeURIComponent(team)}/${encodeURIComponent(
        found.name,
      )}`;
      const [overview, deployment] = await Promise.all([
        found.built ? builds(path) : undefined,
        builds(`${path}/deployment`),
      ]);
      facts.builds = overview?.builds;
      facts.buildProblem = overview?.problem;
      facts.deployment = deployment;
    }
    return {
      steps: journey(facts),
      facts,
      teams,
      golden: mine.some(g => !own(g)),
    };
  }, [
    byo,
    catalog,
    discovery,
    fetch,
    identity,
    scaffolder,
    wantedApp,
    wantedTeam,
  ]);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const round = async () => {
      try {
        const next = await load();
        if (!current) return;
        setState(next);
        setError(undefined);
        // Nothing changes by itself while the user has to fill in a form, or when all is done.
        if (next.steps.every(s => s.state === 'done')) return;
      } catch (e) {
        if (!current) return;
        setError(messageOf(e));
      }
      timer = setTimeout(round, POLL_MS);
    };
    void round();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [load]);

  return { state, error };
}
