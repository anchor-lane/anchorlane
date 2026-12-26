import { useCallback, useEffect, useState } from 'react';
import { Access, messageOf, useByoApi } from './api';

/** Name of the group chosen on the first page, such as `acme` for `group:default/acme`. */
export function teamOf(formContext: any): string | undefined {
  const owner = formContext?.formData?.owner;
  return typeof owner === 'string'
    ? owner.split('/').pop()?.split(':').pop() || undefined
    : undefined;
}

export function appOf(formContext: any): string | undefined {
  const name = formContext?.formData?.name;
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
