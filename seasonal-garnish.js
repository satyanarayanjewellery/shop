// ============================================================================
// Seasonal garnish for both apps' logos: a small hand-drawn ornament that
// follows the Indian/Odia calendar — a Santa hat through Christmas, a diya for
// Diwali / Kumar Purnima / Manabasa, a tricolour on Independence Day, and quiet
// months left bare.
//
// Shared by the customer storefront and the Admin Desk. Decoration only: it
// holds no prices, writes no storage, makes no requests, and is marked
// aria-hidden so nobody has to read it. Tapping the ornament says one line.
//
// To preview a season out of turn, add ?season= to the URL (customer and admin
// alike) or set data-season on <html>:
//   ?season=santa   (santa, newyear, holi, utkal, raja, tricolour, diya)
//   <html data-season="diya">
// ============================================================================
(function () {
  'use strict';

  const doc = document;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function svgNode(name, attrs) {
    const node = doc.createElementNS(SVG_NS, name);
    Object.keys(attrs || {}).forEach((key) => node.setAttribute(key, attrs[key]));
    return node;
  }

  // ------------------------------------------------------------------ seasons
  const SEASONS = {
    // December / early January — a Santa hat tilted on the logo.
    santa: {
      viewBox: '0 0 34 28',
      height: 0.82,
      greeting: 'Merry Christmas from Cuttack — Santa borrowed the logo, the rates stayed honest.',
      draw(svg) {
        svg.appendChild(svgNode('path', {
          d: 'M7 23C4.6 14 13.4 0.8 25.4 2.6c6.4 1 8.4 7 3.2 11.1-4.4 3.5-12 6.2-21.6 9.3Z',
          fill: '#D7263D'
        }));
        svg.appendChild(svgNode('rect', { x: 2.6, y: 20.4, width: 23, height: 7, rx: 3.5, fill: '#FFF4EA' }));
        svg.appendChild(svgNode('circle', { cx: 29.2, cy: 6.4, r: 4.3, fill: '#FFF4EA' }));
      }
    },
    // January — a sparkler for the new year.
    newyear: {
      viewBox: '0 0 32 32',
      height: 1,
      greeting: 'New year, same honest scales — may the season be generous and the making charges kind.',
      draw(svg) {
        const rays = svgNode('g', { stroke: '#F2C14E', 'stroke-width': 2.2, 'stroke-linecap': 'round' });
        ['M16 3v8', 'M16 21v8', 'M3 16h8', 'M21 16h8', 'M7 7l5 5', 'M20 20l5 5', 'M25 7l-5 5', 'M12 20l-5 5']
          .forEach((d) => rays.appendChild(svgNode('path', { d })));
        svg.appendChild(rays);
        svg.appendChild(svgNode('circle', { cx: 16, cy: 16, r: 3.4, fill: '#FFF3C4' }));
      }
    },
    // March — Holi colour.
    holi: {
      viewBox: '0 0 32 32',
      height: 1,
      greeting: 'Happy Holi — every colour in the shop except the rate board.',
      draw(svg) {
        [
          { cx: 10, cy: 11, r: 6.4, fill: '#E4405F', opacity: 0.88 },
          { cx: 22, cy: 9, r: 5.2, fill: '#3FA34D', opacity: 0.88 },
          { cx: 18, cy: 21, r: 6.6, fill: '#F2C14E', opacity: 0.9 },
          { cx: 7, cy: 22, r: 3.8, fill: '#5B4BDB', opacity: 0.8 }
        ].forEach((attrs) => svg.appendChild(svgNode('circle', attrs)));
      }
    },
    // April — Utkal Dibasa / Pana Sankranti: Puri's Nilachakra, drawn rather
    // than typed so it never turns into a missing-glyph box on a device without
    // an Odia font.
    utkal: {
      viewBox: '0 0 32 32',
      height: 1,
      greeting: 'ଉତ୍କଳ ଦିବସ — Utkal Dibasa, from the Nilachakra to the gold counter.',
      draw(svg) {
        svg.appendChild(svgNode('circle', {
          cx: 16, cy: 16, r: 12.2, fill: 'none', stroke: '#E5C55B', 'stroke-width': 2.6
        }));
        const spokes = svgNode('g', { stroke: '#E5C55B', 'stroke-width': 1.7, 'stroke-linecap': 'round' });
        for (let i = 0; i < 8; i += 1) {
          const angle = (Math.PI / 4) * i;
          const inner = 3.7;
          const outer = 11.4;
          spokes.appendChild(svgNode('path', {
            d: `M${(16 + Math.cos(angle) * inner).toFixed(2)} ${(16 + Math.sin(angle) * inner).toFixed(2)}`
              + `L${(16 + Math.cos(angle) * outer).toFixed(2)} ${(16 + Math.sin(angle) * outer).toFixed(2)}`
          }));
        }
        svg.appendChild(spokes);
        svg.appendChild(svgNode('circle', { cx: 16, cy: 16, r: 3.3, fill: '#E5C55B' }));
      }
    },
    // June — Raja: the swing.
    raja: {
      viewBox: '0 0 32 32',
      height: 1,
      greeting: 'Raja: the swing, the pitha, and a counter that stays open.',
      draw(svg) {
        svg.appendChild(svgNode('path', { d: 'M2 5h28', stroke: '#2E7D32', 'stroke-width': 3, 'stroke-linecap': 'round' }));
        svg.appendChild(svgNode('path', { d: 'M7 5v15M25 5v15', stroke: '#C9A04A', 'stroke-width': 2.2, 'stroke-linecap': 'round' }));
        svg.appendChild(svgNode('rect', { x: 3.5, y: 19, width: 25, height: 5.6, rx: 2.8, fill: '#8C5A2B' }));
        svg.appendChild(svgNode('path', { d: 'M3.5 20.6h25', stroke: '#C9A04A', 'stroke-width': 1.1 }));
      }
    },
    // August — Independence Day ribbon.
    tricolour: {
      viewBox: '0 0 32 32',
      height: 1,
      greeting: '15 August — independence, and a rate board that answers to nobody.',
      draw(svg) {
        svg.appendChild(svgNode('path', { d: 'M3 7q8-4 26 0v6q-18-4-26 0Z', fill: '#FF9933' }));
        svg.appendChild(svgNode('path', { d: 'M3 13q8-4 26 0v6q-18-4-26 0Z', fill: '#F4F4F4' }));
        svg.appendChild(svgNode('path', { d: 'M3 19q8-4 26 0v6q-18-4-26 0Z', fill: '#138808' }));
        svg.appendChild(svgNode('circle', { cx: 16, cy: 16, r: 2.5, fill: '#0B3D91' }));
        svg.appendChild(svgNode('circle', {
          cx: 16, cy: 16, r: 2.5, fill: 'none', stroke: '#F4F4F4', 'stroke-width': 0.6
        }));
      }
    },
    // October–November — a diya for Diwali, Kumar Purnima and Manabasa.
    diya: {
      viewBox: '0 0 32 28',
      height: 0.875,
      greeting: 'A diya for the counter — light for the books, gold for the family.',
      draw(svg) {
        svg.appendChild(svgNode('path', { d: 'M3 16h26c0 7-6 10-13 10S3 23 3 16Z', fill: '#B5651D' }));
        svg.appendChild(svgNode('ellipse', { cx: 16, cy: 16, rx: 13, ry: 2.6, fill: '#E09A52' }));
        svg.appendChild(svgNode('path', { d: 'M16 2c3.6 3.6 4 7.6 0 10.4-4-2.8-3.6-6.8 0-10.4Z', fill: '#FFC531' }));
        svg.appendChild(svgNode('circle', { cx: 16, cy: 8.6, r: 1.6, fill: '#FFF7D6' }));
      }
    }
  };

  // ------------------------------------------------------------------- dates
  /** Which ornament today wears; null string means a quiet month. */
  function seasonKeyFor(date) {
    const month = date.getMonth();
    const day = date.getDate();
    if (month === 11 && day >= 1) return 'santa';      // 1 December onwards
    if (month === 0 && day <= 6) return 'santa';       // until the 6th of January
    if (month === 0) return 'newyear';
    if (month === 2) return 'holi';
    if (month === 3) return 'utkal';
    if (month === 5) return 'raja';
    if (month === 7) return 'tricolour';
    if (month === 9 || month === 10) return 'diya';    // October & November
    return '';
  }

  // ------------------------------------------------------------------ talking
  /** Say one line, in whichever toast stack this app happens to have. */
  function say(message) {
    if (typeof window.showToast === 'function' && doc.getElementById('toast-container')) {
      window.showToast(message, 'success');
      return;
    }
    const host = doc.getElementById('toast-container') || doc.getElementById('toast-stack');
    if (!host) return;
    const node = doc.createElement('div');
    node.textContent = message;
    node.setAttribute('role', 'status');
    node.className = host.id === 'toast-stack'
      ? 'toast toast-success'
      : 'pointer-events-auto rounded-xl border border-amber-500/40 bg-slate-900/95 px-3.5 py-2.5 text-xs font-medium text-amber-200 shadow-xl';
    host.appendChild(node);
    setTimeout(() => node.remove(), 5200);
  }

  // ----------------------------------------------------------------- mounting
  function ornament(season) {
    const wrap = doc.createElement('span');
    wrap.className = 'sj-garnish';
    wrap.setAttribute('data-season', season);
    wrap.setAttribute('aria-hidden', 'true');
    wrap.style.cssText = [
      'position:absolute', 'z-index:6', 'line-height:0', 'cursor:pointer',
      'pointer-events:auto', 'filter:drop-shadow(0 2px 4px rgba(0,0,0,.45))'
    ].join(';');
    const svg = svgNode('svg', {
      viewBox: SEASONS[season].viewBox,
      width: '100%',
      height: '100%',
      'aria-hidden': 'true',
      focusable: 'false'
    });
    SEASONS[season].draw(svg);
    wrap.appendChild(svg);
    wrap.addEventListener('click', (event) => {
      event.stopPropagation();
      say(SEASONS[season].greeting);
    });
    return wrap;
  }

  // Size and offset are ratios of the logo so the ornament still reads on a
  // 30px logo in a folded header and on the 64px admin lockup: it claims the
  // top-right quarter and only leans 26% of its width past the edge, which keeps
  // it clear of the brand name beside it.
  function sizeFor(box) {
    return Math.max(20, Math.min(40, Math.round(box.width * 0.66)));
  }

  function place(wrap, anchor) {
    const parent = anchor.parentElement;
    if (!parent) return;
    const box = anchor.getBoundingClientRect();
    if (!box.width) return; // the app is not on screen yet
    let parentBox = parent.getBoundingClientRect();
    if (window.getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
      parentBox = parent.getBoundingClientRect();
    }
    const size = sizeFor(box);
    const ratio = Number(SEASONS[wrap.getAttribute('data-season')].height || 0.88);
    wrap.style.width = `${size}px`;
    wrap.style.height = `${Math.round(size * ratio)}px`;
    wrap.style.left = `${box.right - parentBox.left - size * 0.74}px`;
    wrap.style.top = `${box.top - parentBox.top - size * 0.30}px`;
  }

  /** The season to wear: an explicit override, else the calendar. */
  function seasonToWear() {
    let forced = doc.documentElement.getAttribute('data-season');
    if (!forced) {
      try {
        forced = new URLSearchParams((window.location && window.location.search) || '').get('season') || '';
      } catch (error) {
        forced = '';
      }
    }
    if (SEASONS[forced]) return forced;
    return seasonKeyFor(new Date());
  }

  function mount() {
    const season = seasonToWear();
    if (!season) return;
    const anchors = doc.querySelectorAll('[data-season-garnish]');
    Array.prototype.forEach.call(anchors, (anchor) => {
      const parent = anchor.parentElement;
      if (!parent || parent.querySelector(':scope > .sj-garnish')) return;
      const wrap = ornament(season);
      parent.appendChild(wrap);
      place(wrap, anchor);
      // Logos move with the layout (header wraps, rate pills grow), so re-place
      // on the events that can shift them and once more after first paint.
      const reposition = () => place(wrap, anchor);
      window.addEventListener('resize', reposition);
      window.addEventListener('orientationchange', reposition);
      setTimeout(reposition, 350);
      setTimeout(reposition, 1400);
    });
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();
