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

  // ------------------------------------------------------------------ palette
  // The shop's own colours: ink, gold, cream, ruby — plus emerald, navy and
  // topaz where a festival genuinely needs its own colour.
  const INK = '#2A0A14';
  const GOLD = '#E5C55B';
  const GOLD_LIGHT = '#F7E39A';
  const GOLD_DEEP = '#B58E22';
  const CREAM = '#FFF6E6';
  const RUBY = '#C0273F';
  const EMERALD = '#1F7A4C';
  const SAPPHIRE = '#2B4B9B';
  const TOPAZ = '#E8892B';

  function starPoints(cx, cy, outer, inner, count) {
    const points = [];
    for (let i = 0; i < count * 2; i += 1) {
      const radius = i % 2 === 0 ? outer : inner;
      const angle = -Math.PI / 2 + (i * Math.PI) / count;
      points.push(`${(cx + Math.cos(angle) * radius).toFixed(2)},${(cy + Math.sin(angle) * radius).toFixed(2)}`);
    }
    return points.join(' ');
  }

  /** A ray from (cx,cy) outward, as a path segment the callers can batch. */
  function ray(cx, cy, angle, from, to) {
    return `M${(cx + Math.cos(angle) * from).toFixed(2)} ${(cy + Math.sin(angle) * from).toFixed(2)}`
      + `L${(cx + Math.cos(angle) * to).toFixed(2)} ${(cy + Math.sin(angle) * to).toFixed(2)}`;
  }

  // Every ornament is drawn in a 32-unit square with two units of margin all
  // round, so nothing is clipped by the SVG viewport when it sits on the logo.
  const VIEW = '-2 -2 36 36';
  // Santa wears a pompom that hangs further right than the rest, so its box is
  // wider than it is tall — same trick the old hand-drawn version used.
  const VIEW_SANTA = '-2 -2 40 34';

  // ------------------------------------------------------------------ seasons
  const SEASONS = {
    // 1-6 January and all of December — a Santa hat cocked to the right.
    santa: {
      viewBox: VIEW_SANTA,
      height: 0.85,
      greeting: 'Merry Christmas from Cuttack — Santa borrowed the logo, the rates stayed honest.',
      draw(svg) {
        svg.appendChild(svgNode('path', {
          d: 'M4 21.6C3.2 10 9.4 1.2 17.4 1.6C27 2.2 32.4 8.4 31 13.6C28.2 19 25 21 21.6 21.8Z',
          fill: RUBY, stroke: INK, 'stroke-width': 1.2, 'stroke-linejoin': 'round'
        }));
        svg.appendChild(svgNode('path', {
          d: 'M6.2 19.8C7.4 11.6 11.6 5 17.2 3',
          fill: 'none', stroke: '#D4405A', 'stroke-width': 1, 'stroke-linecap': 'round'
        }));
        svg.appendChild(svgNode('circle', {
          cx: 30.8, cy: 15, r: 4.6, fill: CREAM, stroke: INK, 'stroke-width': 1.1
        }));
        svg.appendChild(svgNode('rect', {
          x: 1.8, y: 19.8, width: 21.6, height: 8, rx: 4,
          fill: CREAM, stroke: INK, 'stroke-width': 1.2
        }));
        svg.appendChild(svgNode('path', {
          d: 'M4.6 26.4H20.6', fill: 'none', stroke: GOLD_DEEP, 'stroke-width': 0.7
        }));
        svg.appendChild(svgNode('path', {
          d: 'M8.4 17.6C10.6 12.4 14.6 9.4 19.4 9.6', fill: 'none', stroke: GOLD,
          'stroke-width': 0.9, 'stroke-linecap': 'round'
        }));
        [0, 1, 2].forEach((i) => {
          svg.appendChild(svgNode('circle', {
            cx: 10.6 + i * 3.1, cy: 15.2 - i * 1.6, r: 0.75, fill: GOLD_LIGHT
          }));
        });
      }
    },

    // 7-31 January — a gold star with four rays.
    newyear: {
      viewBox: VIEW,
      height: 1,
      greeting: 'New year, same honest scales — may the season be generous and the making charges kind.',
      draw(svg) {
        const rays = svgNode('g', { stroke: GOLD_LIGHT, 'stroke-width': 2.4 });
        for (let i = 0; i < 4; i += 1) {
          rays.appendChild(svgNode('path', { d: ray(16, 16, (Math.PI / 2) * i + Math.PI / 4, 9.4, 14) }));
        }
        svg.appendChild(rays);
        svg.appendChild(svgNode('polygon', {
          points: starPoints(16, 15.6, 11.6, 5, 5),
          fill: GOLD, stroke: INK, 'stroke-width': 1.2, 'stroke-linejoin': 'round'
        }));
        svg.appendChild(svgNode('circle', { cx: 16, cy: 15.6, r: 3.2, fill: GOLD, stroke: GOLD_DEEP, 'stroke-width': 0.5 }));
        svg.appendChild(svgNode('circle', { cx: 16, cy: 15.6, r: 2.3, fill: RUBY }));
        svg.appendChild(svgNode('circle', { cx: 15.2, cy: 14.8, r: 0.7, fill: CREAM }));
      }
    },

    // March — gulal, the one ornament that keeps its own colours.
    holi: {
      viewBox: VIEW,
      height: 1,
      greeting: 'Happy Holi — every colour in the shop except the rate board.',
      draw(svg) {
        [
          [10.6, 10.8, 5.6, RUBY],
          [21.4, 9.6, 4.6, EMERALD],
          [18.6, 20.8, 5.8, TOPAZ],
          [7.4, 21.4, 4, SAPPHIRE],
          [25.8, 24.4, 3.2, '#7B3FA0']
        ].forEach((drop) => {
          svg.appendChild(svgNode('circle', {
            cx: drop[0], cy: drop[1], r: drop[2], fill: drop[3],
            stroke: GOLD_DEEP, 'stroke-width': 1
          }));
        });
        svg.appendChild(svgNode('circle', { cx: 10, cy: 9.6, r: 1.1, fill: CREAM }));
      }
    },

    // April — Utkal Dibasa: Puri's Nilachakra, drawn rather than typed so no
    // device can show a missing-glyph box.
    utkal: {
      viewBox: VIEW,
      height: 1,
      greeting: 'ଉତ୍କଳ ଦିବସ — Utkal Dibasa, from the Nilachakra to the gold counter.',
      draw(svg) {
        svg.appendChild(svgNode('circle', {
          cx: 16, cy: 16, r: 12.6, fill: GOLD, stroke: INK, 'stroke-width': 1.2
        }));
        svg.appendChild(svgNode('circle', { cx: 16, cy: 16, r: 8.6, fill: '#3A1220' }));
        svg.appendChild(svgNode('circle', {
          cx: 16, cy: 16, r: 9.6, fill: 'none', stroke: GOLD_LIGHT, 'stroke-width': 0.9
        }));
        const spokes = svgNode('g', { stroke: GOLD, 'stroke-width': 2.6 });
        for (let i = 0; i < 4; i += 1) {
          spokes.appendChild(svgNode('path', { d: ray(16, 16, (Math.PI / 2) * i, 2.6, 8.4) }));
        }
        svg.appendChild(spokes);
        svg.appendChild(svgNode('circle', {
          cx: 16, cy: 16, r: 3.5, fill: RUBY, stroke: CREAM, 'stroke-width': 0.8
        }));
        svg.appendChild(svgNode('circle', { cx: 14.9, cy: 14.9, r: 1, fill: CREAM }));
      }
    },

    // June — the Raja doli: emerald canopy, gold ropes, ruby seat.
    raja: {
      viewBox: VIEW,
      height: 1,
      greeting: 'Raja: the swing, the pitha, and a counter that stays open.',
      draw(svg) {
        svg.appendChild(svgNode('rect', {
          x: 2.4, y: 4.6, width: 27.2, height: 4.4, rx: 2.2,
          fill: EMERALD, stroke: INK, 'stroke-width': 1.2
        }));
        svg.appendChild(svgNode('circle', { cx: 3.4, cy: 6.8, r: 1.7, fill: GOLD, stroke: INK, 'stroke-width': 0.9 }));
        svg.appendChild(svgNode('circle', { cx: 28.6, cy: 6.8, r: 1.7, fill: GOLD, stroke: INK, 'stroke-width': 0.9 }));
        svg.appendChild(svgNode('path', {
          d: 'M5.2 8.2H26.8', fill: 'none', stroke: GOLD_LIGHT, 'stroke-width': 0.7
        }));
        svg.appendChild(svgNode('path', {
          d: 'M7.6 9V19.6M24.4 9V19.6', fill: 'none', stroke: GOLD, 'stroke-width': 2
        }));
        svg.appendChild(svgNode('rect', {
          x: 3.4, y: 18.4, width: 25.2, height: 8, rx: 4,
          fill: RUBY, stroke: INK, 'stroke-width': 1.2
        }));
        svg.appendChild(svgNode('path', {
          d: 'M6.6 20.8H25.4', fill: 'none', stroke: CREAM, 'stroke-width': 1.1
        }));
      }
    },

    // August — a waving tricolour with a gold-rimmed chakra.
    tricolour: {
      viewBox: VIEW,
      height: 1,
      greeting: '15 August — independence, and a rate board that answers to nobody.',
      draw(svg) {
        svg.appendChild(svgNode('path', {
          d: 'M2 6.4Q11 2.4 30 6.4L30 24.4Q11 26.6 2 24.4Z', fill: INK
        }));
        svg.appendChild(svgNode('path', {
          d: 'M3.2 8.2Q11 4.4 28.8 8.2L28.8 22.8Q11 25.2 3.2 22.8Z', fill: '#FF9933'
        }));
        svg.appendChild(svgNode('path', { d: 'M3.2 12.2H28.8V18.8H3.2Z', fill: CREAM }));
        svg.appendChild(svgNode('rect', { x: 2.2, y: 6, width: 1.5, height: 18.6, rx: 0.7, fill: GOLD }));
        svg.appendChild(svgNode('path', {
          d: 'M3.2 18.8Q11 21.2 28.8 18.8L28.8 22.8Q11 25.2 3.2 22.8Z', fill: '#1FA36B'
        }));
        svg.appendChild(svgNode('circle', { cx: 16, cy: 15.5, r: 4, fill: GOLD }));
        svg.appendChild(svgNode('circle', {
          cx: 16, cy: 15.5, r: 3.2, fill: '#12306B', stroke: CREAM, 'stroke-width': 0.9
        }));
        const spokes = svgNode('g', { stroke: CREAM, 'stroke-width': 0.5 });
        for (let i = 0; i < 6; i += 1) {
          spokes.appendChild(svgNode('path', { d: ray(16, 15.5, (Math.PI / 3) * i, 0.8, 2.3) }));
        }
        svg.appendChild(spokes);
      }
    },

    // October & November — a lit diya for Diwali, Kumar Purnima and Manabasa.
    diya: {
      viewBox: VIEW,
      height: 1,
      greeting: 'A diya for the counter — light for the books, gold for the family.',
      draw(svg) {
        svg.appendChild(svgNode('path', {
          d: 'M2.6 15.4H29.4C29.4 23.4 23 26.6 16 26.6C9 26.6 2.6 23.4 2.6 15.4Z',
          fill: '#B5651D', stroke: INK, 'stroke-width': 1.2, 'stroke-linejoin': 'round'
        }));
        svg.appendChild(svgNode('ellipse', {
          cx: 16, cy: 15.4, rx: 13.4, ry: 3.2,
          fill: GOLD_LIGHT, stroke: INK, 'stroke-width': 1.1
        }));
        [9, 16, 23].forEach((cx) => {
          svg.appendChild(svgNode('circle', { cx, cy: 15, r: 1.15, fill: RUBY }));
        });
        svg.appendChild(svgNode('path', {
          d: 'M16 1.8C22 6.6 22 11.4 16 14C10 11.4 10 6.6 16 1.8Z',
          fill: '#FFC531', stroke: INK, 'stroke-width': 1.1, 'stroke-linejoin': 'round'
        }));
        svg.appendChild(svgNode('ellipse', { cx: 16, cy: 9.6, rx: 2, ry: 2.6, fill: CREAM }));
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
