/* 轻量 SVG 图表引擎：折线 / 面积 / 区间带 / 柱状 / 散点气泡 / 雷达
   无第三方依赖，支持响应式重绘与十字光标 Tooltip */

const NS = 'http://www.w3.org/2000/svg';

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function niceTicks(min, max, count = 5) {
  if (min === max) {
    return { ticks: [min], niceMin: min, niceMax: max };
  }
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  let step;
  if (norm < 1.5) step = 1;
  else if (norm < 3) step = 2;
  else if (norm < 7) step = 5;
  else step = 10;
  step *= mag;
  const niceMin = Math.floor(min / step) * step;
  const niceMax = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = niceMin; v <= niceMax + step * 1e-6; v += step) ticks.push(Math.round(v / step) * step);
  return { ticks, niceMin, niceMax, step };
}

class ChartRenderer {
  constructor(el, config) {
    this.el = el;
    this.cfg = config;
    this.width = 0;
    this.height = config.height || 300;
    this._resize = null;
  }

  destroy() {
    if (this.ro) {
      this.ro.disconnect();
      this.ro = null;
    }
    if (this._resize) {
      window.clearTimeout(this._resize);
      this._resize = null;
    }
  }

  measure() {
    const w = this.el.clientWidth || this.el.getBoundingClientRect().width || 640;
    return Math.max(280, w);
  }

  render() {
    const w = this.measure();
    if (w === this.width && this.svg && !this.forceRerender) return;
    this.width = w;
    this.draw();
  }

