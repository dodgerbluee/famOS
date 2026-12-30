/** The server's own messages, kept as constants so the page can explain them. */
const MUSIC_ERROR_GUIDANCE: { readonly match: string; readonly message: string }[] = [
  { match: 'music is not configured', message: 'Music is switched off for this household. An adult has to connect Horizon to Music Assistant.' },
  { match: 'music service unavailable', message: 'Music Assistant is not answering. Check that the server is running, then try again.' },
  { match: 'music assistant unreachable', message: 'Horizon could not reach Music Assistant. Check that the server is running, then try again.' },
  { match: 'no music player is configured', message: 'No speaker has been approved for music yet. Add the living-room player to the allowlist.' },
  { match: 'that music player is not available', message: 'That speaker is not one of the household players, so it was not selected.' },
  { match: 'music is not available for this session', message: 'This device is not allowed to control the household speakers.' },
  { match: 'request must come from the app', message: 'The music request was not accepted. Reload the page and try again.' },
  { match: 'uri must name a library playlist, album or artist', message: 'That item is not a library playlist, album or artist, so it cannot be played.' },
  { match: 'volume must be between 0 and 100', message: 'Volume has to stay between 0 and 100.' },
  { match: 'action must be play, pause, stop, next or previous', message: 'That playback action is not available.' },
  { match: 'session expired', message: 'Your session expired. Sign in again to control the speakers.' },
  { match: 'request timed out', message: 'Music Assistant took too long to answer. Try again.' },
];

/**
 * Turns a failed music request into something a family member can act on. The
 * server already strips upstream internals, and anything it does not recognise
 * is passed through rather than dressed up as a guess.
 */
export function musicErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const key = raw.trim().toLowerCase();
  if (!key) return 'Music is unavailable right now.';
  for (const guidance of MUSIC_ERROR_GUIDANCE) {
    if (key.includes(guidance.match)) return guidance.message;
  }
  return raw;
}

/** True when the household has no usable Music Assistant target at all. */
export function musicIsNotConfigured(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return raw.trim().toLowerCase().includes('music is not configured');
}
