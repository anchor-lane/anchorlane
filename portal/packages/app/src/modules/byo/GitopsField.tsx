import { FieldExtensionComponentProps } from '@backstage/plugin-scaffolder-react';
import {
  Box,
  Button,
  FormControl,
  LinearProgress,
  Link,
  Typography,
} from '@material-ui/core';
import { useEffect, useState } from 'react';
import { Access, useByoApi } from './api';
import { LoginForm } from './LoginForm';
import { teamOf, useAccess } from './useAccess';

const REQUEST = {
  github: 'pull request',
  gitlab: 'merge request',
  bitbucket: 'pull request',
  other: 'branch',
};

const TOKEN_HINT: Record<Access['gitops']['host'], string> = {
  github:
    'Create a fine-grained token for this repository only, with read and write access to contents and pull requests.',
  gitlab:
    'Create a project access token for this repository only, with the role Developer and the scopes api and write_repository. If your plan has none, a personal access token with the same scopes works. It reaches everything you can, so give it a short life.',
  bitbucket:
    'Create a repository access token (in the settings of the repository, not of the workspace) with write access to repositories and pull requests.',
  other:
    'Create a token that can write to this repository only. This host gets a branch, which your team merges.',
};
const USERNAME_HINT: Partial<Record<Access['gitops']['host'], string>> = {
  gitlab: 'Any name works, such as "anchorlane".',
};

/** Bitbucket shows an email address next to a new token, but that is no username for Git. */
const FIXED_USERNAME: Partial<Record<Access['gitops']['host'], string>> = {
  bitbucket: 'x-token-auth',
};

/** Shows where the app's settings go and makes sure that the portal may write there. */
export function GitopsField(props: FieldExtensionComponentProps<string>) {
  const { formContext, onChange, formData, rawErrors, idSchema } = props;
  const team = teamOf(formContext);
  const api = useByoApi();
  const { access, error, reload } = useAccess(team);
  const [replacing, setReplacing] = useState(false);
  const gitops = access?.gitops;
  const value = gitops && gitops.access !== 'missing' ? gitops.url : undefined;

  useEffect(() => {
    if (formData !== value) onChange(value);
  }, [formData, value, onChange]);

  const showLogin = gitops && (gitops.access === 'missing' || replacing);
  return (
    <FormControl fullWidth error={!!rawErrors?.length}>
      <Typography variant="subtitle1">Your team's GitOps repository</Typography>
      {!access && !error && <LinearProgress />}
      {error && (
        <Typography color="error" role="alert">
          {error}
        </Typography>
      )}
      {gitops && (
        <>
          <Typography variant="body2">
            Anchorlane opens a {REQUEST[gitops.host]} in{' '}
            <Link href={gitops.url} target="_blank" rel="noopener noreferrer">
              {gitops.url}
            </Link>
            . Nothing runs until your team merges it.
          </Typography>
          {gitops.access === 'app' && (
            <Typography variant="body2" color="textSecondary">
              The Anchorlane GitHub App has access. No token is needed.
            </Typography>
          )}
          {gitops.access === 'token' && !replacing && (
            <Box display="flex" alignItems="center" gridGap={8}>
              <Typography variant="body2" color="textSecondary">
                A token is stored.
              </Typography>
              <Button size="small" onClick={() => setReplacing(true)}>
                Replace it
              </Button>
            </Box>
          )}
          {showLogin && (
            <LoginForm
              id={idSchema?.$id ?? 'gitops'}
              hint={TOKEN_HINT[gitops.host]}
              usernameHint={USERNAME_HINT[gitops.host]}
              fixedUsername={FIXED_USERNAME[gitops.host]}
              onSave={async (username, token) => {
                await api.saveGitopsLogin(team!, username, token);
                setReplacing(false);
                await reload();
              }}
              onCancel={replacing ? () => setReplacing(false) : undefined}
            />
          )}
        </>
      )}
    </FormControl>
  );
}
