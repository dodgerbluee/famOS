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
import { toast, toastError } from '../../lib/toast';
import { formatDate, useTimezone } from '../../lib/timezone';

/** Reports that people sent from the screensaver, for an adult to review. */
export function ReportedPhotos() {
  const [reports, setReports] = useState<PendingPhotoReport[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const timezone = useTimezone();

  useEffect(() => {
    let current = true;
    api.get<PendingPhotoReport[]>(photoReportsPath)
      .then((list) => {
        if (current) setReports(list);
      })
      .catch(() => {
        if (current) setLoadFailed(true);
      });
    return () => { current = false; };
  }, []);

  const resolve = async (report: PendingPhotoReport, path: string, confirmText: string, confirmAction: string) => {
    if (busyId) return;
    if (confirmText && !(await askConfirm(confirmText, confirmAction))) return;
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

  if (loadFailed) return <p className="text-ink-muted text-sm">Could not load the reported photos.</p>;
  if (!reports) return <p className="text-ink-muted text-sm">Loading…</p>;

  return (
    <div className="space-y-4">
      <p className="text-ink-muted text-sm">
        Photos reported from the screensaver. Ignore one to keep it in the album; remove it to take
        it out of the album in Immich. The photo stays in the Immich library either way.
      </p>

      {reports.length === 0 && (
        <p className="text-ink-muted text-sm text-center py-4">No reported photos</p>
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
                onClick={() => void resolve(report, reportIgnorePath(report.id), '', '')}
                className="border border-panel-raised text-ink-muted hover:text-ink text-xs font-medium px-3 py-1.5 rounded-lg min-h-[36px] disabled:opacity-50"
              >
                Ignore
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void resolve(
                  report,
                  reportRemovePath(report.id),
                  `Remove this photo from ${reportAlbumLabel(report)}? It stays in the Immich library.`,
                  'Remove',
                )}
                className="bg-negative/10 text-negative text-xs font-medium px-3 py-1.5 rounded-lg min-h-[36px] disabled:opacity-50"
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