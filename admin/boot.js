// SJ Admin Desk — first-paint bootstrap.
// Loaded synchronously before paint (and before styles are applied) so an installed
// Admin app opens in the owner's saved colour theme with zero flash.
(function () {
  'use strict';
  var THEME_KEY = 'sj_admin_theme_v1';
  try {
    var saved = localStorage.getItem(THEME_KEY);
    var theme = saved === 'light' || saved === 'dark'
      ? saved
      : (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#F2F5F8' : '#0D1319');
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }

  window.__adminDeferredPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    window.__adminDeferredPrompt = e;
    window.dispatchEvent(new Event('sj-admin-install-available'));
  });
})();
