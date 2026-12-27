import { FieldExtensionComponentProps } from '@backstage/plugin-scaffolder-react';
import { TextField } from '@material-ui/core';

/**
 * Turns the address that a Git host gives to copy into one that works as a link. Bitbucket puts the
 * username in it, and people paste addresses with a token: the login is dropped in the browser, so
 * the form never holds it. SSH addresses become https.
 */
export function cleanSource(text: string): string {
  const address = text.trim();
  const ssh =
    /^(?:ssh:\/\/)?[^@\s/:]+@([^:/\s]+)(?::\d+(?=\/))?[:/]\/?(.+)$/.exec(
      address,
    );
  if (ssh) {
    // Bitbucket and GitHub also answer SSH under a name of its own.
    const host = ssh[1].replace(
      /^(alt)?ssh\.(?=(bitbucket\.org|github\.com)$)/,
      '',
    );
    return `https://${host}/${ssh[2]}`;
  }
  return address.replace(/^https:\/\/[^/\s]*@/i, 'https://');
}

/** Why the address cannot be used. */
export const sourceProblem = (address: string | undefined) =>
  !address || /^https:\/\/[^@\s/]+\/[^@\s]+$/i.test(address)
    ? undefined
    : 'Enter the address of the repository, such as https://bitbucket.org/acme/users';

/** Address of the source repository. Only shown as a link. */
export function SourceField(props: FieldExtensionComponentProps<string>) {
  const { formData, onChange, rawErrors, idSchema, schema } = props;
  return (
    <TextField
      id={idSchema?.$id}
      label={schema.title}
      helperText={schema.description}
      value={formData ?? ''}
      onChange={e => onChange(cleanSource(e.target.value) || undefined)}
      error={!!rawErrors?.length}
      margin="normal"
      fullWidth
    />
  );
}
