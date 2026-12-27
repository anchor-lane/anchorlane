import {
  Content,
  ContentHeader,
  EmptyState,
  Progress,
  ResponseErrorPanel,
} from '@backstage/core-components';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import { useEntity } from '@backstage/plugin-catalog-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Link,
  Paper,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  Typography,
} from '@material-ui/core';
import { useCallback, useEffect, useState } from 'react';
import { messageOf } from './api';

export interface Build {
  id: string;
  commit: string;
  branch: string;
  trigger: 'push' | 'manual';
  requestedBy?: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  step?: string;
  message?: string;
  tag?: string;
  deploy?: 'committed' | 'proposed' | 'skipped';
  deployNote?: string;
  createdAt: string;
  finishedAt?: string;
}
interface Overview {
  source?: { repo: string; branch: string; folder: string };
  image?: string;
  problem?: string;
  builds: Build[];
}

const STEPS = ['clone', 'build', 'scan', 'sbom', 'push', 'sign'];
/** What a failed step means, in words. */
const FAILED: Record<string, string> = {
  clone: 'The source could not be read',
  build: 'The build failed',
  scan: 'The image has a critical vulnerability that has a fix, or could not be scanned',
  sbom: 'The list of packages could not be made',
  push: 'The image could not be pushed',
  sign: 'The image could not be signed',
};
const RUNNING: Record<string, string> = {
  clone: 'Reading the source',
  build: 'Building the image',
  scan: 'Scanning for vulnerabilities',
  sbom: 'Listing the packages',
  push: 'Pushing the image',
  sign: 'Signing the image',
};

export function describeBuild(build: Build): string {
  switch (build.status) {
    case 'queued':
      return 'Waiting for its turn';
    case 'running':
      return RUNNING[build.step ?? ''] ?? 'Running';
    case 'failed':
      return FAILED[build.step ?? ''] ?? build.message ?? 'Failed';
    default:
      switch (build.deploy) {
        case 'committed':
          return 'Deployed to dev';
        case 'proposed':
          return 'Built. Merge its pull request to deploy it';
        case 'skipped':
          return `Built, not deployed. ${build.deployNote ?? ''}`.trim();
        default:
          return build.deployNote ?? 'Built. It is deployed next';
      }
  }
}

