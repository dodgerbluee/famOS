const KEY = 'horizon-wall-screen';

/** A wall screen that is signed out should offer its pairing code, not a password form. */
export function rememberWallScreen(isWall: boolean) {
  try {
    if (isWall) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch { /* storage is off; it then opens the sign-in page */ }
}

export function wasWallScreen() {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}
