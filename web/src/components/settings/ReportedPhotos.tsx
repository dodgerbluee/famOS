import { useEffect, useState } from 'react';
import { ApiError, api, immichAssetUrl } from '../../api/client';
import { askConfirm } from '../../lib/confirm';
import {
  photoReportsPath,
  reportAlbumLabel,
  reportIgnorePath,
  reportRemovePath,
  reportResolvedFrom,
  type PendingPhotoReport,
} from '../../lib/photoReports';
import { LoadError, LoadingRows } from '../ui/States';
import { toast, toastError } from '../../lib/toast';
import { formatDate, useTimezone } from '../../lib/timezone';

/** Reports that people sent from the screensaver, for an adult to review. */
export function ReportedPhotos() {
  const [reports, setReports] = useState<PendingPhotoReport[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const timezone = useTimezone();

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    api.get<PendingPhotoReport[]>(photoReportsPath)
      .then((list) => {
        if (current) { setReports(list); setLoadFailed(false); }
      })
      .catch(() => {
        if (current) setLoadFailed(true);
      });
    return () => { current = false; };
  }, [attempt]);

  const resolve = async (report: PendingPhotoReport, path: string, ask = false) => {
    if (busyId) return;
    if (ask && !(await askConfirm(`Remove this photo from ${reportAlbumLabel(report)}?`, 'Remove from album', { message: 'It stays in the Immich library.' }))) return;
    setBusyId(report.id);
    try {
      await api.post(path, {});
      setReports((list) => reportResolvedFrom(list ?? [], report.id));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        // Another screen already resolved this report, so it leaves the list.
        setReports((list) => reportResolvedFrom(list ?? [], report.id));
        toast('That report was already resolved.', 'info');
      } else {
        toastError(error, 'Could not update the report.');
      }
    } finally {
      setBusyId(null);
    }
  };

  if (loadFailed) return <LoadError what="the reported photos" onRetry={() => setAttempt(attempt + 1)} />;
  if (!reports) return <LoadingRows label="Loading reported photos" />;

  return (
    <div className="space-y-4">
      {reports.length === 0 && (
        <p className="py-3 text-ink-muted">No reported photos.</p>
      )}

      {reports.map((report) => (
        <div key={report.id} className="bg-panel-hover rounded-xl p-4 flex gap-4 items-start">
          <div className="w-24 h-24 shrink-0 overflow-hidden rounded-lg bg-panel">
            {brokenImages[report.id] ? (
              <div className="flex h-full w-full items-center justify-center text-ink-muted text-xs text-center px-1">
                Photo unavailable
              </div>
            ) : (
              <img
                src={immichAssetUrl(report.assetId, report.sourceId, 'thumbnail')}
                alt={`Reported photo from ${report.sourceName || 'the album'}`}
                className="h-full w-full object-cover"
                loading="lazy"
                onError={() => setBrokenImages((broken) => ({ ...broken, [report.id]: true }))}
              />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-ink font-medium truncate">{report.sourceName || 'Immich Album'}</p>
            <p className="text-ink-muted text-xs mt-0.5">
              Reported {formatDate(new Date(report.reportedAt), timezone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              {report.photoCreatedAt && (
                <> · photo from {formatDate(new Date(report.photoCreatedAt), timezone, { year: 'numeric', month: 'long', day: 'numeric' })}</>
              )}
            </p>
            {(report.albumNames?.length ?? 0) > 0 && (
              <p className="text-ink-muted text-xs mt-0.5 truncate">In album: {report.albumNames?.join(', ')}</p>
            )}
            <div className="flex gap-2 mt-2 flex-wrap">
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void resolve(report, reportIgnorePath(report.id))}
                className="hz-button"
              >
                Ignore
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void resolve(report, reportRemovePath(report.id), true)}
                className="hz-button hz-button--ghost text-negative"
              >
                Remove from album
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}