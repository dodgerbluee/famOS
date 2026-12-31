/** Request paths and state rules for screensaver photo reports.
 *
 * This module stays free of browser code so the tests can import it directly.
 */

export const photoReportsPath = '/api/immich/reports';

export function reportIgnorePath(id: string) {
  return `${photoReportsPath}/${encodeURIComponent(id)}/ignore`;
}

export function reportRemovePath(id: string) {
  return `${photoReportsPath}/${encodeURIComponent(id)}/remove`;
}

export type PhotoReportStatus = 'idle' | 'sending' | 'reported' | 'failed';

/** The report button state of one photo. It belongs to that photo only. */
export interface PhotoReportState {
  photoId: string;
  status: PhotoReportStatus;
}

/** The state of a photo nobody has reported yet. */
export function freshPhotoReportState(photoId: string): PhotoReportState {
  return { photoId, status: 'idle' };
}

/** The state that applies to a photo: nothing until it is reported, and
 * cleared when another photo is shown. */
export function photoReportFor(state: PhotoReportState | null, photoId: string | undefined): PhotoReportState | null {
  if (!photoId || !state || state.photoId !== photoId) return null;
  return state;
}

/** The state while its report is being sent. A state of another photo is replaced. */
export function photoReportSending(state: PhotoReportState | null, photoId: string): PhotoReportState {
  return state?.photoId === photoId ? { ...state, status: 'sending' } : { photoId, status: 'sending' };
}

/** The state after the report reached the server. */
export function photoReportSent(state: PhotoReportState, photoId: string): PhotoReportState {
  return state.photoId === photoId ? { photoId, status: 'reported' } : state;
}

/** The state after the report failed; the button works again. */
export function photoReportFailed(state: PhotoReportState, photoId: string): PhotoReportState {
  return state.photoId === photoId ? { photoId, status: 'failed' } : state;
}

/** The message to show for a state, or null while sending and before reporting. */
export function photoReportMessage(state: PhotoReportState | null): string | null {
  if (state?.status === 'reported') return 'Photo reported';
  if (state?.status === 'failed') return 'Could not report the photo';
  return null;
}

/** True while the report button of that photo should be disabled. */
export function photoReportBusy(state: PhotoReportState | null, photoId: string | undefined): boolean {
  return Boolean(state && photoId && state.photoId === photoId && state.status === 'sending');
}

/** One pending report as the Settings review screen shows it. */
export interface PendingPhotoReport {
  id: string;
  sourceId: string;
  assetId: string;
  sourceName: string;
  photoCreatedAt: string;
  reportedAt: string;
  /** Albums that currently contain the photo; the server falls back to the
   * report's source name when no match is found. */
  albumNames?: string[];
}

/** The albums a report covers, for the confirmation text. Falls back to the
 * report's source name when the server listed no matching albums. */
export function reportAlbumLabel(report: PendingPhotoReport): string {
  const names = (report.albumNames ?? []).map((name) => name.trim()).filter(Boolean);
  return names.length ? names.join(', ') : report.sourceName || 'the album';
}

/** The list after one report was ignored or removed. */
export function reportResolvedFrom(reports: PendingPhotoReport[], id: string): PendingPhotoReport[] {
  return reports.filter((report) => report.id !== id);
}