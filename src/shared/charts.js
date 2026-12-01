// Small SVG charts drawn locally (no library). Each draw function returns a
// node for a given pixel width; mountChart() redraws on resize. Colours come
// from CSS classes (f1..f8 fill, k1..k8 stroke, f-other) so themes swap in CSS.
import { h, svg, clear } from './dom.js';

const M = { top: 10, right: 14, bottom: 26, left: 50 };

export function niceTicks(max, target = 4) {
  if (!(max > 0)) return { ticks: [0, 1], max: 1 };
  const raw = max / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const top = Math.ceil(max / step - 1e-9) * step;
  const ticks = [];
  for (let v = 0; v <= top + step / 1000; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { ticks, max: top };
}

export function legend(items) {
  return h('ul', { class: 'legend' }, items.map((it) => h('li', null,
    h('span', { class: `key ${it.kind || 'rect'} c${it.cls}` }), h('span', null, it.label))));
}

export function mountChart(container, draw) {
  let last = 0;
  const paint = () => {
    const w = Math.floor(container.clientWidth);
    if (w < 80 || w === last) return;
    last = w;
    clear(container);
    const node = draw(w);
    if (node) container.append(node);
  };
  container.classList.add('chart');
  paint();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(paint).observe(container);
  return { redraw: () => { last = 0; paint(); } };
}

function tooltipFor(root) {
  const tip = h('div', { class: 'tooltip', role: 'status', hidden: true });
  root.append(tip);
  return {
    show(title, rows, x, y) {
      clear(tip);
      tip.append(h('div', { class: 'tt-title' }, title));
      for (const r of rows) {
        tip.append(h('div', { class: 'tt-row' },
          h('span', { class: `key line c${r.cls}` }),
          h('strong', { class: 'num' }, r.value),
          h('span', { class: 'tt-name' }, r.label)));
      }
      tip.hidden = false;
      const w = tip.offsetWidth;
      const hgt = tip.offsetHeight;
      const maxX = root.clientWidth - w - 4;
      tip.style.left = `${Math.max(4, Math.min(maxX, x + 12))}px`;
      tip.style.top = `${Math.max(0, y - hgt - 8)}px`;
    },
    hide() { tip.hidden = true; },
  };
}

function roundedTop(x, y, w, hgt, r) {
  const rr = Math.min(r, w / 2, hgt);
  return `M${x},${y + hgt}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + hgt}Z`;
}

/**
 * Columns, optionally stacked.
 * bars: [{ key, label, aria, segments: [{ value, cls }], tip: [{ label, value, cls }], title, future }]
 * One slot per entry, so the x axis is as long as the list: days to come (`future`) get an empty,
 * shaded slot, elapsed days without value a small zero tick.
 * ref: { value, label } draws a dashed reference line.
 */
export function drawBars({ width, height = 220, bars, yFormat, ref, ariaLabel }) {
  const innerW = width - M.left - M.right;
  const innerH = height - M.top - M.bottom;
  const totals = bars.map((b) => b.segments.reduce((s, x) => s + x.value, 0));
  const maxV = Math.max(...totals, ref ? ref.value : 0, 0);
  const { ticks, max } = niceTicks(maxV);
  const y = (v) => M.top + innerH - (v / max) * innerH;
  const root = h('div', { class: 'chart-inner' });
  const tip = tooltipFor(root);
  const n = bars.length;
  const slot = innerW / Math.max(1, n);
  const el = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': ariaLabel, 'data-chart-kind': 'bars', 'data-slots': n });
  const firstFuture = bars.findIndex((b) => b.future);
  if (firstFuture >= 0) el.append(svg('rect', { class: 'future', x: M.left + slot * firstFuture, y: M.top, width: slot * (n - firstFuture), height: innerH }));
  for (const t of ticks) {
    el.append(svg('line', { class: 'grid', x1: M.left, x2: width - M.right, y1: y(t), y2: y(t) }));
    el.append(svg('text', { class: 'axis', x: M.left - 8, y: y(t) + 4, 'text-anchor': 'end' }, yFormat(t)));
  }
  const bw = Math.max(2, Math.min(24, slot * 0.7));
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(innerW / 46))));
  bars.forEach((b, i) => {
    const cx = M.left + slot * (i + 0.5);
    const g = svg('g', {
      class: b.future ? 'bar future' : 'bar', tabindex: b.future ? undefined : 0, role: b.future ? undefined : 'img', 'aria-label': b.future ? undefined : b.aria,
      'data-day': b.key, 'data-total': totals[i], 'data-future': b.future ? 'true' : undefined,
    });
    g.append(svg('rect', { class: 'hit', x: M.left + slot * i, y: M.top, width: slot, height: innerH }));
    if (!b.future && !(totals[i] > 0)) g.append(svg('rect', { class: 'zero', x: cx - Math.max(1, bw / 2), y: y(0) - 2, width: Math.max(2, bw), height: 2, rx: 1 }));
    let base = 0;
    const live = b.segments.filter((s) => s.value > 0);
    live.forEach((s, k) => {
      const top = base + s.value;
      const y1 = y(top);
      const y0 = y(base);
      const gap = k > 0 ? 2 : 0; // surface gap between stacked segments
      const hgt = Math.max(1, y0 - y1 - gap);
      const isTop = k === live.length - 1;
      const mark = isTop
        ? svg('path', { class: `mark f${s.cls}`, d: roundedTop(cx - bw / 2, y1, bw, hgt, 4) })
        : svg('rect', { class: `mark f${s.cls}`, x: cx - bw / 2, y: y1, width: bw, height: hgt });
      g.append(mark);
      base = top;
    });
    if (i % every === 0) g.append(svg('text', { class: 'axis', x: cx, y: height - 8, 'text-anchor': 'middle' }, b.label));
    if (b.future) {
      el.append(g);
      return;
    }
    const showTip = (ev) => {
      const box = root.getBoundingClientRect();
      const pt = ev && ev.clientX !== undefined && ev.type !== 'focus' ? { x: ev.clientX - box.left, y: ev.clientY - box.top } : { x: cx, y: y(totals[i]) };
      tip.show(b.title, b.tip, pt.x, pt.y);
    };
    g.addEventListener('pointermove', showTip);
    g.addEventListener('pointerenter', showTip);
    g.addEventListener('pointerleave', () => tip.hide());
    g.addEventListener('focus', showTip);
    g.addEventListener('blur', () => tip.hide());
    el.append(g);
  });
  el.insertBefore(svg('line', { class: 'base', x1: M.left, x2: width - M.right, y1: y(0), y2: y(0) }), el.querySelector('.bar'));
  if (ref) el.append(svg('line', { class: 'ref', x1: M.left, x2: width - M.right, y1: y(ref.value), y2: y(ref.value) }));
  root.prepend(el);
  return root;
}

