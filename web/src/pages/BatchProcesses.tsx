import { useEffect, useState, useCallback } from 'react';
import { api } from '../api/client';
import { useWebSocket } from '../hooks/useWebSocket';
import { toastError } from '../lib/toast';
import { formatDate, formatTime, useTimezone } from '../lib/timezone';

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
  daily_briefing: 'Daily AI Briefing',
};

const STATUS_STYLES: Record<string, string> = {
  running: 'bg-warning/20 text-warning',
  success: 'bg-positive/20 text-positive',
  error: 'bg-negative/20 text-negative',
};

export function BatchProcesses() {
  const [runs, setRuns] = useState<BatchRun[]>([]);
  const [triggering, setTriggering] = useState(false);
  const timezone = useTimezone();

  const load = useCallback(() => {
    api.get<BatchRun[]>('/api/batch/runs').then(setRuns).catch((error) => toastError(error, 'Could not load the run history.'));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useWebSocket(
    useCallback(
      (msg: { type: string }) => {
        if (msg.type === 'batch_run_complete') load();
      },
      [load]
    )
  );

  const triggerBriefing = async () => {
    setTriggering(true);
    try {
      await api.post('/api/batch/trigger/briefing', {});
      setTimeout(load, 1000);
    } catch (error) {
      toastError(error, 'Could not start the briefing.');
    } finally {
      setTriggering(false);
    }
  };


  return (
    <div className="space-y-4 p-[var(--page-gutter)]">
      <header className="horizon-page-header flex items-center justify-between pt-2">
        <div>
          <h1 className="text-3xl font-bold text-ink">Background jobs</h1>
          <p className="text-ink-muted text-sm">Work Horizon does by itself</p>
        </div>
        <button
          onClick={triggerBriefing}
          disabled={triggering}
          className="bg-brand-strong text-white px-4 py-2 rounded-xl font-medium min-h-[44px] active:scale-95 transition-transform disabled:opacity-50"
        >
          {triggering ? 'Starting...' : 'Run Briefing Now'}
        </button>
      </header>

      {/* Scheduled jobs */}
      <div className="bg-panel rounded-2xl p-5">
        <h2 className="text-lg font-semibold text-ink mb-3">Scheduled Jobs</h2>
        <div className="bg-panel-raised rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-ink font-medium">Daily AI Briefing</p>
            <p className="text-ink-muted text-sm">
              Writes the family summary on Home from the calendar, the weather and the kids’ cash
            </p>
          </div>
          <div className="text-right">
            <p className="text-ink-muted text-sm">Morning, afternoon, evening and night</p>
            <p className="text-ink-muted text-xs">Checked every hour</p>
          </div>
        </div>
      </div>

      {/* Run history */}
      <div className="bg-panel rounded-2xl p-5">
        <h2 className="text-lg font-semibold text-ink mb-3">Run History</h2>
        {runs.length === 0 ? (
          <p className="text-ink-muted text-sm text-center py-8">
            Nothing has run yet. The next briefing is written within an hour, or start one above.
          </p>
        ) : (
          <div className="space-y-2">
            {runs.map((run) => (
              <RunCard key={run.id} run={run} timezone={timezone} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function RunCard({ run, timezone }: { run: BatchRun; timezone: string }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <button
      onClick={() => setExpanded(!expanded)}
      className="w-full text-left bg-panel-raised rounded-xl p-4 active:scale-[0.99] transition-transform"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span
            className={`text-xs font-medium px-2 py-0.5 rounded-full ${STATUS_STYLES[run.status] || ''}`}
          >
            {run.status}
          </span>
          <span className="text-ink font-medium">
            {JOB_LABELS[run.jobName] || run.jobName}
          </span>
        </div>
        <div className="text-right">
          <p className="text-ink-muted text-sm">
            {formatDate(run.startedAt, timezone, {
              month: 'short',
              day: 'numeric',
            })}{' '}
            {formatTime(run.startedAt, timezone)}
          </p>
          {run.durationMs > 0 && (
            <p className="text-ink-muted text-xs">{formatDuration(run.durationMs)}</p>
          )}
        </div>
      </div>

      {expanded && (
        <div className="mt-3 pt-3 border-t border-panel-hover">
          {run.status === 'error' && run.errorMessage && (
            <p className="text-negative text-sm mb-2">{run.errorMessage}</p>
          )}
          {run.status === 'success' && run.result && <ResultPreview result={run.result} />}
        </div>
      )}
    </button>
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
