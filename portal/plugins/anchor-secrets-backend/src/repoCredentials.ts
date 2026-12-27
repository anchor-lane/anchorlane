import {
  ConflictError,
  InputError,
  NotAllowedError,
  NotFoundError,
  ServiceUnavailableError,
} from '@backstage/errors';
import { z } from 'zod';
import {
  hostInKnownHosts,
  matchesSourceRepos,
  parseRepoUrl,
  repoSecretName,
} from '@internal/plugin-anchor-byo-node';

export const ARGOCD_NAMESPACE = 'argocd';

export interface RepoCredentialRecord {
  team: string;
  url: string;
  updatedAt: string;
  updatedBy: string;
}

/** Cluster access, behind an interface so tests can use fakes. Nothing here returns secret data. */
export interface ArgocdRepoBackend {
  /** `spec.sourceRepos` of AppProject byo-<team>, or undefined if it does not exist. */
  getSourceRepos(project: string): Promise<string[] | undefined>;
  /** `ssh_known_hosts` of ConfigMap argocd-ssh-known-hosts-cm. */
  getKnownHosts(): Promise<string>;
  /**
   * Create the repository Secret; if it exists, replace it unconditionally. Throws an error
   * with `code: 409` when the cluster refuses to replace it (not managed by anchor-secrets).
   */
  writeRepoSecret(secret: RepoSecretData): Promise<void>;
  /**
   * Delete the Secret by name, without reading it. Returns false when it does not exist. Throws
   * an error with `code: 409` when the cluster refuses (not managed by anchor-secrets).
   */
  deleteRepoSecret(name: string): Promise<boolean>;
  /** Entries of the team's index ConfigMap (secret name -> record); empty when it is absent. */
  readIndex(team: string): Promise<Record<string, RepoCredentialRecord>>;
  /**
   * Optimistic read-modify-write of the team's index ConfigMap: `mutate` edits a copy of the
   * entries and may be called again on a conflict. Creates the ConfigMap when absent and
   * deletes it when no entry is left. Throws when it still conflicts after the retries.
   */
  updateIndex(
    team: string,
    mutate: (entries: Record<string, RepoCredentialRecord>) => void,
  ): Promise<void>;
}

export interface RepoSecretData {
  name: string;
  team: string;
  project: string;
  url: string;
  username?: string;
  password?: string;
  sshPrivateKey?: string;
  updatedAt: string;
}

const noCtl = (s: string) =>
  // eslint-disable-next-line no-control-regex
  !/[\u0000-\u001f\u007f]/.test(s);

/** Strict body: fixed fields only, never a free-form password field. */
export const repoCredentialBodySchema = z
  .object({
    url: z.string().min(1).max(2048),
    username: z
      .string()
      .min(1)
      .max(256)
      .refine(noCtl, 'username must not contain control characters')
      .optional(),
    token: z
      .string()
      .min(1)
      .max(4096)
      .refine(noCtl, 'token must not contain control characters')
      .optional(),
    sshPrivateKey: z
      .string()
      .min(1)
      .max(16384)
      .refine(
        k => /^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(k.trim()),
        'sshPrivateKey must be a PEM or OpenSSH private key',
      )
      .optional(),
  })
  .strict();

export type RepoCredentialBody = z.infer<typeof repoCredentialBodySchema>;

export const DEFAULT_MAX_PER_TEAM = 20;

export const repoUrlBodySchema = z
  .object({ url: z.string().min(1).max(2048) })
  .strict();

export class RepoCredentialService {
  constructor(
    private readonly backend: ArgocdRepoBackend,
    private readonly maxPerTeam: number = DEFAULT_MAX_PER_TEAM,
  ) {}

  async put(
    team: string,
    body: RepoCredentialBody,
    updatedBy: string,
  ): Promise<{ reference: string; namespace: string; project: string }> {
    const parsed = parseRepoUrl(body.url);
    const hasToken = body.token !== undefined;
    const hasKey = body.sshPrivateKey !== undefined;
    if (hasToken === hasKey) {
      throw new InputError('Give exactly one of token or sshPrivateKey');
    }
    if (parsed.kind === 'https') {
      if (!hasToken || !body.username) {
        throw new InputError('An https URL needs username and token');
      }
    } else if (!hasKey || body.username || hasToken) {
      throw new InputError('An SSH URL needs sshPrivateKey only');
    }

    const project = `byo-${team}`;
    const sourceRepos = await this.backend.getSourceRepos(project);
    if (!sourceRepos) throw new NotFoundError('Team not onboarded');
    if (!matchesSourceRepos(parsed.normalised, sourceRepos)) {
      throw new NotAllowedError(`URL is not allowed for team ${team}`);
    }
    if (parsed.kind === 'ssh') {
      const known = await this.backend.getKnownHosts();
      if (!hostInKnownHosts(known, parsed.host, parsed.port)) {
        throw new InputError(
          `Host key for ${parsed.host} is not known to Argo CD; ask the platform team to add it`,
        );
      }
    }

    const name = repoSecretName(team, body.url);
    const existing = await this.backend.readIndex(team);
    const count = Object.keys(existing).length;
    if (!(name in existing) && count >= this.maxPerTeam) {
      throw new ConflictError(
        `Team ${team} already has ${count} repository credentials`,
      );
    }
    const updatedAt = new Date().toISOString();
    try {
      await this.backend.writeRepoSecret({
        name,
        team,
        project,
        url: body.url,
        username: parsed.kind === 'https' ? body.username : undefined,
        password: parsed.kind === 'https' ? body.token : undefined,
        sshPrivateKey: parsed.kind === 'ssh' ? body.sshPrivateKey : undefined,
        updatedAt,
      });
    } catch (e) {
      if ((e as { code?: number }).code === 409) {
        throw new ConflictError(
          'Secret exists and is not managed by anchor-secrets',
        );
      }
      throw e;
    }
    try {
      await this.backend.updateIndex(team, entries => {
        entries[name] = { team, url: body.url, updatedAt, updatedBy };
      });
    } catch {
      throw new ServiceUnavailableError(
        'Credential stored but the index update failed; retry the request',
      );
    }
    return { reference: name, namespace: ARGOCD_NAMESPACE, project };
  }

  /** Platform-only (checked by the router). Idempotent. */
  async delete(
    team: string,
    url: string,
  ): Promise<{ reference: string; deleted: boolean }> {
    parseRepoUrl(url);
    const name = repoSecretName(team, url);
    let deleted: boolean;
    try {
      deleted = await this.backend.deleteRepoSecret(name);
    } catch (e) {
      if ((e as { code?: number }).code === 409) {
        throw new ConflictError('Secret is not managed by anchor-secrets');
      }
      throw e;
    }
    try {
      await this.backend.updateIndex(team, entries => {
        delete entries[name];
      });
    } catch {
      throw new ServiceUnavailableError(
        'Credential deleted but the index update failed; retry the request',
      );
    }
    return { reference: name, deleted };
  }

  async status(
    team: string,
    url: string,
  ): Promise<{ exists: boolean; reference?: string; updatedAt?: string }> {
    parseRepoUrl(url);
    const name = repoSecretName(team, url);
    const entry = (await this.backend.readIndex(team))[name];
    if (!entry || entry.team !== team) return { exists: false };
    return { exists: true, reference: name, updatedAt: entry.updatedAt };
  }
}
