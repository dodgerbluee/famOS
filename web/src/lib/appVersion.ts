export const GITHUB_REPO = 'https://github.com/dodgerbluee/famOS';

const rawVersion = (import.meta.env.VITE_APP_VERSION || 'dev').trim();
const cleanVersion = rawVersion.replace(/^v/, '');
const isCommit = /^[0-9a-f]{40}$/i.test(cleanVersion);
const isRelease = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(cleanVersion);

export const appVersion = {
  label: isCommit ? cleanVersion.slice(0, 7) : isRelease ? `v${cleanVersion}` : cleanVersion,
  url: isCommit
    ? `${GITHUB_REPO}/commit/${cleanVersion}`
    : isRelease
      ? `${GITHUB_REPO}/releases/tag/v${cleanVersion}`
      : GITHUB_REPO,
  description: isCommit ? `Horizon commit ${cleanVersion.slice(0, 7)}` : `Horizon ${isRelease ? `v${cleanVersion}` : cleanVersion}`,
};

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

export function recoverFromStaleAssets(entryURL: string) {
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
      const response = await fetch(new URL('/', entryURL), {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return;
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      const script = doc.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute('src');
      if (!script || new URL(script, response.url).href === entryURL) return;

      sessionStorage.setItem(recoveryKey, String(Date.now()));
      reloadLatestApp();
    } catch {
      // The reload button remains available when offline or storage is blocked.
    } finally {
      checking = false;
    }
  });
}
