import { useCallback, useEffect, useState } from 'react';
import { Access, messageOf, useByoApi } from './api';

const APP_REF = /^component:([^/]+)\/([^/]+)$/i;

/** Name of the group chosen on the first page, such as `acme` for `group:default/acme`. */
export function teamOf(formContext: any): string | undefined {
  const { owner, app } = formContext?.formData ?? {};
  // The update form has an app, `component:acme/users`: its namespace is the team.
  if (typeof app === 'string') return APP_REF.exec(app)?.[1];
  return typeof owner === 'string'
    ? owner.split('/').pop()?.split(':').pop() || undefined
    : undefined;
}

export function appOf(formContext: any): string | undefined {
  const { name, app } = formContext?.formData ?? {};
  if (typeof app === 'string') return APP_REF.exec(app)?.[2];
  return typeof name === 'string' && name ? name : undefined;
}

/** What the team may use. `reload` reads it again after a login was saved. */
export function useAccess(team: string | undefined) {
  const api = useByoApi();
  const [state, setState] = useState<{
    team?: string;
    access?: Access;
    error?: string;
  }>({});
  const load = useCallback(async () => {
    if (!team) return;
    try {
      setState({ team, access: await api.access(team) });
    } catch (e) {
      setState({ team, error: messageOf(e) });
    }
  }, [api, team]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!team)
    return { error: 'Choose the team on the first page.', reload: load };
  // Never the answer for the team that was chosen before.
  return state.team === team
    ? { access: state.access, error: state.error, reload: load }
    : { reload: load };
}
