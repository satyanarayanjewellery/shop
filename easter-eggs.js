// ============================================================================
// Hidden extras ("easter eggs") for the customer Price Desk.
//
// A classic, deferred script with no build step, no network, no storage and no
// contact with prices, alerts or the catalogue: every egg is a toast plus, at
// most, a few seconds of decoration. Deleting this file would cost nothing but
// the secrets themselves.
//
//   * seven taps on a version badge            → a shower of gold
//   * the Konami code (↑↑↓↓←→←→BA)             → 24K mode for 15 seconds
//   * typing mintu / gold / tola anywhere      → a line from Mintu
//
// Nothing fires while somebody is typing into a field, so a customer searching
// for "gold" never trips an egg by accident.
// ============================================================================
(function () {
  'use strict';

  const doc = document;
  const root = doc.documentElement;
  const TAPS_NEEDED = 7;
  const TAP_WINDOW_MS = 4000;
  const BUFFER_LENGTH = 8;
  const KONAMI = [
    'arrowup', 'arrowup', 'arrowdown', 'arrowdown',
    'arrowleft', 'arrowright', 'arrowleft', 'arrowright', 'b', 'a'
  ];
  const SECRETS = {
    mintu: 'Mintu: I never sleep. Gold does not keep shop hours, and neither do I. 🪙',
    gold: 'Gold has been money for five thousand years and still refuses to rust. That is the whole trick.',
    tola: 'One tola is 11.664 g. Ask a jeweller and they will say it faster than a calculator.'
  };

  function prefersReducedMotion() {
    return typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /** Reuse the app's toast when it is there; otherwise say the same thing quietly. */
  function say(message, tone) {
    if (typeof window.showToast === 'function') {
      window.showToast(message, tone || 'success');
      return;
    }
    const container = doc.getElementById('toast-container');
    if (!container) return;
    const toast = doc.createElement('div');
    toast.className = 'pointer-events-auto rounded-xl border border-amber-500/40 bg-slate-900/95 px-3.5 py-2.5 text-xs font-medium text-amber-200 shadow-xl';
    toast.setAttribute('role', 'status');
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 5200);
  }

  // --- Egg 1: seven taps on a version badge --------------------------------
  const taps = [];

  function goldShower() {
    if (!prefersReducedMotion() && doc.body) {
      let layer = doc.getElementById('sj-gold-shower');
      if (!layer) {
        layer = doc.createElement('div');
        layer.id = 'sj-gold-shower';
        layer.className = 'sj-gold-shower';
        // Decoration only: never announced, never focusable.
        layer.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 28; i += 1) {
          const fleck = doc.createElement('span');
          fleck.className = 'sj-gold-fleck';
          fleck.style.left = `${Math.round(Math.random() * 100)}%`;
          fleck.style.animationDelay = `${(Math.random() * 0.9).toFixed(2)}s`;
          fleck.style.animationDuration = `${(1.6 + Math.random() * 1.3).toFixed(2)}s`;
          layer.appendChild(fleck);
        }
        doc.body.appendChild(layer);
      }
      layer.classList.remove('sj-gold-shower--on');
      void layer.offsetWidth; // restart the animation even on a repeat tap
      layer.classList.add('sj-gold-shower--on');
      setTimeout(() => layer.classList.remove('sj-gold-shower--on'), 3400);
    }
    say('✦ Seven taps — the whole shop turns to gold for a second. The rates stay exactly as honest.', 'alert');
  }

  function watchVersionBadges() {
    ['customer-version-badge', 'customer-footer-version'].forEach((id) => {
      const badge = doc.getElementById(id);
      if (!badge) return;
      badge.style.cursor = 'pointer';
      badge.addEventListener('click', () => {
        const now = Date.now();
        while (taps.length && now - taps[0] > TAP_WINDOW_MS) taps.shift();
        taps.push(now);
        if (taps.length >= TAPS_NEEDED) {
          taps.length = 0;
          goldShower();
        }
      });
    });
  }

  // --- Egg 2: the Konami code ---------------------------------------------
  function twentyFourK() {
    root.classList.add('sj-24k');
    say('24K mode on — tap anywhere to put the shop back to normal.', 'alert');
    let timer = 0;
    const stop = () => {
      root.classList.remove('sj-24k');
      doc.removeEventListener('pointerdown', stop, true);
      clearTimeout(timer);
    };
    timer = setTimeout(stop, 15000);
    doc.addEventListener('pointerdown', stop, true);
  }

  // --- Egg 3: secret words ------------------------------------------------
  let konamiAt = 0;
  let buffer = '';

  function typingInField(target) {
    if (!target || !target.tagName) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
  }

  function onKeyDown(event) {
    if (typingInField(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = String(event.key || '');
    const lower = key.toLowerCase();

    if (lower === KONAMI[konamiAt]) {
      konamiAt += 1;
      if (konamiAt === KONAMI.length) {
        konamiAt = 0;
        twentyFourK();
        return;
      }
    } else {
      konamiAt = lower === KONAMI[0] ? 1 : 0;
    }

    if (key.length !== 1 || !/[a-z]/i.test(key)) return;
    buffer = (buffer + lower).slice(-BUFFER_LENGTH);
    for (const word of Object.keys(SECRETS)) {
      if (buffer.endsWith(word)) {
        buffer = '';
        say(SECRETS[word], 'info');
        return;
      }
    }
  }

  function start() {
    watchVersionBadges();
    doc.addEventListener('keydown', onKeyDown, { passive: true });
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
