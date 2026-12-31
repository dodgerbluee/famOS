export const GITHUB_REPO = 'https://github.com/dodgerbluee/famOS';
export const RELEASES = `${GITHUB_REPO}/releases`;

const reloadParameter = '_horizon_update';

export function reloadLatestApp() {
  const url = new URL(window.location.href);
  url.searchParams.set(reloadParameter, String(Date.now()));
  window.location.replace(url);
}

export function clearReloadParameter() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(reloadParameter)) return;
  url.searchParams.delete(reloadParameter);
  window.history.replaceState(window.history.state, '', url);
}

/** Whether the server has a different build than the page that is open. */
export async function newBuildAvailable() {
  const open = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.src;
  if (!open) return false;
  try {
    const response = await fetch(new URL('/', open), { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!response.ok) return false;
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    const latest = page.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute('src');
    return Boolean(latest) && new URL(latest!, response.url).href !== open;
  } catch {
    return false;
  }
}

export function recoverFromStaleAssets() {
  const recoveryKey = 'horizon-asset-recovery';
  let checking = false;

  window.addEventListener('vite:preloadError', async () => {
    if (checking) return;
    checking = true;
    try {
      const lastReload = Number(sessionStorage.getItem(recoveryKey));
      if (lastReload && Date.now() - lastReload < 60_000) return;

      // Only reload when the server actually has a different build. A
      // temporary network failure on the same build should show the fallback.
      if (!(await newBuildAvailable())) return;

      sessionStorage.setItem(recoveryKey, String(Date.now()));
      reloadLatestApp();
    } catch {
      // The reload button remains available when offline or storage is blocked.
    } finally {
      checking = false;
    }
  });
}
