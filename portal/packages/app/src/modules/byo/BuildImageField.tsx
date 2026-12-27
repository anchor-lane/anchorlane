import { FieldExtensionComponentProps } from '@backstage/plugin-scaffolder-react';
import { parseImageName } from '@internal/plugin-anchor-byo-common';
import {
  Box,
  Button,
  FormControl,
  LinearProgress,
  MenuItem,
  TextField,
  Typography,
} from '@material-ui/core';
import { useEffect, useState } from 'react';
import { useByoApi } from './api';
import { LoginForm } from './LoginForm';
import { appOf, teamOf, useAccess } from './useAccess';

export interface BuildImage {
  image: string;
  registry: string;
}

/** Where Anchorlane pushes the images it builds, and the login for that. */
export function BuildImageField(
  props: FieldExtensionComponentProps<BuildImage>,
) {
  const { formContext, onChange, formData, rawErrors, idSchema } = props;
  const id = idSchema?.$id ?? 'target';
  const team = teamOf(formContext);
  const api = useByoApi();
  const { access, error, reload } = useAccess(team);
  const registries = access?.registries ?? [];
  const [picked, setPicked] = useState(formData?.registry);
  const [name, setName] = useState<string>();
  const [replacing, setReplacing] = useState(false);

  const registry = registries.find(r => r.registry === picked) ?? registries[0];
  const before =
    formData && registry && formData.registry === registry.registry
      ? formData.image.slice(registry.registry.length + 1)
      : undefined;
  const shown = name ?? before ?? appOf(formContext) ?? '';
  const image = registry ? `${registry.registry}/${shown}` : '';
  const ok = !!parseImageName(image);
  const target = registry?.push && ok ? registry.registry : undefined;
  useEffect(() => {
    if (!access) return;
    const next = target ? { image, registry: target } : undefined;
    if (JSON.stringify(next) !== JSON.stringify(formData)) onChange(next);
  }, [access, target, image, formData, onChange]);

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
      <Typography variant="subtitle1">Where the images go</Typography>
      <TextField
        id={`${id}-registry`}
        select
        label="Registry"
        value={registry.registry}
        onChange={e => {
          setPicked(e.target.value);
          setReplacing(false);
        }}
        helperText="Where Anchorlane stores the finished images. It can be another company than the one with your code. Your team chooses its registries under 'Change a team'."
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
        id={`${id}-name`}
        label="Image name"
        value={shown}
        onChange={e => setName(e.target.value.trim())}
        error={!ok}
        helperText={
          ok
            ? `Images are pushed to ${image}, one version per commit.`
            : 'Use lowercase letters, digits, ".", "_", "-" and "/".'
        }
        margin="normal"
        fullWidth
      />
      {registry.push && !replacing && (
        <Box display="flex" alignItems="center" gridGap={8}>
          <Typography variant="body2" color="textSecondary">
            A login that can push to {registry.registry} is stored.
          </Typography>
          <Button size="small" onClick={() => setReplacing(true)}>
            Replace it
          </Button>
        </Box>
      )}
      {(!registry.push || replacing) && (
        <LoginForm
          key={registry.registry}
          id={`${id}-login`}
          hint={`A login that can read and write images in ${registry.registry}, such as a GitLab deploy token with read_registry and write_registry. The build's own code never sees it.`}
          onSave={async (username, token) => {
            await api.saveRegistryLogin(
              team!,
              registry.registry,
              username,
              token,
              true,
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
