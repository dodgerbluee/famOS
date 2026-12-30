/** Shares a month's height between its weeks: full weeks get more, and none gets less than it needs at least. */
export function weekHeights(total: number, weeks: { least: number; wanted: number }[]): number[] {
  let left = total - weeks.reduce((sum, week) => sum + week.least, 0);
  if (left <= 0) return weeks.map((week) => week.least);
  const missing = weeks.map((week) => Math.max(0, week.wanted - week.least));
  const allMissing = missing.reduce((sum, height) => sum + height, 0);
  const share = allMissing > 0 ? Math.min(1, left / allMissing) : 0;
  left -= allMissing * share;
  return weeks.map((week, i) => Math.floor(week.least + missing[i] * share + left / weeks.length));
}
