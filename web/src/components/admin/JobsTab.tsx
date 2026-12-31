import { useState } from 'react';
import { api } from '../../api/client';
import { useQuery } from '../../lib/query';
import { Badge, Section, SettingRow, type Status } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { useWebSocket } from '../../hooks/useWebSocket';
import { toastError } from '../../lib/toast';
import { formatDate, formatTime, useTimezone } from '../../lib/timezone';

interface BatchRun {
  id: string;
  jobName: string;
  status: 'running' | 'success' | 'error';
  result: string;
  errorMessage: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
}

const JOB_LABELS: Record<string, string> = {
  daily_briefing: 'Summary of the day',
};

const STATUS: Record<BatchRun['status'], [Status, string]> = {
  running: ['off', 'Running'], success: ['on', 'Done'], error: ['error', 'Error'],
};

export function JobsTab() {
  const { data: runs, error, refetch } = useQuery<BatchRun[]>('/api/batch/runs', () => api.get('/api/batch/runs'));
  const [starting, setStarting] = useState(false);
  const timezone = useTimezone();

  useWebSocket((msg) => { if (msg.type === 'batch_run_complete') refetch(); });

  const start = async () => {
    setStarting(true);
    try {
      await api.post('/api/batch/trigger/briefing', {});
      setTimeout(refetch, 1000);
    } catch (err) {
      toastError(err, 'Could not start the summary.');
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <Section title="Jobs" intro="Work Horizon does by itself.">
        <SettingRow title={JOB_LABELS.daily_briefing} about="Writes the family summary on Home from the calendar, the weather and the kids’ cash. Every morning, afternoon, evening and night, checked every hour.">
          <button type="button" className="hz-button" disabled={starting} onClick={() => void start()}>{starting ? 'Starting…' : 'Run now'}</button>
        </SettingRow>
      </Section>
      <Section title="History">
        {error && <LoadError what="the history" onRetry={refetch} shown={Boolean(runs)} />}
        {!runs && !error && <LoadingRows label="Loading the history" />}
        {runs?.length === 0 && <p className="py-3 text-ink-muted">Nothing has run yet. The next summary is written within an hour.</p>}
        <div className="hz-rows">
          {runs?.map((run) => <Run key={run.id} run={run} timezone={timezone} />)}
        </div>
      </Section>
    </>
  );
}

function Run({ run, timezone }: { run: BatchRun; timezone: string }) {
  const [status, label] = STATUS[run.status];
  const when = `${formatDate(run.startedAt, timezone, { month: 'short', day: 'numeric' })} ${formatTime(run.startedAt, timezone)}`;
  const details = run.status === 'error' ? run.errorMessage : run.status === 'success' ? run.result : '';
  return (
    <div className="pb-2">
      <SettingRow title={JOB_LABELS[run.jobName] || run.jobName} badge={<Badge status={status}>{label}</Badge>} about={`${when}${run.durationMs > 0 ? ` · ${formatDuration(run.durationMs)}` : ''}`} />
      {details && (
        <details className="hz-details">
          <summary>Details</summary>
          {run.status === 'error' ? <p className="text-negative [overflow-wrap:anywhere]">{details}</p> : <ResultPreview result={details} />}
        </details>
      )}
    </div>
  );
}

interface BriefingResult { summary: string; highlights?: string[] }

function readBriefing(result: string): BriefingResult | null {
  try {
    const data = JSON.parse(result) as Partial<BriefingResult> | null;
    return data?.summary ? data as BriefingResult : null;
  } catch {
    return null;
  }
}

function ResultPreview({ result }: { result: string }) {
  const briefing = readBriefing(result);
  if (!briefing) return <p className="truncate text-sm text-ink-muted">{result}</p>;
  return (
    <div className="space-y-2">
      <p className="text-sm text-ink">{briefing.summary}</p>
      {!!briefing.highlights?.length && (
        <ul className="space-y-0.5 text-xs text-ink-muted">
          {briefing.highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}
        </ul>
      )}
    </div>
  );
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainSeconds = seconds % 60;
  return `${minutes}m ${remainSeconds}s`;
}