export function duration(build: Build, now = Date.now()): string {
  const end = build.finishedAt ? Date.parse(build.finishedAt) : now;
  const s = Math.max(0, Math.round((end - Date.parse(build.createdAt)) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

const active = (b: Build) =>
  b.status === 'queued' ||
  b.status === 'running' ||
  (b.status === 'succeeded' && !b.deploy);

function useBuilds(team: string, app: string) {
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  return useCallback(
    async (path = '', method = 'GET') => {
      const base = await discovery.getBaseUrl('anchor-builds');
      const response = await fetch(
        `${base}/${encodeURIComponent(team)}/${encodeURIComponent(app)}${path}`,
        { method },
      );
      const answer = await response.json().catch(() => undefined);
      if (!response.ok) {
        throw new Error(
          answer?.error?.message ?? `The portal answered ${response.status}`,
        );
      }
      return answer;
    },
    [discovery, fetch, team, app],
  );
}

function LogDialog(props: {
  build: Build;
  call: ReturnType<typeof useBuilds>;
  onClose: () => void;
}) {
  const { build, call, onClose } = props;
  const [step, setStep] = useState(
    STEPS.includes(build.step ?? '') ? build.step! : 'build',
  );
  const [log, setLog] = useState<string | null>();
  useEffect(() => {
    let current = true;
    setLog(undefined);
    call(`/builds/${encodeURIComponent(build.id)}/log?step=${step}`).then(
      answer => current && setLog(answer.log),
      e => current && setLog(messageOf(e)),
    );
    return () => {
      current = false;
    };
  }, [build.id, call, step]);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="lg">
      <DialogTitle>Log of {build.commit.slice(0, 12)}</DialogTitle>
      <Tabs
        value={step}
        onChange={(_, next) => setStep(next)}
        aria-label="Steps of the build"
      >
        {STEPS.map(name => (
          <Tab key={name} value={name} label={name} />
        ))}
      </Tabs>
      <DialogContent>
        {log === undefined && <Progress />}
        {log === null && (
          <Typography>
            There is no log. The step did not run, or the build is older than 3
            days.
          </Typography>
        )}
        {log && (
          <pre
            style={{
              fontSize: 13,
              margin: 0,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {log}
          </pre>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Builds of an app that Anchorlane builds from its repository (ADR 0030). */
export function BuildsContent() {
  const { entity } = useEntity();
  const { name, namespace = 'default' } = entity.metadata;
  const call = useBuilds(namespace, name);
  const [data, setData] = useState<Overview>();
  const [error, setError] = useState<Error>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<Build>();

  const load = useCallback(async () => {
    try {
      setData(await call());
      setError(undefined);
    } catch (e) {
      setError(e as Error);
    }
  }, [call]);
  const running = !!data?.builds.some(active);
  useEffect(() => {
    void load();
    const timer = setInterval(load, running ? 5_000 : 30_000);
    return () => clearInterval(timer);
  }, [load, running]);

  const buildNow = async () => {
    setBusy(true);
    setNotice(undefined);
    try {
      await call('/builds', 'POST');
      await load();
    } catch (e) {
      setNotice(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  if (error && !data) return <ResponseErrorPanel error={error} />;
  if (!data) return <Progress />;
  const { source, image, problem, builds } = data;
  const web = source?.repo.replace(/\.git$/, '');
  return (
    <Content>
      <ContentHeader title="Builds">
        <Button
          variant="contained"
          color="primary"
          disabled={
            busy || !!problem || builds.some(b => !b.finishedAt && active(b))
          }
          onClick={buildNow}
        >
          Build now
        </Button>
      </ContentHeader>
      {source && (
        <Typography variant="body2" paragraph>
          Every new commit on <strong>{source.branch}</strong> of{' '}
          <Link href={web} target="_blank" rel="noopener noreferrer">
            {web}
          </Link>{' '}
          is built, scanned, signed and deployed to dev. Images go to {image}.
        </Typography>
      )}
      {problem && (
        <Typography color="error" role="alert" paragraph>
          Nothing is built, because build.yaml in the GitOps repository is
          wrong: {problem}
        </Typography>
      )}
      {notice && (
        <Typography color="error" role="alert" paragraph>
          {notice}
        </Typography>
      )}
      {builds.length === 0 ? (
        <EmptyState
          missing="content"
          title="No builds yet"
          description="The first one starts within two minutes."
        />
      ) : (
        <TableContainer component={Paper}>
          <Table size="small" aria-label="Builds">
            <TableHead>
              <TableRow>
                <TableCell>Commit</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Started</TableCell>
                <TableCell>Took</TableCell>
                <TableCell>By</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {builds.map(build => (
                <TableRow key={build.id}>
                  <TableCell>
                    <code>{build.commit.slice(0, 12)}</code>
                  </TableCell>
                  <TableCell>
                    <Typography
                      variant="body2"
                      color={build.status === 'failed' ? 'error' : 'initial'}
                    >
                      {describeBuild(build)}
                    </Typography>
                    {build.deploy === 'proposed' &&
                      /^https:\/\//.test(build.deployNote ?? '') && (
                        <Link
                          href={build.deployNote}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Pull request
                        </Link>
                      )}
                  </TableCell>
                  <TableCell>
                    {new Date(build.createdAt).toLocaleString()}
                  </TableCell>
                  <TableCell>{duration(build)}</TableCell>
                  <TableCell>
                    {build.trigger === 'manual'
                      ? build.requestedBy?.split('/').pop() ?? 'a person'
                      : 'new commit'}
                  </TableCell>
                  <TableCell align="right">
                    <Button size="small" onClick={() => setShown(build)}>
                      Log
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {shown && (
        <LogDialog
          build={shown}
          call={call}
          onClose={() => setShown(undefined)}
        />
      )}
    </Content>
  );
}
