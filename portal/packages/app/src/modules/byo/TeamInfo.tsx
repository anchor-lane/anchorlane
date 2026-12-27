import { FieldExtensionComponentProps } from '@backstage/plugin-scaffolder-react';
import {
  LinearProgress,
  Table,
  TableBody,
  TableCell,
  TableRow,
  Typography,
} from '@material-ui/core';
import { teamOf, useAccess } from './useAccess';

/** Shows the settings of the chosen team, above the fields that change them. */
export function TeamInfo(props: FieldExtensionComponentProps<string>) {
  const team = teamOf(props.formContext);
  const { access, error } = useAccess(team);
  if (error) {
    return (
      <Typography color="error" role="alert">
        {error}
      </Typography>
    );
  }
  if (!access) return <LinearProgress />;
  const rows: [string, string[]][] = [
    ['Members', access.team?.members ?? []],
    ['Code may come from', access.team?.sources ?? []],
    ['Settings of its apps are in', [access.gitops.url]],
    ['Images may come from', access.registries.map(r => r.registry)],
  ];
  return (
    <>
      <Typography variant="subtitle1">Team {team} today</Typography>
      <Table size="small" aria-label="Settings of the team">
        <TableBody>
          {rows.map(([label, values]) => (
            <TableRow key={label}>
              <TableCell>{label}</TableCell>
              <TableCell style={{ wordBreak: 'break-all' }}>
                {values.length === 0
                  ? 'none'
                  : values.map(value => <div key={value}>{value}</div>)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