  draw() {
    const cfg = this.cfg;
    const W = this.width;
    const H = this.height;
    const series = (cfg.series || []).filter((s) => s && s.data && s.data.length);
    const hasRight = series.some((s) => s.axis === 'right');
    const pad = Object.assign({ t: 16, r: hasRight ? 52 : 18, b: 34, l: 52 }, cfg.pad);
    const iw = Math.max(20, W - pad.l - pad.r);
    const ih = Math.max(20, H - pad.t - pad.b);

    // x 值域
    let xMin = Infinity;
    let xMax = -Infinity;
    for (const s of series) {
      for (const p of s.data) {
        if (typeof p.x === 'number') {
          xMin = Math.min(xMin, p.x);
          xMax = Math.max(xMax, p.x);
        }
      }
    }
    if (!Number.isFinite(xMin)) {
      xMin = 0;
      xMax = 1;
    }
    if (cfg.xMin !== undefined) xMin = cfg.xMin;
    if (cfg.xMax !== undefined) xMax = cfg.xMax;

    // 左右两轴的 y 值域
    const rangeOf = (isRight) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of series) {
        if ((s.axis === 'right') !== isRight) continue;
        for (const p of s.data) {
          const vs = [p.y, p.lo, p.hi].filter((v) => typeof v === 'number' && Number.isFinite(v));
          for (const v of vs) {
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
          }
        }
      }
      if (!Number.isFinite(lo)) {
        lo = 0;
        hi = 1;
      }
      const zeroBase = isRight ? (cfg.y2ZeroBase !== undefined ? cfg.y2ZeroBase : cfg.zeroBase) : cfg.zeroBase;
      const fMin = isRight ? cfg.y2Min : cfg.yMin;
      const fMax = isRight ? cfg.y2Max : cfg.yMax;
      const padV = (hi - lo) * 0.08 || 1;
      if (fMin === undefined) lo = zeroBase ? Math.min(0, lo) : lo - padV;
      if (fMax === undefined) hi += padV;
      if (fMin !== undefined) lo = fMin;
      if (fMax !== undefined) hi = fMax;
      if (lo === hi) {
        lo -= 1;
        hi += 1;
      }
      const t = niceTicks(lo, hi, (isRight ? cfg.y2Ticks : cfg.yTicks) || 5);
      return { min: t.niceMin, max: t.niceMax, ticks: t.ticks };
    };
    const R1 = rangeOf(false);
    const R2 = hasRight ? rangeOf(true) : R1;

    const xIsCat = cfg.xType === 'category';
    const xs = (v) => {
      if (xIsCat) {
        const idx = Number(v);
        const n = cfg.xCategories ? cfg.xCategories.length : Math.max(2, xMax + 1);
        const band = iw / n;
        return pad.l + band * (idx + 0.5);
      }
      if (xMax === xMin) return pad.l + iw / 2;
      return pad.l + ((v - xMin) / (xMax - xMin)) * iw;
    };
    const mkY = (R) => (v) => pad.t + ih - ((v - R.min) / (R.max - R.min)) * ih;
    const ys = mkY(R1);
    const ys2 = mkY(R2);
    const yOf = (s) => (s.axis === 'right' ? ys2 : ys);

    const parts = [];
    parts.push(`<svg class="c-svg" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="xMidYMid meet" role="img">`);

    // 网格 + Y 轴刻度
    parts.push(`<g class="c-grid">`);
    for (const t of R1.ticks) {
      const y = ys(t);
      parts.push(`<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${pad.l + iw}" y2="${y.toFixed(1)}" stroke="#e8edf3" stroke-width="1"/>`);
      const label = cfg.yFmt ? cfg.yFmt(t) : smartNum(t);
      parts.push(`<text x="${pad.l - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#94a3b8">${escapeHtml(label)}</text>`);
    }
    if (hasRight) {
      for (const t of R2.ticks) {
        const y = ys2(t);
        const label = cfg.y2Fmt ? cfg.y2Fmt(t) : smartNum(t);
        parts.push(`<text x="${pad.l + iw + 8}" y="${(y + 4).toFixed(1)}" text-anchor="start" font-size="11" fill="#f59e0b">${escapeHtml(label)}</text>`);
      }
    }
    parts.push(`</g>`);

    // X 轴
    if (cfg.xCategories) {
      const n = cfg.xCategories.length;
      for (let i = 0; i < n; i++) {
        const x = xs(i);
        const stepLabel = Math.ceil(n / Math.max(4, Math.floor(iw / 58)));
        if (i % stepLabel === 0) {
          parts.push(`<text x="${x.toFixed(1)}" y="${pad.t + ih + 18}" text-anchor="middle" font-size="11" fill="#94a3b8">${escapeHtml(cfg.xCategories[i])}</text>`);
        }
      }
    } else {
      const xt = niceTicks(xMin, xMax, Math.max(3, Math.floor(iw / 90)));
      for (const t of xt.ticks) {
        if (t < xMin - 1e-9 || t > xMax + 1e-9) continue;
        const x = xs(t);
        const label = cfg.xFmt ? cfg.xFmt(t) : smartNum(t);
        parts.push(`<text x="${x.toFixed(1)}" y="${pad.t + ih + 18}" text-anchor="middle" font-size="11" fill="#94a3b8">${escapeHtml(label)}</text>`);
      }
    }
    parts.push(`<line x1="${pad.l}" y1="${pad.t + ih}" x2="${pad.l + iw}" y2="${pad.t + ih}" stroke="#cbd5e1" stroke-width="1"/>`);
    parts.push(`<line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ih}" stroke="#cbd5e1" stroke-width="1"/>`);

    // 轴标题
    if (cfg.yLabel) {
      parts.push(`<text transform="translate(12,${pad.t + ih / 2}) rotate(-90)" text-anchor="middle" font-size="11" fill="#64748b">${escapeHtml(cfg.yLabel)}</text>`);
    }
    if (cfg.xLabel) {
      parts.push(`<text x="${pad.l + iw / 2}" y="${H - 3}" text-anchor="middle" font-size="11" fill="#64748b">${escapeHtml(cfg.xLabel)}</text>`);
    }

    // 参考线
    for (const m of cfg.vLines || []) {
      const x = xs(m.x);
      parts.push(`<line x1="${x.toFixed(1)}" y1="${pad.t}" x2="${x.toFixed(1)}" y2="${pad.t + ih}" stroke="${m.color || '#f59e0b'}" stroke-width="1" stroke-dasharray="${m.dash || '4 3'}"/>`);
      if (m.label) {
        parts.push(`<text x="${x + 4}" y="${pad.t + 11}" font-size="10" fill="${m.color || '#f59e0b'}">${escapeHtml(m.label)}</text>`);
      }
    }
    for (const m of cfg.hLines || []) {
      const y = (m.axis === 'right' ? ys2 : ys)(m.y);
      parts.push(`<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${pad.l + iw}" y2="${y.toFixed(1)}" stroke="${m.color || '#f59e0b'}" stroke-width="1" stroke-dasharray="${m.dash || '4 3'}"/>`);
      if (m.label) {
        parts.push(`<text x="${pad.l + 4}" y="${(y - 4).toFixed(1)}" font-size="10" fill="${m.color || '#f59e0b'}">${escapeHtml(m.label)}</text>`);
      }
    }

    // 数据系列
    for (const s of series) {
      const color = s.color || '#0d9488';
      const type = s.type || 'line';
      const yy = yOf(s);
      const baseR = s.axis === 'right' ? R2 : R1;
      if (type === 'band') {
        let d = '';
        const pts = s.data;
        for (let i = 0; i < pts.length; i++) d += (i ? 'L' : 'M') + xs(pts[i].x).toFixed(1) + ',' + yy(pts[i].hi).toFixed(1);
        for (let i = pts.length - 1; i >= 0; i--) d += 'L' + xs(pts[i].x).toFixed(1) + ',' + yy(pts[i].lo).toFixed(1);
        parts.push(`<path d="${d}Z" fill="${color}" fill-opacity="${s.fillOpacity ?? 0.14}" stroke="none"/>`);
      } else if (type === 'bar') {
        const n = s.data.length;
        const bw = (iw / Math.max(n, 1)) * (s.barWidth || 0.62);
        const zero = cfg.zeroBase === false ? baseR.min : 0;
        for (const p of s.data) {
          const y0 = yy(zero);
          const y1 = yy(p.y);
          const top = Math.min(y0, y1);
          const h = Math.abs(y1 - y0);
          parts.push(`<rect x="${(xs(p.x) - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0.5, h).toFixed(1)}" fill="${color}" rx="2" fill-opacity="${s.fillOpacity ?? 1}"/>`);
        }
      } else if (type === 'scatter' || type === 'bubble') {
        for (const p of s.data) {
          const r = type === 'bubble' ? (p.r ? Math.max(2, Math.min(26, p.r)) : 5) : 4;
          parts.push(`<circle cx="${xs(p.x).toFixed(1)}" cy="${yy(p.y).toFixed(1)}" r="${r.toFixed(1)}" fill="${color}" fill-opacity="${s.fillOpacity ?? 0.35}" stroke="${color}" stroke-width="1.2"/>`);
          if (p.label) {
            parts.push(`<text x="${xs(p.x).toFixed(1)}" y="${(yy(p.y) - r - 5).toFixed(1)}" text-anchor="middle" font-size="10" fill="#475569">${escapeHtml(p.label)}</text>`);
          }
        }
      } else if (type === 'area') {
        let d = '';
        for (let i = 0; i < s.data.length; i++) d += (i ? 'L' : 'M') + xs(s.data[i].x).toFixed(1) + ',' + yy(s.data[i].y).toFixed(1);
        const base = yy(cfg.zeroBase === false ? baseR.min : Math.max(baseR.min, 0));
        d += `L${xs(s.data[s.data.length - 1].x).toFixed(1)},${base.toFixed(1)}L${xs(s.data[0].x).toFixed(1)},${base.toFixed(1)}Z`;
        parts.push(`<path d="${d}" fill="${color}" fill-opacity="${s.fillOpacity ?? 0.12}" stroke="none"/>`);
        let dl = '';
        for (let i = 0; i < s.data.length; i++) dl += (i ? 'L' : 'M') + xs(s.data[i].x).toFixed(1) + ',' + yy(s.data[i].y).toFixed(1);
        parts.push(`<path d="${dl}" fill="none" stroke="${color}" stroke-width="${s.width || 2}" stroke-linejoin="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>`);
      } else {
        let d = '';
        for (let i = 0; i < s.data.length; i++) d += (i ? 'L' : 'M') + xs(s.data[i].x).toFixed(1) + ',' + yy(s.data[i].y).toFixed(1);
        parts.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${s.width || 2}" stroke-linejoin="round" stroke-linecap="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}${s.opacity ? ` stroke-opacity="${s.opacity}"` : ''}/>`);
        if (s.showPoints) {
          for (const p of s.data) {
            parts.push(`<circle cx="${xs(p.x).toFixed(1)}" cy="${yy(p.y).toFixed(1)}" r="2.6" fill="#fff" stroke="${color}" stroke-width="1.5"/>`);
          }
        }
      }
    }

    // 标注
    for (const a of cfg.annotations || []) {
      const x = xs(a.x);
      const y = (a.axis === 'right' ? ys2 : ys)(a.y);
      if (a.type === 'text') {
        parts.push(`<text x="${(x + (a.dx || 0)).toFixed(1)}" y="${(y + (a.dy || -8)).toFixed(1)}" text-anchor="${a.anchor || 'middle'}" font-size="11" font-weight="600" fill="${a.color || '#0f172a'}">${escapeHtml(a.text)}</text>`);
      } else if (a.type === 'cross') {
        const r = a.size || 5;
        parts.push(`<path d="M${x - r},${y}M${x + r},${y}M${x},${y - r}M${x},${y + r}" stroke="${a.color}" stroke-width="2.5"/>`);
      } else {
        parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${a.size || 4}" fill="${a.color}"/>`);
      }
    }

    // 十字光标层
    parts.push(`<line class="c-cursor" x1="0" y1="${pad.t}" x2="0" y2="${pad.t + ih}" stroke="#94a3b8" stroke-width="1" stroke-dasharray="3 3" opacity="0"/>`);
    for (const s of series) {
      if (s.type === 'band') continue;
      parts.push(`<circle class="c-dot" r="3.5" fill="#fff" stroke="${s.color}" stroke-width="2" opacity="0"/>`);
    }
    parts.push(`<rect class="c-hit" x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}" fill="transparent"/>`);
    parts.push('</svg>');

    // 图例
    let legendHtml = '';
    if (cfg.legend !== false && series.length) {
      legendHtml = `<div class="c-legend">` + series
        .filter((s) => s.name && s.type !== 'band')
        .map((s) => {
          const swatch = s.type === 'bar'
            ? `<i style="background:${s.color};border-radius:2px"></i>`
            : s.type === 'scatter' || s.type === 'bubble'
              ? `<i style="background:${s.color};border-radius:50%;width:8px;height:8px"></i>`
              : `<i style="background:${s.color}"></i>`;
          return `<span>${swatch}${escapeHtml(s.name)}</span>`;
        }).join('') + `</div>`;
    }

    this.el.innerHTML = parts.join('') + legendHtml + `<div class="c-tip"></div>`;
    this.svg = this.el.querySelector('svg');
    this.tip = this.el.querySelector('.c-tip');
    this.bindCursor(series, xs, ys, ys2, pad, ih, iw, xIsCat);
  }

  bindCursor(series, xs, ys, ys2, pad, ih, iw, xIsCat) {
    const yOf = (s) => (s.axis === 'right' ? ys2 : ys);
    const svg = this.svg;
    if (!svg) return;
    const hit = svg.querySelector('.c-hit');
    const cursor = svg.querySelector('.c-cursor');
    const dots = Array.from(svg.querySelectorAll('.c-dot'));
    const tip = this.tip;
    const useSeries = series.filter((s) => s.type !== 'band');

    hit.addEventListener('mousemove', (ev) => {
      const rect = svg.getBoundingClientRect();
      const scale = rect.width / this.width;
      const mx = (ev.clientX - rect.left) / scale;
      if (mx < pad.l || mx > pad.l + iw) return;
      // 找一个 series 作为 x 参照
      const ref = useSeries[0];
      if (!ref) return;
      let best = null;
      let bestD = Infinity;
      for (const p of ref.data) {
        const d = Math.abs(xs(p.x) - mx);
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
      if (!best) return;
      const cx = xs(best.x);
      cursor.setAttribute('x1', cx);
      cursor.setAttribute('x2', cx);
      cursor.setAttribute('opacity', '1');
      let di = 0;
      const rows = [];
      for (const s of useSeries) {
        let p = null;
        let pd = Infinity;
        for (const q of s.data) {
          const d = Math.abs(xs(q.x) - cx);
          if (d < pd) {
            pd = d;
            p = q;
          }
        }
        if (!p) continue;
        const dot = dots[di++];
        if (dot) {
          dot.setAttribute('cx', xs(p.x));
          dot.setAttribute('cy', yOf(s)(p.y));
          dot.setAttribute('opacity', '1');
        }
        const label = s.tipFmt ? s.tipFmt(p) : `${s.name}：` + smartNum(p.y);
        rows.push(`<div><i style="background:${s.color}"></i><b>${escapeHtml(label)}</b></div>`);
      }
      const title = this.cfg.tipTitle ? this.cfg.tipTitle(best) : (xIsCat && this.cfg.xCategories ? this.cfg.xCategories[best.x] : smartNum(best.x));
      tip.innerHTML = `<div class="c-tip-h">${escapeHtml(title)}</div>` + rows.join('');
      tip.classList.add('on');
      const lx = cx + 12;
      tip.style.left = lx + 'px';
      tip.style.top = pad.t + 'px';
      if (lx > this.width - 150) tip.style.left = cx - 150 + 'px';
    });

    hit.addEventListener('mouseleave', () => {
      cursor.setAttribute('opacity', '0');
      dots.forEach((d) => d.setAttribute('opacity', '0'));
      tip.classList.remove('on');
    });
  }
}

