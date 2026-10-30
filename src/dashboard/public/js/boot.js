// A classic script that runs in <head> before the first paint, so the page opens in the right theme and with the right sidebar
// width instead of flashing the defaults. It reads the same saved choices as state.js (same key), and falls back to the system
// preference when no theme was chosen. It only sets attributes on <html>.
(function () {
  var root = document.documentElement;
  var theme = null;
  var collapsed = false;
  try {
    var saved = JSON.parse(window.localStorage.getItem('jobApplier.dashboard.v1') || 'null');
    if (saved && (saved.theme === 'dark' || saved.theme === 'light')) theme = saved.theme;
    if (saved && saved.sidebarCollapsed === true) collapsed = true;
  } catch (error) {
    // Storage that cannot be read means the defaults.
  }
  if (theme === null) {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  root.setAttribute('data-theme', theme);
  if (collapsed || window.innerWidth <= 1100) root.setAttribute('data-sidebar', 'collapsed');
})();
