import { renderChart } from '../charts.js';
import { fmt, fmtInt, makeRng } from '../utils.js';
import { kpiGroup, note, tipList } from '../ui.js';
import { store, readForm } from '../store.js';
import { downloadFile, toCsv } from '../utils.js';

const SAMPLE = `乌鲁木齐,700,60,1200
哈尔滨,1750,60,1800
沈阳,1700,250,2100
北京,1500,350,5200
天津,1520,380,2600
青岛,1650,400,2300
郑州,1350,520,3100
西安,1150,550,2400
南京,1620,660,3300
上海,1750,700,6800
杭州,1720,760,4200
成都,1000,750,2900
武汉,1450,750,3600
重庆,1100,800,2500
福州,1700,930,1600
长沙,1450,900,2200
厦门,1650,980,1900
昆明,1050,1020,1400
广州,1550,1080,5600
深圳,1600,1110,4800`;

const D2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const DD = (a, b) => Math.sqrt(D2(a, b));

/** Weiszfeld 迭代：求加权中位点，使 Σ w·||p-c|| 最小 */
function weiszfeld(pts) {
  if (!pts.length) return { x: 0, y: 0 };
  if (pts.length === 1) return { x: pts[0].x, y: pts[0].y };
  const tw = pts.reduce((s, p) => s + p.w, 0) || 1;
  let cx = pts.reduce((s, p) => s + p.w * p.x, 0) / tw;
  let cy = pts.reduce((s, p) => s + p.w * p.y, 0) / tw;
  for (let it = 0; it < 120; it++) {
    let sn = 0;
    let sx = 0;
    let sy = 0;
    let hit = null;
    for (const p of pts) {
      const d = DD(p, { x: cx, y: cy });
      if (d < 1e-7) {
        hit = p;
        break;
      }
      const u = p.w / d;
      sn += u;
      sx += u * p.x;
      sy += u * p.y;
    }
    if (hit) {
      cx = hit.x;
      cy = hit.y;
      break;
    }
    const nx = sx / sn;
    const ny = sy / sn;
    if (Math.abs(nx - cx) < 1e-7 && Math.abs(ny - cy) < 1e-7) {
      cx = nx;
      cy = ny;
      break;
    }
    cx = nx;
    cy = ny;
  }
  return { x: cx, y: cy };
}

function kmeans(pts, k, rng) {
  const n = pts.length;
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  let centers = order.slice(0, k).map((i) => ({ x: pts[i].x, y: pts[i].y }));
  const assign = new Array(n).fill(0);
  for (let it = 0; it < 40; it++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bd = Infinity;
      for (let c = 0; c < k; c++) {
        const d = D2(pts[i], centers[c]);
        if (d < bd) {
          bd = d;
          best = c;
        }
      }
      if (assign[i] !== best) {
        assign[i] = best;
        changed = true;
      }
    }
    for (let c = 0; c < k; c++) {
      const g = [];
      for (let i = 0; i < n; i++) if (assign[i] === c) g.push(pts[i]);
      if (g.length) centers[c] = weiszfeld(g);
    }
    if (!changed) break;
  }
  return { centers, assign };
}

function solveK(pts, k, rng) {
  let best = null;
  for (let restart = 0; restart < 15; restart++) {
    const { centers, assign } = kmeans(pts, k, rng);
    // 用加权距离重新分配一次（k-means 用的是平方距离）
    const a2 = assign.slice();
    for (let i = 0; i < pts.length; i++) {
      let bi = 0;
      let bd = Infinity;
      for (let c = 0; c < k; c++) {
        const d = DD(pts[i], centers[c]);
        if (d < bd) {
          bd = d;
          bi = c;
        }
      }
      a2[i] = bi;
    }
    for (let c = 0; c < k; c++) {
      const g = [];
      for (let i = 0; i < pts.length; i++) if (a2[i] === c) g.push(pts[i]);
      if (g.length) centers[c] = weiszfeld(g);
    }
    let td = 0;
    for (let i = 0; i < pts.length; i++) td += pts[i].w * DD(pts[i], centers[a2[i]]);
    if (!best || td < best.td) best = { centers, assign: a2, td };
  }
  return best;
}

function parsePts(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const c = raw.trim().split(/[,，\t]/).map((s) => s.trim()).filter((s) => s.length);
    if (c.length < 4) continue;
    const x = Number(c[1]);
    const y = Number(c[2]);
    const w = Number(c[3]);
    if (![x, y, w].every(Number.isFinite)) continue;
    out.push({ name: c[0], x, y, w });
  }
  return out;
}

let C = { map: null, cmp: null };
let RESULTS = {};