function smartNum(v) {
  const abs = Math.abs(v);
  if (abs >= 1e8) return (v / 1e8).toFixed(1) + '亿';
  if (abs >= 1e4) return (v / 1e4).toFixed(1) + '万';
  if (abs >= 100) return Math.round(v).toString();
  if (abs >= 1) return v.toFixed(1);
  if (abs === 0) return '0';
  return v.toFixed(2);
}

/** 渲染折线类图表，返回控制器（含 destroy） */
export function renderChart(el, config) {
  const r = new ChartRenderer(el, config);
  r.forceRerender = true;
  r.render();
  let tid = null;
  const ro = new ResizeObserver(() => {
    window.clearTimeout(tid);
    tid = window.setTimeout(() => {
      r.forceRerender = true;
      r.render();
    }, 90);
  });
  ro.observe(el);
  r.ro = ro;
  return {
    destroy() {
      ro.disconnect();
      window.clearTimeout(tid);
    },
  };
}

/** 雷达图 */
export function renderRadar(el, config) {
  const size = config.size || 300;
  const axes = config.axes;
  const n = axes.length;
  const cx = size / 2;
  const cy = size / 2 + 6;
  const R = size / 2 - 44;
  const max = config.max || 100;
  const parts = [];
  parts.push(`<svg viewBox="0 0 ${size} ${size}" width="100%" height="${size}" preserveAspectRatio="xMidYMid meet">`);
  // 网格环
  const rings = config.rings || 4;
  for (let i = rings; i >= 1; i--) {
    const rr = (R * i) / rings;
    const pts = [];
    for (let k = 0; k < n; k++) {
      const a = -Math.PI / 2 + (2 * Math.PI * k) / n;
      pts.push(`${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`);
    }
    parts.push(`<polygon points="${pts.join(' ')}" fill="${i === rings ? '#f8fafc' : 'none'}" stroke="#e2e8f0" stroke-width="1"/>`);
  }
  // 轴与标签
  for (let k = 0; k < n; k++) {
    const a = -Math.PI / 2 + (2 * Math.PI * k) / n;
    parts.push(`<line x1="${cx}" y1="${cy}" x2="${(cx + R * Math.cos(a)).toFixed(1)}" y2="${(cy + R * Math.sin(a)).toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>`);
    const lx = cx + (R + 22) * Math.cos(a);
    const ly = cy + (R + 22) * Math.sin(a);
    const anchor = Math.abs(Math.cos(a)) < 0.3 ? 'middle' : Math.cos(a) > 0 ? 'start' : 'end';
    parts.push(`<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${anchor}" font-size="11" fill="#475569">${escapeHtml(axes[k].name)}</text>`);
    if (axes[k].max !== undefined) continue;
  }
  // 数据
  for (const s of config.series) {
    const pts = [];
    for (let k = 0; k < n; k++) {
      const a = -Math.PI / 2 + (2 * Math.PI * k) / n;
      const rr = (R * Math.max(0, Math.min(max, s.values[k] ?? 0))) / max;
      pts.push(`${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`);
    }
    parts.push(`<polygon points="${pts.join(' ')}" fill="${s.color}" fill-opacity="${s.fillOpacity ?? 0.14}" stroke="${s.color}" stroke-width="2"/>`);
    for (const p of pts) {
      const [x, y] = p.split(',');
      parts.push(`<circle cx="${x}" cy="${y}" r="3" fill="${s.color}"/>`);
    }
  }
  parts.push('</svg>');
  if (config.legend !== false) {
    parts.push(`<div class="c-legend">` + config.series.map((s) => `<span><i style="background:${s.color}"></i>${escapeHtml(s.name)}</span>`).join('') + `</div>`);
  }
  el.innerHTML = parts.join('');
}
