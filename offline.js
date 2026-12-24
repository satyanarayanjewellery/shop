// Paints the connection status line on offline.html. A classic script of its own, so the page
// can keep script-src 'self' without 'unsafe-inline'.
(function () {
  'use strict';
  var status = document.getElementById('offline-status');
  function paint() {
    if (!status) return;
    status.textContent = navigator.onLine ? 'Connection restored — tap retry.' : 'Waiting for a network connection…';
  }
  window.addEventListener('online', paint);
  window.addEventListener('offline', paint);
  paint();
})();