/**
 * Lines on a time axis with a snapping crosshair.
 * series: [{ name, cls, points: [{x, y}], dashed, area }]
 * refs: [{ y, label }] horizontal reference lines (dashed).
 * xDomain is always the whole billing cycle (shared/cycle.js), whatever the points cover.
 * noDataBefore: x before which there is no data at all (shaded, labelled with `noDataLabel`).
 * vmarks: [{ x, label, title }] vertical dashed marks (a plan change), labelled on the chart; `title` is the hover text.
 */
export function drawLines({ width, height = 240, series, xDomain, yMax, xFormat, yFormat, valueFormat, refs = [], vmarks = [], ariaLabel, xLabelFormat, noDataBefore, noDataLabel }) {
  const innerW = width - M.left - M.right;
  const innerH = height - M.top - M.bottom;
  const maxData = Math.max(yMax || 0, ...series.flatMap((s) => s.points.map((p) => p.y)), ...refs.map((r) => r.y), 0);
  const { ticks, max } = niceTicks(maxData);
  const [x0, x1] = xDomain;
  const x = (v) => M.left + ((v - x0) / Math.max(1, x1 - x0)) * innerW;
  const y = (v) => M.top + innerH - (v / max) * innerH;
  const root = h('div', { class: 'chart-inner' });
  const tip = tooltipFor(root);
  const el = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': ariaLabel, tabindex: 0, 'data-chart-kind': 'lines', 'data-x0': x0, 'data-x1': x1 });
  if (noDataBefore != null && noDataBefore > x0) {
    const bandW = Math.min(innerW, x(Math.min(noDataBefore, x1)) - M.left);
    el.append(svg('rect', { class: 'nodata', x: M.left, y: M.top, width: bandW, height: innerH }));
    if (noDataLabel && bandW > 150) el.append(svg('text', { class: 'axis nodata-label', x: M.left + bandW / 2, y: M.top + innerH / 2, 'text-anchor': 'middle' }, noDataLabel));
  }
  for (const t of ticks) {
    el.append(svg('line', { class: 'grid', x1: M.left, x2: width - M.right, y1: y(t), y2: y(t) }));
    el.append(svg('text', { class: 'axis', x: M.left - 8, y: y(t) + 4, 'text-anchor': 'end' }, yFormat(t)));
  }
  const xt = Math.max(2, Math.min(7, Math.floor(innerW / 80)));
  for (let i = 0; i < xt; i += 1) {
    const v = x0 + ((x1 - x0) * i) / (xt - 1);
    el.append(svg('text', { class: 'axis', x: x(v), y: height - 8, 'text-anchor': i === 0 ? 'start' : i === xt - 1 ? 'end' : 'middle' }, (xLabelFormat || xFormat)(v)));
  }
  for (const r of refs) el.append(svg('line', { class: 'ref', x1: M.left, x2: width - M.right, y1: y(r.y), y2: y(r.y) }));
  const marks = vmarks.filter((m) => m.x >= x0 && m.x <= x1);
  marks.forEach((m, i) => {
    const mx = x(m.x);
    const right = mx > M.left + innerW * 0.6;
    el.append(svg('line', { class: 'vmark', x1: mx, x2: mx, y1: M.top, y2: M.top + innerH, 'data-at': m.x }));
    el.append(svg('text', { class: 'axis vmark-label', x: right ? mx - 5 : mx + 5, y: M.top + 12 + i * 13, 'text-anchor': right ? 'end' : 'start', 'data-at': m.x }, m.label));
  });
  for (const s of series) {
    if (!s.points.length) continue;
    const pts = s.points.map((p) => `${x(p.x).toFixed(1)},${y(p.y).toFixed(1)}`);
    if (s.area) {
      el.append(svg('polygon', { class: `area f${s.cls}`, points: `${x(s.points[0].x).toFixed(1)},${y(0)} ${pts.join(' ')} ${x(s.points[s.points.length - 1].x).toFixed(1)},${y(0)}` }));
    }
    el.append(svg('polyline', {
      class: `line k${s.cls}${s.dashed ? ' dashed' : ''}`, points: pts.join(' '), fill: 'none',
      'data-name': s.name, 'data-xs': s.points.map((p) => p.x).join(','), 'data-ys': s.points.map((p) => p.y).join(','),
    }));
  }
  for (const s of series) {
    if (!s.points.length || s.dashed) continue;
    const last = s.points[s.points.length - 1];
    el.append(svg('circle', { class: `dot f${s.cls}`, cx: x(last.x), cy: y(last.y), r: 4 }));
  }
  const cross = svg('line', { class: 'cross', y1: M.top, y2: M.top + innerH, visibility: 'hidden' });
  el.append(cross);
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort((a, b) => a - b);
  const valueAt = (s, xv) => {
    let found = null;
    for (const p of s.points) {
      if (p.x <= xv) found = p; else break;
    }
    return found;
  };
  let idx = -1;
  const showAt = (i, clientBox) => {
    if (!xs.length) return;
    idx = Math.max(0, Math.min(xs.length - 1, i));
    const xv = xs[idx];
    cross.setAttribute('x1', x(xv));
    cross.setAttribute('x2', x(xv));
    cross.setAttribute('visibility', 'visible');
    const rows = series.map((s) => ({ s, p: valueAt(s, xv) })).filter((r) => r.p)
      .map((r) => ({ cls: r.s.cls, label: r.s.name, value: (valueFormat || yFormat)(r.p.y) }));
    tip.show(xFormat(xv), rows, x(xv), clientBox ? clientBox.y : M.top + innerH / 2);
  };
  const nearest = (clientX) => {
    const box = root.getBoundingClientRect();
    const px = clientX - box.left;
    const v = x0 + ((px - M.left) / innerW) * (x1 - x0);
    let best = 0;
    for (let i = 1; i < xs.length; i += 1) if (Math.abs(xs[i] - v) < Math.abs(xs[best] - v)) best = i;
    return { i: best, y: 0 };
  };
  const hit = svg('rect', { class: 'hit', x: M.left, y: M.top, width: innerW, height: innerH });
  hit.addEventListener('pointermove', (ev) => {
    const n = nearest(ev.clientX);
    showAt(n.i, { y: ev.clientY - root.getBoundingClientRect().top });
  });
  hit.addEventListener('pointerleave', () => { tip.hide(); cross.setAttribute('visibility', 'hidden'); });
  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft') { showAt(idx < 0 ? xs.length - 1 : idx - 1); ev.preventDefault(); }
    if (ev.key === 'ArrowRight') { showAt(idx < 0 ? 0 : idx + 1); ev.preventDefault(); }
    if (ev.key === 'Escape') { tip.hide(); cross.setAttribute('visibility', 'hidden'); }
  });
  el.addEventListener('blur', () => { tip.hide(); cross.setAttribute('visibility', 'hidden'); });
  el.append(hit);
  // after the crosshair's hit area, so the mark answers the pointer: the hover text of a plan change
  for (const m of marks) {
    el.append(svg('rect', { class: 'vmark-hit', x: x(m.x) - 5, y: M.top, width: 10, height: innerH, 'data-at': m.x }, svg('title', null, m.title || m.label)));
  }
  root.prepend(el);
  return root;
}

/** A single 100 % stacked bar: shares = [{ cls, value, label }]. */
export function drawShareBar({ width, shares, ariaLabel }) {
  const height = 16;
  const total = shares.reduce((s, x) => s + x.value, 0) || 1;
  const el = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': ariaLabel });
  let x = 0;
  shares.forEach((s, i) => {
    const w = (s.value / total) * width;
    if (w <= 0) return;
    const gap = i < shares.length - 1 ? 2 : 0;
    el.append(svg('rect', { class: `f${s.cls}`, x, y: 0, width: Math.max(1, w - gap), height, rx: 3 }));
    x += w;
  });
  return el;
}
