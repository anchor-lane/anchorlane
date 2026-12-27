import { FieldExtensionComponentProps } from '@backstage/plugin-scaffolder-react';
import { envSecretName, parseDotenv } from '@internal/plugin-anchor-byo-common';
import {
  Box,
  Button,
  Checkbox,
  FormControl,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@material-ui/core';
import { ChangeEvent, useEffect, useState } from 'react';
import { Env, messageOf, useByoApi } from './api';
import { EnvRow, EnvValue, leftOut, toRows, toValue } from './envState';
import { appOf, teamOf } from './useAccess';

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Reads a .env file in the browser. Secret settings go to the secrets endpoint, not to the form. */
export function EnvField(
  props: FieldExtensionComponentProps<
    EnvValue,
    { env?: Env; update?: boolean }
  >,
) {
  const { formContext, formData, onChange, rawErrors, idSchema, uiSchema } =
    props;
  const id = idSchema?.$id ?? 'env';
  const options = uiSchema?.['ui:options'];
  const env: Env = options?.env ?? formContext?.formData?.env ?? 'dev';
  /** The app exists: what is entered is added, and the other settings stay. */
  const update = options?.update ?? false;
  const team = teamOf(formContext);
  const app = appOf(formContext);
  const target = team && app ? `${team}/${app}/${env}` : undefined;
  const api = useByoApi();

  const [text, setText] = useState('');
  const [rows, setRows] = useState<EnvRow[]>();
  const [notes, setNotes] = useState<string[]>([]);
  const [exists, setExists] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  // The app or team was changed on the first page after its secrets were stored.
  const storedFor = formData?.storedFor;
  const moved = !!storedFor && storedFor !== target;
  useEffect(() => {
    if (moved) onChange(undefined);
  }, [moved, onChange]);

  const change = (value: string) => {
    setText(value);
    onChange(
      value.trim() ? { plain: {}, secretKeys: [], unread: true } : undefined,
    );
  };
  const read = () => {
    const { entries, errors } = parseDotenv(text);
    const next = toRows(entries);
    const skipped = leftOut(entries);
    setNotes([
      ...errors.map(e => `Line ${e.line} was left out: ${e.message}.`),
      ...(skipped.length > 0
        ? [`Left out, because Anchorlane sets it: ${skipped.join(', ')}.`]
        : []),
    ]);
    if (next.length === 0) return;
    setRows(next);
    setText('');
    setExists(false);
    onChange(toValue(next));
  };
  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 256 * 1024) {
      setNotes(['This file is too large for a .env file.']);
      return;
    }
    change(await file.text());
  };
  const toggle = (key: string) => {
    const next = rows!.map(r =>
      r.key === key ? { ...r, secret: !r.secret } : r,
    );
    setRows(next);
    onChange(toValue(next));
  };
  const reset = () => {
    setRows(undefined);
    setNotes([]);
    setError(undefined);
    onChange(undefined);
  };
  const secrets = rows?.filter(r => r.secret) ?? [];
  /** Its settings end up in the bundle, where everyone can read them. */
  const frontend = formContext?.formData?.kind === 'frontend';
  const store = async (replace: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      const name = envSecretName(app!);
      if (!update && !replace && (await api.secretExists(team!, name, env))) {
        setExists(true);
        return;
      }
      await api.saveSecret(
        team!,
        name,
        env,
        Object.fromEntries(secrets.map(r => [r.key, r.value])),
        update,
      );
      setExists(false);
      onChange(toValue(rows!, target));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const stored = !!storedFor && !moved;
  const kept =
    !rows && formData && !formData.unread
      ? Object.keys(formData.plain ?? {}).length +
        (formData.secretKeys?.length ?? 0)
      : 0;

  return (
    <FormControl fullWidth error={!!rawErrors?.length}>
      <Typography variant="subtitle1">
        {props.schema.title ?? 'Settings'}
      </Typography>
      <Typography variant="body2" color="textSecondary">
        {props.schema.description}
      </Typography>

      {kept > 0 && (
        <Box display="flex" alignItems="center" gridGap={8}>
          <Typography variant="body2">
            {count(kept, 'setting')} entered
            {stored ? ', secrets stored' : ''}.
          </Typography>
          <Button size="small" onClick={reset}>
            Enter again
          </Button>
        </Box>
      )}

      {!rows && kept === 0 && (
        <>
          <TextField
            id={`${id}-text`}
            label={
              update
                ? 'Settings to add or change, as in a .env file'
                : 'Contents of the .env file'
            }
            placeholder={'LOG_LEVEL=info\nDB_PASSWORD=…'}
            value={text}
            onChange={e => change(e.target.value)}
            multiline
            minRows={5}
            maxRows={16}
            margin="normal"
            variant="outlined"
            fullWidth
            inputProps={{
              spellCheck: false,
              autoComplete: 'off',
              style: { fontFamily: 'monospace' },
            }}
          />
          <Box display="flex" gridGap={8}>
            <Button
              variant="outlined"
              color="primary"
              disabled={!text.trim()}
              onClick={read}
            >
              Read settings
            </Button>
            <Button component="label">
              Choose a file
              <input
                type="file"
                hidden
                aria-label="Choose a .env file"
                onChange={upload}
              />
            </Button>
          </Box>
        </>
      )}

      {notes.map(note => (
        <Typography key={note} variant="body2" color="textSecondary">
          {note}
        </Typography>
      ))}

      {rows && (
        <>
          <Table size="small" aria-label="Settings">
            <TableHead>
              <TableRow>
                <TableCell>Name</TableCell>
                <TableCell>Value</TableCell>
                <TableCell>Secret</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map(row => (
                <TableRow key={row.key}>
                  <TableCell>{row.key}</TableCell>
                  <TableCell style={{ wordBreak: 'break-all' }}>
                    {row.secret ? '••••••' : row.value}
                  </TableCell>
                  <TableCell padding="none">
                    <Checkbox
                      color="primary"
                      checked={row.secret}
                      disabled={row.locked || busy}
                      onChange={() => toggle(row.key)}
                      inputProps={{ 'aria-label': `${row.key} is a secret` }}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Typography variant="body2" color="textSecondary">
            {frontend
              ? 'These become part of the frontend, where everyone can read them.'
              : 'Settings that are not secret are written to your GitOps repository, where everyone with access can read them.'}
          </Typography>
          {frontend && secrets.length > 0 && (
            <Typography variant="body2" color="error" role="alert">
              A frontend cannot keep a secret. Start over without{' '}
              {secrets.map(r => r.key).join(', ')}.
            </Typography>
          )}
          {error && (
            <Typography variant="body2" color="error" role="alert">
              {error}
            </Typography>
          )}
          {exists && (
            <Typography variant="body2" color="error" role="alert">
              {app} already has stored secrets in {env}. If the app is running,
              it uses the new ones after its next start.
            </Typography>
          )}
          {!target && secrets.length > 0 && (
            <Typography variant="body2" color="error">
              Enter the name and the team on the first page.
            </Typography>
          )}
          <Box mt={1} display="flex" alignItems="center" gridGap={8}>
            {secrets.length > 0 && !stored && !frontend && (
              <Button
                variant="contained"
                color="primary"
                disabled={busy || !target}
                onClick={() => store(exists)}
              >
                {exists
                  ? 'Replace all of them'
                  : `Store ${count(secrets.length, 'secret')}`}
              </Button>
            )}
            {stored && (
              <Typography variant="body2" role="status">
                {count(secrets.length, 'secret')} stored for {env}.
              </Typography>
            )}
            <Button onClick={reset}>Start over</Button>
          </Box>
        </>
      )}
    </FormControl>
  );
}
