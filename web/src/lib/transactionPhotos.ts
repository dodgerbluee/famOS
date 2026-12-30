import type { TransactionWithNames } from '../api/client';

export function getPhotos(txn: TransactionWithNames): string[] {
  if (txn.photoUrls && txn.photoUrls.length > 0) return txn.photoUrls;
  if (txn.photoUrl) return [txn.photoUrl];
  return [];
}
