import { Box, Button, TextField, Typography } from '@material-ui/core';
import { KeyboardEvent, useState } from 'react';
import { messageOf } from './api';

/** Username and token. They are sent once and never become part of the form's data. */
export function LoginForm(props: {
  id: string;
  hint: string;
  usernameHint?: string;
  /** Set when the host has one username for every token: it is not asked for. */
  fixedUsername?: string;
  onSave: (username: string, token: string) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [username, setUsername] = useState(props.fixedUsername ?? '');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ready = username.trim() !== '' && token.trim() !== '' && !busy;

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setError(undefined);
    try {
      await props.onSave(username.trim(), token.trim());
      setToken('');
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  // Enter would send the page of the form around it.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || (e.target as HTMLElement).tagName !== 'INPUT') {
      return;
    }
    e.preventDefault();
    void save();
  };

  return (
    <Box onKeyDown={onKeyDown} mt={1}>
      <Typography variant="body2" color="textSecondary">
        {props.hint}
      </Typography>
      {!props.fixedUsername && (
        <TextField
          id={`${props.id}-username`}
          label="Username"
          helperText={props.usernameHint}
          value={username}
          onChange={e => setUsername(e.target.value)}
          margin="dense"
          fullWidth
          inputProps={{ autoComplete: 'off' }}
        />
      )}
      <TextField
        id={`${props.id}-token`}
        label="Token"
        type="password"
        value={token}
        onChange={e => setToken(e.target.value)}
        margin="dense"
        fullWidth
        inputProps={{ autoComplete: 'new-password' }}
      />
      {error && (
        <Typography variant="body2" color="error" role="alert">
          {error}
        </Typography>
      )}
      <Box mt={1} display="flex" gridGap={8}>
        <Button
          variant="outlined"
          color="primary"
          disabled={!ready}
          onClick={save}
        >
          {busy ? 'Saving…' : 'Save login'}
        </Button>
        {props.onCancel && <Button onClick={props.onCancel}>Cancel</Button>}
      </Box>
    </Box>
  );
}