function render() {
  const form = document.getElementById('nw-form');
  const v = readForm(form);
  store.set('nw', v);
  const pts = parsePts(document.getElementById('nw-data').value);
  if (pts.length < 3) {
    document.getElementById('nw-warn').innerHTML = note('请至少输入 3 个需求点。格式：<b>名称,X坐标,Y坐标,年货运量(吨)</b>，每行一个。', 'w');
    return;
  }
  document.getElementById('nw-warn').innerHTML = '';
  const rate = v.rate;
  const fixed = v.fixed;
  const totalW = pts.reduce((s, p) => s + p.w, 0);
  const rng = makeRng(20261021);

  // 单仓重心法
  const single = weiszfeld(pts);
  let td1 = 0;
  for (const p of pts) td1 += p.w * DD(p, single);

  RESULTS = {};
  const rows = [['仓库数', '总吨公里', '平均运距(km)', '最远客户(km)', '年运输成本(万)', '固定成本(万)', '年总成本(万)']];
  for (let k = 1; k <= 5; k++) {
    const r = k === 1 ? { centers: [single], assign: pts.map(() => 0), td: td1 } : solveK(pts, k, rng);
    let maxd = 0;
    for (let i = 0; i < pts.length; i++) maxd = Math.max(maxd, DD(pts[i], r.centers[r.assign[i]]));
    const trans = (r.td * rate) / 10000;
    const obj = { k, td: r.td, avg: r.td / totalW, maxd, trans, fixed: fixed * k, total: trans + fixed * k, centers: r.centers, assign: r.assign };
    RESULTS[k] = obj;
    rows.push([k, fmtInt(r.td), fmt(obj.avg, 0), fmt(maxd, 0), fmt(trans, 1), fmt(fixed * k, 0), fmt(obj.total, 1)]);
  }
  const arr = Object.values(RESULTS).sort((a, b) => a.total - b.total);
  const bestK = arr[0].k;
  const cur = RESULTS[v.k] || RESULTS[bestK];

  document.getElementById('nw-kpi').innerHTML = kpiGroup([
    { label: `最优仓库数`, value: bestK + '<span style="font-size:13px;color:var(--muted)"> 个</span>', sub: `年总成本 ¥${fmt(arr[0].total, 1)} 万`, cls: 't' },
    { label: `当前方案（${cur.k} 仓）总吨公里`, value: fmtInt(cur.td), sub: `平均运距 ${fmt(cur.avg, 0)} km`, cls: 'i' },
    { label: '年运输成本', value: '¥' + fmt(cur.trans, 1) + '<span style="font-size:12px;color:var(--muted)"> 万</span>', sub: `费率 ¥${rate}/吨公里`, cls: 'a' },
    { label: '年固定成本', value: '¥' + fmt(cur.fixed, 0) + '<span style="font-size:12px;color:var(--muted)"> 万</span>', sub: `${cur.k} 个仓库 × ¥${fixed} 万`, cls: 'p' },
    { label: '最远客户距离', value: fmt(cur.maxd, 0) + '<span style="font-size:12px;color:var(--muted)"> km</span>', sub: `影响最长承诺时效`, cls: 'd' },
  ]);

  // 布局图
  const pal = ['#0d9488', '#2563eb', '#f59e0b', '#dc2626', '#7c3aed'];
  const series = [];
  for (let c = 0; c < cur.k; c++) {
    const g = pts.filter((p, i) => cur.assign[i] === c);
    const r = Math.max(4, Math.min(16, 3 + Math.sqrt(g.reduce((s, p) => s + p.w, 0) / 25)));
    series.push({
      name: `仓 ${c + 1} 覆盖（${g.length} 点）`,
      type: 'bubble',
      color: pal[c % 5],
      data: g.map((p) => ({ x: p.x, y: p.y, r })),
      fillOpacity: 0.55,
    });
  }
  const ann = [];
  for (let c = 0; c < cur.k; c++) {
    const ct = cur.centers[c];
    ann.push({ type: 'cross', x: ct.x, y: ct.y, color: pal[c % 5], size: 8 });
    ann.push({ type: 'text', x: ct.x, y: ct.y, text: `W${c + 1}`, color: pal[c % 5], dy: -12 });
  }
  if (C.map) C.map.destroy();
  C.map = renderChart(document.getElementById('nw-map'), {
    height: 360,
    series,
    annotations: ann,
    xFmt: (t) => fmt(t, 0),
    yFmt: (t) => fmt(t, 0),
    xLabel: 'X 坐标（公里）',
    yLabel: 'Y 坐标（公里）',
    zeroBase: false,
  });
  // 成本对比
  const ks = [1, 2, 3, 4, 5];
  if (C.cmp) C.cmp.destroy();
  C.cmp = renderChart(document.getElementById('nw-cmp'), {
    height: 280,
    series: [
      { name: '年运输成本', type: 'bar', color: '#0d9488', data: ks.map((k, i) => ({ x: i - 0.19, y: RESULTS[k].trans })), fillOpacity: 0.85, barWidth: 0.34 },
      { name: '年固定成本', type: 'bar', color: '#f59e0b', data: ks.map((k, i) => ({ x: i + 0.19, y: RESULTS[k].fixed })), fillOpacity: 0.85, barWidth: 0.34 },
      { name: '年总成本', type: 'line', color: '#dc2626', data: ks.map((k, i) => ({ x: i, y: RESULTS[k].total })), width: 2.4 },
    ],
    xCategories: ks.map((k) => k + ' 仓'),
    xType: 'category',
    yFmt: (t) => fmt(t, 0) + '万',
    yLabel: '年成本（万元）',
    zeroBase: true,
  });

  document.getElementById('nw-table').innerHTML = `
    <table>
      <thead><tr>${rows[0].map((t, i) => `<th class="${i === 0 ? 'txt' : ''}">${t}</th>`).join('')}</tr></thead>
      <tbody>${rows.slice(1).map((r, idx) => `
        <tr>${r.map((t, i) => `<td class="${i === 0 ? 'txt' : ''}">${i === 0 ? `<b>${t}</b>${Number(t) === bestK ? ' <span class="badge b-a">最优</span>' : ''}` : t}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`;

  // 分配明细
  const arows = [['需求点', 'X', 'Y', '年货量(吨)', '归属仓库', '运距(km)', '吨公里', '年运费(元)']];
  pts.forEach((p, i) => {
    const c = cur.assign[i];
    const d = DD(p, cur.centers[c]);
    arows.push([p.name, p.x, p.y, fmtInt(p.w), `W${c + 1}`, fmt(d, 0), fmtInt(p.w * d), fmtInt(p.w * d * rate)]);
  });
  document.getElementById('nw-alloc').innerHTML = `
    <table>
      <thead><tr>${arows[0].map((t, i) => `<th class="${i === 0 || i === 4 ? 'txt' : ''}">${t}</th>`).join('')}</tr></thead>
      <tbody>${arows.slice(1).map((r, i) => `
        <tr>${r.map((t, j) => `<td class="${j === 0 || j === 4 ? 'txt' : ''}">${j === 4 ? `<span style="color:${pal[(cur.assign[i]) % 5]};font-weight:600">${t}</span>` : t}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><td class="txt">合计</td><td></td><td></td><td>${fmtInt(totalW)}</td><td></td><td></td><td>${fmtInt(cur.td)}</td><td>${fmtInt(cur.td * rate)}</td></tr></tfoot>
    </table>`;

  const tips = [];
  tips.push(`重心法给出的<b>单仓最优位置</b>是 (${fmt(single.x, 0)}, ${fmt(single.y, 0)})，总吨公里 ${fmtInt(td1)}。这是只建一个仓时的理论最优——注意它未必落在任何现有城市上，实际选址还要叠加地价、人力、政策与可用仓库资源。`);
  const save = (RESULTS[1].total - arr[0].total);
  tips.push(`计入仓库固定成本（每个 ¥${fixed} 万/年）后，<b>最优是 ${bestK} 个仓</b>，年总成本 ¥${fmt(arr[0].total, 1)} 万，比单仓方案 ${save >= 0 ? `节省 ¥${fmt(save, 1)} 万（${((save / RESULTS[1].total) * 100).toFixed(1)}%）` : '更贵'}。把固定成本改大，最优仓数会自动减少——这正是仓网规划的核心权衡。`);
  const marg = [];
  for (let k = 2; k <= 5; k++) marg.push(RESULTS[k - 1].trans - RESULTS[k].trans);
  const mi = marg.findIndex((m) => m < fixed);
  const margTxt = `运输成本的边际改善：<b>${marg.map((m) => '¥' + fmt(m, 1) + '万').join(' → ')}</b>（每多开一个仓带来的运费节省）。`;
  if (mi >= 0) tips.push(`${margTxt}边际收益递减明显：<b>开到第 ${mi + 2} 个仓时，省下的运费（¥${fmt(marg[mi], 1)} 万）已经低于一个仓的固定成本（¥${fmt(fixed, 0)} 万）</b>，再往上加仓就不划算了。`);
  else tips.push(`${margTxt}当前固定成本下 5 仓内运费节省仍大于固定成本，可继续评估更激进的仓网，但别忘了仓越多、安全库存总量也越高。`);
  tips.push(`最远客户距离 ${fmt(cur.maxd, 0)} km。若承诺时效是 48 小时，可反推是否需要增设前置仓；<b>时效约束往往比成本更能决定仓网结构</b>。`);
  tips.push('<b>模型边界：</b>重心法假设运价与距离成正比、只考虑 outbound 干线运输。真实规划还要加： inbound 进仓运输、仓内作业成本、库存风险共担（仓越多安全库存越高）、退换货逆向物流、以及各仓的产能上限。做最终决策时把这些加进固定成本里再跑一次。');
  document.getElementById('nw-tips').innerHTML = tipList(tips);

  document.getElementById('nw-export').onclick = () => {
    downloadFile('网络选址优化结果.csv', '\ufeff' + toCsv(rows.concat([]).concat(arows)), 'text/csv;charset=utf-8');
  };
}

export default {
  title: '网络选址优化',
  crumb: 'Facility Location Optimization',
  mount(el) {
    el.innerHTML = `
      <div class="card">
        <div class="card-h">
          <h3>需求点数据 <span class="hint">名称,X坐标,Y坐标,年货运量(吨)</span></h3>
          <div class="btn-row">
            <button class="btn btn-sm" data-load="1">载入示例</button>
            <button class="btn btn-sm" id="nw-clear">清空</button>
          </div>
        </div>
        <textarea id="nw-data" rows="8">${SAMPLE}</textarea>
        <div class="mt8" style="font-size:12px;color:var(--muted)">坐标用任意平面坐标系即可（示例为国内主要城市的相对位置，单位公里）。可直接从 Excel 复制四列。</div>
        <div id="nw-form" class="fields mt12">
          <div class="field"><label>运费率</label><div class="suffix"><input type="number" name="rate" value="0.6" step="0.05"><span class="su">元/吨km</span></div></div>
          <div class="field"><label>单仓年固定成本</label><div class="suffix"><input type="number" name="fixed" value="220" step="10"><span class="su">万元</span></div></div>
          <div class="field"><label>查看的仓库数</label>
            <select name="k"><option value="auto" selected>自动（最优）</option>${[1, 2, 3, 4, 5].map((k) => `<option value="${k}">${k} 个</option>`).join('')}</select>
          </div>
        </div>
        <div id="nw-warn" class="mt8"></div>
      </div>

      <div id="nw-kpi"></div>

      <div class="card">
        <div class="card-h"><h3>仓网布局 <span class="hint">× 为仓库位置，气泡大小代表年货运量</span></h3></div>
        <div id="nw-map" class="chart-box"></div>
      </div>

      <div class="grid g2">
        <div class="card"><div class="card-h"><h3>仓库数量 vs 成本结构</h3></div><div id="nw-cmp" class="chart-box"></div></div>
        <div class="card"><div class="card-h"><h3>方案对比</h3></div><div class="tw"><div id="nw-table"></div></div></div>
      </div>

      <div class="card">
        <div class="card-h"><h3>需求点分配明细</h3><button class="btn btn-sm" id="nw-export">↓ 导出 CSV</button></div>
        <div class="tw"><div id="nw-alloc"></div></div>
      </div>

      <div class="card">
        <div class="card-h"><h3>规划结论</h3></div>
        <div id="nw-tips"></div>
      </div>

      ${note('<b>算法说明：</b>单仓用 Weiszfeld 迭代求解<b>加权中位点</b>（最小化 Σ 货量×距离，这是重心法的正确形式，不是简单取坐标平均）；多仓用 k-means 分簇 + 每簇再求中位点，25 次随机重启取最优解。成本 = 总吨公里×费率 + 仓库数×固定成本。')}`;

    const form = document.getElementById('nw-form');
    const saved = store.get('nw', null);
    if (saved) {
      for (const k of ['rate', 'fixed', 'k']) {
        const inp = form.querySelector(`[name=${k}]`);
        if (inp && saved[k] !== undefined) inp.value = saved[k];
      }
    }
    let tid = null;
    const debounced = () => {
      window.clearTimeout(tid);
      tid = window.setTimeout(render, 180);
    };
    form.addEventListener('input', debounced);
    document.getElementById('nw-data').addEventListener('input', debounced);
    el.querySelector('[data-load]').addEventListener('click', () => {
      document.getElementById('nw-data').value = SAMPLE;
      render();
    });
    document.getElementById('nw-clear').addEventListener('click', () => {
      document.getElementById('nw-data').value = '';
      render();
    });
    render();
  },
};
