import assert from 'node:assert/strict';
import test from 'node:test';
import {
  freshPhotoReportState,
  photoReportBusy,
  photoReportFailed,
  photoReportFor,
  photoReportMessage,
  photoReportSending,
  photoReportSent,
  photoReportsPath,
  reportAlbumLabel,
  reportIgnorePath,
  reportRemovePath,
  reportResolvedFrom,
} from '../src/lib/photoReports.ts';

test('report request paths match the server routes', () => {
  assert.equal(photoReportsPath, '/api/immich/reports');
  assert.equal(reportIgnorePath('abc'), '/api/immich/reports/abc/ignore');
  assert.equal(reportRemovePath('abc'), '/api/immich/reports/abc/remove');
  assert.equal(reportRemovePath('a/b c'), '/api/immich/reports/a%2Fb%20c/remove');
});

test('the message belongs to the photo it was reported for', () => {
  assert.equal(photoReportMessage(null), null);

  const sending = photoReportSending(null, 'photo-1');
  assert.deepEqual(sending, { photoId: 'photo-1', status: 'sending' });
  assert.equal(photoReportMessage(sending), null);
  assert.equal(photoReportBusy(sending, 'photo-1'), true);
  assert.equal(photoReportBusy(sending, 'photo-2'), false);

  const reported = photoReportSent(sending, 'photo-1');
  assert.equal(photoReportMessage(reported), 'Photo reported');
  assert.equal(photoReportBusy(reported, 'photo-1'), false);

  const failed = photoReportFailed(freshPhotoReportState('photo-2'), 'photo-2');
  assert.equal(photoReportMessage(failed), 'Could not report the photo');
  assert.equal(photoReportBusy(failed, 'photo-2'), false);
});

test('the state clears when the photo changes', () => {
  const reported = photoReportSent(photoReportSending(null, 'photo-1'), 'photo-1');

  // A state of another photo does not apply to this one.
  assert.equal(photoReportFor(reported, 'photo-2'), null);
  assert.equal(photoReportMessage(photoReportFor(reported, 'photo-2')), null);
  assert.equal(photoReportBusy(reported, 'photo-2'), false);

  // Reporting another photo starts its own state instead.
  const next = photoReportSending(reported, 'photo-2');
  assert.deepEqual(next, { photoId: 'photo-2', status: 'sending' });
  assert.equal(photoReportFor(reported, 'photo-1').status, 'reported');

  // A failed report of one photo does not change another photo's state.
  assert.deepEqual(photoReportFailed(reported, 'photo-2'), reported);
});

test('a resolved report leaves the pending list', () => {
  const report = (id) => ({ id, sourceId: 'src', assetId: id, sourceName: 'Album', photoCreatedAt: '', reportedAt: '' });
  const reports = [report('one'), report('two')];
  assert.deepEqual(reportResolvedFrom(reports, 'one'), [report('two')]);
  assert.deepEqual(reportResolvedFrom(reports, 'missing'), reports);
  assert.equal(reports.length, 2, 'the caller list is not modified in place');
});

test('the album label names the albums the photo is in', () => {
  const base = { id: 'r', sourceId: 's', assetId: 'a', sourceName: 'Family', photoCreatedAt: '', reportedAt: '' };
  assert.equal(reportAlbumLabel({ ...base, albumNames: ['Family', 'Kitchen'] }), 'Family, Kitchen');
  assert.equal(reportAlbumLabel({ ...base, albumNames: ['Family'] }), 'Family');
  // The server falls back to the report's own source name.
  assert.equal(reportAlbumLabel({ ...base }), 'Family');
  assert.equal(reportAlbumLabel({ ...base, albumNames: [] }), 'Family');
  assert.equal(reportAlbumLabel({ ...base, sourceName: '' }), 'the album');
});