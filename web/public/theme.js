// Runs before the first paint. src/lib/theme.ts takes over once the app has loaded.
(function () {
  var choice = null;
  try {
    choice = localStorage.getItem('horizon-theme') || (localStorage.getItem('horizon-wall-screen') === '1' ? 'dark' : null);
  } catch { /* storage is off, so follow the device */ }
  if (choice !== 'light' && choice !== 'dark') choice = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = choice;
})();
