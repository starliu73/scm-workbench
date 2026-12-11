/* 一些可复用的小工具，减少各模块里的重复代码 */

export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

/** KPI 卡片组：items = [{label, value, sub, cls}] */
export function kpiGroup(items) {
  return `<div class="kpis">` + items.map((k) => `
    <div class="kpi ${k.cls || 't'}">
      <div class="lb">${k.label}</div>
      <div class="vl">${k.value}</div>
      ${k.sub ? `<div class="sf">${k.sub}</div>` : ''}
    </div>`).join('') + `</div>`;
}

export function note(text, kind) {
  return `<div class="note ${kind || ''}">${text}</div>`;
}

export function tipList(items) {
  return `<ul class="tips">` + items.map((t) => `<li>${t}</li>`).join('') + `</ul>`;
}

export function card(title, hint, body, extraClass) {
  const h = title
    ? `<div class="card-h"><h3>${title}${hint ? ` <span class="hint">${hint}</span>` : ''}</h3></div>`
    : '';
  return `<div class="card ${extraClass || ''}">${h}${body}</div>`;
}

/** 表单变化时统一触发（含 range 的拖动） */
export function onInputs(root, cb) {
  root.addEventListener('input', (e) => {
    if (e.target.matches('input,select,textarea')) cb(e);
  });
  root.addEventListener('change', (e) => {
    if (e.target.matches('input,select,textarea')) cb(e);
  });
}

/** 分段线性打分：pts = [[值, 分数], ...]，按 x 递增排列 */
export function interpScore(x, pts) {
  if (x <= pts[0][0]) return pts[0][1];
  if (x >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return 0;
}

export function svgIcon(path) {
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
}
