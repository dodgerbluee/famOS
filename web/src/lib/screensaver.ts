export const IDLE = [['0', 'Never'], ['60', 'After 1 minute'], ['300', 'After 5 minutes'], ['600', 'After 10 minutes'], ['1800', 'After 30 minutes']];

export function screensaverSummary(saved: Record<string, string>) {
  const seconds = saved.screensaver_timeout || '300';
  if (seconds === '0') return 'Never starts';
  const start = IDLE.find(([value]) => value === seconds)?.[1] ?? `After ${seconds} seconds`;
  return `${start}, ${saved.screensaver_style === 'clock' ? 'with a large clock' : 'with photos from Immich'}`;
}
