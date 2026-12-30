export interface ImmichAsset {
  id: string;
  createdAt?: string;
  sourceId: string;
  sourceName?: string;
  hasMotion?: boolean;
}

/** Mixes the months of an album, so a holiday with many photos does not fill the evening. */
export function shuffleAvoidingRepeat(arr: ImmichAsset[], lastShownId: string | null) {
  const unique = dedupeAssets(arr);
  const shuffled = interleaveTimeBuckets(unique);

  if (lastShownId && shuffled.length > 1 && shuffled[0]?.id === lastShownId) {
    [shuffled[0], shuffled[1]] = [shuffled[1], shuffled[0]];
  }

  return shuffled;
}

function dedupeAssets(arr: ImmichAsset[]) {
  const seen = new Set<string>();
  return arr.filter((asset) => {
    if (seen.has(asset.id)) return false;
    seen.add(asset.id);
    return true;
  });
}

function interleaveTimeBuckets(arr: ImmichAsset[]) {
  const buckets = new Map<string, ImmichAsset[]>();
  for (const asset of arr) {
    const key = bucketKey(asset.createdAt);
    const items = buckets.get(key) || [];
    items.push(asset);
    buckets.set(key, items);
  }

  const shuffledGroups = shuffleArray(Array.from(buckets.values()).map(shuffleArray));
  const result: ImmichAsset[] = [];
  let added = true;
  while (added) {
    added = false;
    for (const group of shuffledGroups) {
      const next = group.shift();
      if (next) {
        result.push(next);
        added = true;
      }
    }
  }
  return result;
}

function bucketKey(createdAt?: string) {
  if (!createdAt) return 'unknown';
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return 'unknown';
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function shuffleArray<T>(arr: T[]) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
