export function christmasDay(date: string) {
  if (date.endsWith('-12-24')) return 'eve';
  if (date.endsWith('-12-25')) return 'day';
  return null;
}
export function timeRemaining(midnight: number, now: number) {
  const seconds = Math.max(0, Math.ceil((midnight - now) / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
}
