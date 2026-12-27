import { FieldExtensionComponentProps } from '@backstage/plugin-scaffolder-react';
import {
  Box,
  Button,
  FormControl,
  MenuItem,
  TextField,
  Typography,
} from '@material-ui/core';
import { useEffect, useState } from 'react';
import { messageOf, SourceAccess, useByoApi } from './api';
import { LoginForm } from './LoginForm';
import { cleanSource, sourceProblem } from './SourceField';
import { teamOf } from './useAccess';

export interface BuildSource {
  repo: string;
  branch: string;
  folder: string;
}

const FOLDER =
  /^(\.|(?!.*(^|\/)\.{1,2}(\/|$))[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*)$/;

/** The repository, branch and folder that Anchorlane builds, and a login if it is private. */
export function BuildSourceField(
  props: FieldExtensionComponentProps<BuildSource>,
) {
  const { formContext, formData, onChange, rawErrors, idSchema } = props;
  const id = idSchema?.$id ?? 'source';
  const team = teamOf(formContext);
  const api = useByoApi();
  const [url, setUrl] = useState(formData?.repo ?? '');
  const [source, setSource] = useState<SourceAccess>();
  const [branch, setBranch] = useState(formData?.branch);
  const [folder, setFolder] = useState(formData?.folder ?? '.');
  const [busy, setBusy] = useState(false);
  /** Until then the form keeps what was entered before. */
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string>();

  const check = async (address = url) => {
    setBusy(true);
    setError(undefined);
    try {
      const found = await api.source(team!, address);
      setSource(found);
      setUrl(found.url);
      setBranch(old =>
        old && found.branches.includes(old) ? old : found.defaultBranch,
      );
    } catch (e) {
      setSource(undefined);
      setError(messageOf(e));
    } finally {
      setTouched(true);
      setBusy(false);
    }
  };
  // The user comes back to this page.
  useEffect(() => {
    if (team && formData?.repo) void check(formData.repo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [team]);

  const readable = !!source && source.login !== 'missing';
  const folderOk = FOLDER.test(folder);
  const repo = readable && branch && folderOk ? source.url : undefined;
  useEffect(() => {
    if (busy || !touched) return;
    const next = repo && branch ? { repo, branch, folder } : undefined;
    if (JSON.stringify(next) !== JSON.stringify(formData)) onChange(next);
  }, [busy, touched, repo, branch, folder, formData, onChange]);

  const address = cleanSource(url);
  const problem = url ? sourceProblem(address) : undefined;
  return (
    <FormControl fullWidth error={!!rawErrors?.length}>
      <Typography variant="subtitle1">Source repository</Typography>
      <Box display="flex" alignItems="flex-start" gridGap={8}>
        <TextField
          id={`${id}-repo`}
          label="Address"
          value={url}
          onChange={e => {
            setUrl(cleanSource(e.target.value));
            setSource(undefined);
            setError(undefined);
            setTouched(true);
          }}
          onKeyDown={e => {
            if (e.key !== 'Enter') return;
            e.preventDefault(); // it would send the page
            if (address && !problem) void check(address);
          }}
          error={!!problem || !!error}
          helperText={
            problem ??
            error ??
            'Anchorlane builds every new commit. It never writes to this repository.'
          }
          margin="dense"
          fullWidth
        />
        <Box mt={2}>
          <Button
            variant="outlined"
            color="primary"
            disabled={!team || !address || !!problem || busy}
            onClick={() => check(address)}
          >
            {busy ? 'Checking…' : 'Check'}
          </Button>
        </Box>
      </Box>
      {!team && (
        <Typography variant="body2" color="error">
          Choose the team on the first page.
        </Typography>
      )}
      {source?.login === 'missing' && (
        <>
          {source.problem && (
            <Typography variant="body2" color="error" role="alert">
              {source.problem}
            </Typography>
          )}
          <LoginForm
            id={`${id}-login`}
            hint="This repository is private, or it does not exist. If it is private, enter a token that can only read it."
            usernameHint={
              /^https:\/\/bitbucket\.org\//.test(source.url)
                ? 'For a Bitbucket repository token: x-token-auth.'
                : 'For GitLab, any name works. For GitHub, your name.'
            }
            onSave={async (username, token) => {
              await api.saveSourceLogin(team!, source.url, username, token);
              await check(source.url);
            }}
          />
        </>
      )}
      {readable && (
        <>
          <Typography variant="body2" role="status">
            {source.login === 'stored'
              ? 'The stored login can read it.'
              : 'It is public: no login is needed.'}
          </Typography>
          <TextField
            id={`${id}-branch`}
            select
            label="Branch"
            value={branch ?? ''}
            onChange={e => setBranch(e.target.value)}
            helperText="Every new commit on this branch is built and deployed to dev."
            margin="normal"
            fullWidth
          >
            {source.branches.map(name => (
              <MenuItem key={name} value={name}>
                {name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            id={`${id}-folder`}
            label="Folder"
            value={folder}
            onChange={e => setFolder(e.target.value.trim())}
            error={!folderOk}
            helperText={
              folderOk
                ? 'Where the app is in the repository. "." is the top.'
                : 'Enter a folder such as apps/web, without a slash at the start or end.'
            }
            margin="normal"
            fullWidth
          />
        </>
      )}
    </FormControl>
  );
}
