import { FieldExtensionComponentProps } from '@backstage/plugin-scaffolder-react';
import {
  isMovingTag,
  parseImageName,
  TAG_PATTERN,
} from '@internal/plugin-anchor-byo-common';
import {
  Box,
  Button,
  Checkbox,
  FormControl,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  TextField,
  Typography,
} from '@material-ui/core';
import { useEffect, useState } from 'react';
import { useByoApi } from './api';
import { LoginForm } from './LoginForm';
import { teamOf, useAccess } from './useAccess';

export interface ImageValue {
  repository: string;
  tag: string;
  /** Set when the image is private. */
  registry?: string;
}

/** The image, from one of the team's registries, and the registry login if it is private. */
export function ImageField(props: FieldExtensionComponentProps<ImageValue>) {
  const { formContext, onChange, formData, rawErrors, idSchema } = props;
  const id = idSchema?.$id ?? 'image';
  const team = teamOf(formContext);
  const api = useByoApi();
  const { access, error, reload } = useAccess(team);
  const registries = access?.registries ?? [];

  const [picked, setPicked] = useState(
    () =>
      registries.find(r => formData?.repository?.startsWith(`${r.registry}/`))
        ?.registry,
  );
  const [path, setPath] = useState<string>();
  const [tag, setTag] = useState(formData?.tag ?? '');
  const [isPrivate, setPrivate] = useState(!!formData?.registry);
  const [replacing, setReplacing] = useState(false);

  // What was entered before, when the user comes back to this page.
  const before = registries.find(r =>
    formData?.repository?.startsWith(`${r.registry}/`),
  )?.registry;
  const registry =
    registries.find(r => r.registry === (picked ?? before)) ?? registries[0];
  const shownPath =
    path ??
    (before && formData ? formData.repository.slice(before.length + 1) : '');

  const repository = registry ? `${registry.registry}/${shownPath}` : '';
  const pathOk = shownPath === '' || !!parseImageName(repository);
  let tagError: string | undefined;
  if (tag && !TAG_PATTERN.test(tag)) tagError = 'This is not a valid version.';
  else if (isMovingTag(tag)) {
    tagError = `"${tag}" can change without a new version, so it would not be deployed again. Use a fixed version.`;
  }
  const complete =
    shownPath !== '' &&
    pathOk &&
    tag !== '' &&
    !tagError &&
    (!isPrivate || !!registry?.login);
  const loginFor = isPrivate ? registry?.registry : undefined;

  useEffect(() => {
    if (!access) return;
    const next = complete
      ? { repository, tag, ...(loginFor && { registry: loginFor }) }
      : undefined;
    if (JSON.stringify(next) !== JSON.stringify(formData)) onChange(next);
  }, [access, complete, repository, tag, loginFor, formData, onChange]);

  if (error) {
    return (
      <Typography color="error" role="alert">
        {error}
      </Typography>
    );
  }
  if (!access) return <LinearProgress />;
  if (!registry) {
    return (
      <Typography color="error" role="alert">
        Team {team} has no registry yet. Ask the platform team to add one under
        registries in teams/{team}.yaml.
      </Typography>
    );
  }
  return (
    <FormControl fullWidth error={!!rawErrors?.length}>
      <TextField
        id={`${id}-registry`}
        select
        label="Registry"
        value={registry.registry}
        onChange={e => setPicked(e.target.value)}
        helperText="Images may only come from your team's registries."
        margin="normal"
        fullWidth
      >
        {registries.map(r => (
          <MenuItem key={r.registry} value={r.registry}>
            {r.registry}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        id={`${id}-path`}
        label="Image"
        value={shownPath}
        onChange={e => setPath(e.target.value.trim())}
        error={!pathOk}
        helperText={
          pathOk
            ? `Its name in ${registry.registry}, without the version.`
            : 'Use lowercase letters, digits, ".", "_", "-" and "/", without the version.'
        }
        margin="normal"
        fullWidth
      />
      <TextField
        id={`${id}-tag`}
        label="Version"
        value={tag}
        onChange={e => setTag(e.target.value.trim())}
        error={!!tagError}
        helperText={tagError ?? 'The tag of the image, such as 1.4.2.'}
        margin="normal"
        fullWidth
      />
      <FormControlLabel
        control={
          <Checkbox
            color="primary"
            checked={isPrivate}
            onChange={e => setPrivate(e.target.checked)}
          />
        }
        label="The image is private"
      />
      {isPrivate && registry.login && !replacing && (
        <Box display="flex" alignItems="center" gridGap={8}>
          <Typography variant="body2" color="textSecondary">
            A login for {registry.registry} is stored.
          </Typography>
          <Button size="small" onClick={() => setReplacing(true)}>
            Replace it
          </Button>
        </Box>
      )}
      {isPrivate && (!registry.login || replacing) && (
        <LoginForm
          key={registry.registry}
          id={`${id}-login`}
          hint={`A login that can only read images from ${registry.registry}. It is stored in your team's namespaces.`}
          onSave={async (username, token) => {
            await api.saveRegistryLogin(
              team!,
              registry.registry,
              username,
              token,
            );
            setReplacing(false);
            await reload();
          }}
          onCancel={replacing ? () => setReplacing(false) : undefined}
        />
      )}
    </FormControl>
  );
}
