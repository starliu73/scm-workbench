import { renderChart } from '../charts.js';
import { fmt, fmtInt, mean, parseNumbers, downloadFile, toCsv } from '../utils.js';
import { kpiGroup, note, tipList } from '../ui.js';
import { store, readForm } from '../store.js';

const SAMPLES = {
  flat: '1020, 980, 1015, 990, 1035, 965, 1005, 1020, 985, 995, 1030, 970, 1000, 1010, 960, 1040, 985, 1025, 975, 1005, 990, 1015, 980, 1000',
  trend: '512, 528, 545, 561, 580, 602, 618, 640, 662, 685, 700, 725, 748, 770, 795, 812, 840, 866, 888, 915, 940, 968, 990, 1020',
  season: '820, 760, 900, 1050, 1120, 1080, 980, 940, 1100, 1250, 1320, 1180, 880, 810, 950, 1120, 1190, 1150, 1050, 1000, 1180, 1340, 1400, 1260',
};

const METHODS = {
  naive: { name: '朴素法', need: [] },
  ma: { name: '移动平均', need: ['n'] },
  ses: { name: '一次指数平滑', need: ['alpha'] },
  holt: { name: 'Holt 线性趋势', need: ['alpha', 'beta'] },
  hw: { name: 'Holt-Winters 季节性', need: ['alpha', 'beta', 'gamma'] },
};

/* ---------------- 预测算法 ---------------- */

function fcNaive(y, h) {
  const f = [NaN];
  for (let i = 1; i < y.length; i++) f.push(y[i - 1]);
  return { fitted: f, forecast: new Array(h).fill(y[y.length - 1]), sigmaScale: (k) => Math.sqrt(k) };
}

function fcMA(y, h, n) {
  const nn = Math.max(1, Math.min(Math.round(n), y.length));
  const f = [];
  for (let i = 0; i < y.length; i++) {
    if (i < nn) {
      f.push(NaN);
    } else {
      let s = 0;
      for (let k = 1; k <= nn; k++) s += y[i - k];
      f.push(s / nn);
    }
  }
  return { fitted: f, forecast: new Array(h).fill(f[f.length - 1]), sigmaScale: (k) => Math.sqrt(k) };
}

function fcSES(y, h, a) {
  const l = [y[0]];
  const f = [NaN];
  for (let i = 1; i < y.length; i++) {
    l.push(a * y[i] + (1 - a) * l[i - 1]);
    f.push(l[i - 1]);
  }
  return { fitted: f, forecast: new Array(h).fill(l[l.length - 1]), sigmaScale: (k) => Math.sqrt(1 + a * a * (k - 1)) };
}

function fcHolt(y, h, a, b0) {
  const l = [y[0]];
  const b = [y.length > 1 ? y[1] - y[0] : 0];
  const f = [NaN];
  for (let i = 1; i < y.length; i++) {
    const lv = a * y[i] + (1 - a) * (l[i - 1] + b[i - 1]);
    const bt = b0 * (lv - l[i - 1]) + (1 - b0) * b[i - 1];
    l.push(lv);
    b.push(bt);
    f.push(l[i - 1] + b[i - 1]);
  }
  const L = l[l.length - 1];
  const B = b[b.length - 1];
  return {
    fitted: f,
    forecast: Array.from({ length: h }, (_, k) => L + (k + 1) * B),
    sigmaScale: (k) => Math.sqrt(k),
  };
}

function fcHW(y, h, a, bs, g, m) {
  const n = y.length;
  const c = Math.floor(n / m);
  if (c < 2) return null;
  // 初始季节因子
  const s = new Array(n).fill(0);
  const perMean = [];
  for (let k = 0; k < c; k++) {
    let t = 0;
    for (let j = 0; j < m; j++) t += y[k * m + j];
    perMean.push(t / m);
  }
  for (let k = 0; k < c; k++) {
    for (let j = 0; j < m; j++) s[k * m + j] = y[k * m + j] - perMean[k];
  }
  for (let j = 0; j < m; j++) {
    let t = 0;
    for (let k = 0; k < c; k++) t += s[k * m + j];
    s[j] = t / c;
  }
  // 趋势初值
  let b0 = 0;
  if (c > 1) b0 = (perMean[c - 1] - perMean[0]) / ((c - 1) * m);
  const l = new Array(n).fill(0);
  const b = new Array(n).fill(0);
  for (let i = 0; i < m; i++) {
    l[i] = y[i] - s[i];
    b[i] = b0;
  }
  const f = new Array(n).fill(NaN);
  for (let i = m; i < n; i++) {
    const lv = a * (y[i] - s[i - m]) + (1 - a) * (l[i - 1] + b[i - 1]);
    const bt = bs * (lv - l[i - 1]) + (1 - bs) * b[i - 1];
    const sv = g * (y[i] - l[i - 1] - b[i - 1]) + (1 - g) * s[i - m];
    l[i] = lv;
    b[i] = bt;
    s[i] = sv;
    f[i] = l[i - 1] + b[i - 1] + s[i - m];
  }
  const last = s.slice(n - m, n);
  const L = l[n - 1];
  const B = b[n - 1];
  return {
    fitted: f,
    forecast: Array.from({ length: h }, (_, k) => L + (k + 1) * B + last[k % m]),
    sigmaScale: (k) => Math.sqrt(1 + Math.floor(k / m)),
  };
}

function run(method, y, h, p) {
  let r;
  if (method === 'naive') r = fcNaive(y, h);
  else if (method === 'ma') r = fcMA(y, h, p.n);
  else if (method === 'ses') r = fcSES(y, h, p.alpha);
  else if (method === 'holt') r = fcHolt(y, h, p.alpha, p.beta);
  else r = fcHW(y, h, p.alpha, p.beta, p.gamma, Math.round(p.m));
  return r;
}

function metrics(y, fitted) {
  const errs = [];
  const absPct = [];
  const sq = [];
  for (let i = 0; i < y.length; i++) {
    const f = fitted[i];
    if (!Number.isFinite(f)) continue;
    const e = y[i] - f;
    errs.push(e);
    sq.push(e * e);
    if (y[i] !== 0) absPct.push(Math.abs(e / y[i]));
  }
  const n = errs.length;
  if (!n) return { mae: NaN, rmse: NaN, mape: NaN, resid: [], sigma: 0 };
  return {
    mae: mean(errs.map((e) => Math.abs(e))) || 0,
    rmse: Math.sqrt(sq.reduce((s, v) => s + v, 0) / n),
    mape: absPct.length ? absPct.reduce((s, v) => s + v, 0) / absPct.length : NaN,
    resid: errs,
    sigma: Math.sqrt(sq.reduce((s, v) => s + v, 0) / Math.max(1, n - 2)),
  };
}

/** 网格搜索最优平滑参数（最小化一步预测 SSE） */
function optimize(method, y, m) {
  const sse = (p) => {
    const r = run(method, y, 1, p);
    if (!r) return Infinity;
    const mt = metrics(y, r.fitted);
    return mt.resid.reduce((s, e) => s + e * e, 0);
  };
  if (method === 'ses') {
    let best = { v: Infinity, p: { alpha: 0.3 } };
    for (let a = 0.05; a <= 0.96; a += 0.05) {
      const v = sse({ alpha: a });
      if (v < best.v) best = { v, p: { alpha: a } };
    }
    return best.p;
  }
  if (method === 'holt') {
    let best = { v: Infinity, p: { alpha: 0.3, beta: 0.1 } };
    for (let a = 0.05; a <= 0.96; a += 0.05) {
      for (let b = 0.05; b <= 0.96; b += 0.05) {
        const v = sse({ alpha: a, beta: b });
        if (v < best.v) best = { v, p: { alpha: a, beta: b } };
      }
    }
    return best.p;
  }
  if (method === 'hw') {
    let best = { v: Infinity, p: { alpha: 0.3, beta: 0.1, gamma: 0.2, m } };
    for (let a = 0.1; a <= 0.96; a += 0.15) {
      for (let b = 0.05; b <= 0.56; b += 0.15) {
        for (let g = 0.1; g <= 0.96; g += 0.15) {
          const v = sse({ alpha: a, beta: b, gamma: g, m });
          if (v < best.v) best = { v, p: { alpha: a, beta: b, gamma: g, m } };
        }
      }
    }
    return best.p;
  }
  if (method === 'ma') {
    let best = { v: Infinity, p: { n: 3 } };
    for (let k = 2; k <= Math.min(12, y.length - 2); k++) {
      const v = sse({ n: k });
      if (v < best.v) best = { v, p: { n: k } };
    }
    return best.p;
  }
  return {};
}

/** 试遍所有方法，取 MAPE 最低者 */
function autoPick(y, m) {
  const cand = [];
  for (const key of ['naive', 'ma', 'ses', 'holt']) {
    const p = optimize(key, y, m);
    const r = run(key, y, 1, p);
    if (!r) continue;
    const mt = metrics(y, r.fitted);
    cand.push({ method: key, p, mape: mt.mape, rmse: mt.rmse });
  }
  if (y.length >= 2 * m && m >= 2) {
    const p = optimize('hw', y, m);
    const r = run('hw', y, 1, p);
    if (r) {
      const mt = metrics(y, r.fitted);
      cand.push({ method: 'hw', p, mape: mt.mape, rmse: mt.rmse });
    }
  }
  cand.sort((a, b) => (Number.isFinite(a.mape) ? a.mape : 1e9) - (Number.isFinite(b.mape) ? b.mape : 1e9));
  return cand[0];
}

/* ---------------- 残差自相关 ---------------- */

function acf(resid, maxLag) {
  const n = resid.length;
  const denom = resid.reduce((s, e) => s + e * e, 0) || 1;
  const out = [];
  for (let k = 1; k <= maxLag; k++) {
    let s = 0;
    for (let i = k; i < n; i++) s += resid[i] * resid[i - k];
    out.push(s / denom);
  }
  return out;
}

/* ---------------- 渲染 ---------------- */

let C = { main: null, resid: null, acf: null };

function render() {
  const form = document.getElementById('fc-form');
  const v = readForm(form);
  store.set('fc', v);

  const y = parseNumbers(document.getElementById('fc-data').value);
  const h = Math.max(1, Math.round(v.h || 6));
  const m = Math.max(2, Math.round(v.m || 12));
  const method = v.method;
  const level = Number(v.level || 95) / 100;
  const z = level >= 0.99 ? 2.576 : level >= 0.95 ? 1.96 : 1.645;

  // 参数区显隐
  const need = METHODS[method].need;
  document.querySelectorAll('#fc-form [data-p]').forEach((el) => {
    el.classList.toggle('hidden', !need.includes(el.dataset.p));
  });
  document.querySelectorAll('#fc-form .seg button').forEach((b) => b.classList.toggle('on', b.dataset.m === method));
  document.getElementById('fc-mbox').classList.toggle('hidden', method !== 'hw');

  if (y.length < 4) {
    document.getElementById('fc-warn').innerHTML = note('请至少输入 4 期历史数据（用逗号、空格或换行分隔，可直接从 Excel 粘贴一列）。', 'w');
    return;
  }
  document.getElementById('fc-warn').innerHTML = '';

  const p = { alpha: v.alpha, beta: v.beta, gamma: v.gamma, n: v.n, m };
  const r = run(method, y, h, p);
  if (!r) {
    document.getElementById('fc-warn').innerHTML = note('Holt-Winters 需要至少两个完整季节周期的数据（例如月度数据取 24 期、周期 12）。请补充数据或把季节周期调小。', 'w');
    return;
  }
  const mt = metrics(y, r.fitted);
  const sigma = mt.sigma;

  const hist = y.map((v2, i) => ({ x: i, y: v2 }));
  const fit = [];
  for (let i = 0; i < y.length; i++) if (Number.isFinite(r.fitted[i])) fit.push({ x: i, y: r.fitted[i] });
  const fc = r.forecast.map((v2, k) => ({ x: y.length + k, y: v2 }));
  const band = r.forecast.map((v2, k) => {
    const s = sigma * r.sigmaScale(k + 1);
    return { x: y.length + k, lo: v2 - z * s, hi: v2 + z * s };
  });
  const bridge = fit.length ? [{ x: fit[fit.length - 1].x, y: fit[fit.length - 1].y }, { x: fc[0].x, y: fc[0].y }] : [];
  const fcLine = bridge.concat(fc);

  const totalFc = r.forecast.reduce((s, x) => s + x, 0);
  const prev = y.slice(-Math.min(y.length, h)).reduce((s, x) => s + x, 0);
  const growth = prev > 0 ? (totalFc - prev) / prev : 0;

  document.getElementById('fc-kpi').innerHTML = kpiGroup([
    { label: '下一期预测', value: fmtInt(r.forecast[0]), sub: METHODS[method].name, cls: 't' },
    { label: `未来 ${h} 期合计`, value: fmt(totalFc, 0), sub: `对比前 ${h} 期 ${growth >= 0 ? '+' : ''}${fmtPct1(growth)}`, cls: 'i' },
    { label: '拟合 MAPE', value: Number.isFinite(mt.mape) ? fmtPct1(mt.mape) : '—', sub: mapeGrade(mt.mape), cls: Number.isFinite(mt.mape) && mt.mape < 0.15 ? 't' : 'a' },
    { label: 'RMSE / MAE', value: fmt(mt.rmse, 1), sub: `MAE ${fmt(mt.mae, 1)}`, cls: 'p' },
    { label: `${level * 100}% 区间半宽`, value: fmt(z * sigma, 1), sub: `σ=${fmt(sigma, 1)}`, cls: 'd' },
  ]);

  if (C.main) C.main.destroy();
  C.main = renderChart(document.getElementById('fc-chart'), {
    height: 300,
    xType: 'number',
    series: [
      { name: '历史实际需求', type: 'line', color: '#0f172a', data: hist, width: 1.8, showPoints: true },
      { name: '模型拟合', type: 'line', color: '#2563eb', data: fit, width: 1.6, dash: '5 3', opacity: 0.85 },
      { name: `${Math.round(level * 100)}% 预测区间`, type: 'band', color: '#f59e0b', data: band, fillOpacity: 0.16 },
      { name: '预测值', type: 'line', color: '#f59e0b', data: fcLine, width: 2.4 },
    ],
    vLines: [{ x: y.length - 0.5, color: '#cbd5e1', dash: '3 3', label: '预测起点' }],
    xFmt: (t) => 'T' + Math.round(t + 1),
    yFmt: (t) => fmt(t, 0),
    xLabel: '期次',
    yLabel: '需求量',
    zeroBase: false,
  });

  const resid = [];
  for (let i = 0; i < y.length; i++) if (Number.isFinite(r.fitted[i])) resid.push({ x: i, y: y[i] - r.fitted[i] });
  if (C.resid) C.resid.destroy();
  C.resid = renderChart(document.getElementById('fc-resid'), {
    height: 190,
    series: [{ name: '残差', type: 'bar', color: '#2563eb', data: resid, fillOpacity: 0.55, barWidth: 0.7 }],
    hLines: [{ y: 0, color: '#94a3b8', dash: '' }],
    xFmt: (t) => 'T' + Math.round(t + 1),
    yLabel: '残差',
    xLabel: '期次',
    legend: false,
    pad: { t: 12, r: 14, b: 30, l: 48 },
  });

  const lags = Math.min(8, Math.floor(resid.length / 2));
  const ac = acf(mt.resid, lags);
  const lim = 1.96 / Math.sqrt(Math.max(2, resid.length));
  if (C.acf) C.acf.destroy();
  C.acf = renderChart(document.getElementById('fc-acf'), {
    height: 190,
    series: [{ name: '残差自相关 ACF', type: 'bar', color: '#0d9488', data: ac.map((v2, i) => ({ x: i + 1, y: v2 })), fillOpacity: 0.6, barWidth: 0.6 }],
    hLines: [{ y: lim, color: '#dc2626', dash: '3 3' }, { y: -lim, color: '#dc2626', dash: '3 3' }],
    xFmt: (t) => 'L' + Math.round(t),
    yLabel: 'ACF',
    xLabel: '滞后阶数',
    legend: false,
    pad: { t: 12, r: 14, b: 30, l: 48 },
  });

  const acMax = Math.max(...ac.map(Math.abs));
  const acFlag = acMax > lim * 1.6;

  const rows = [['期次', '预测值', `下限(${(level * 100).toFixed(0)}%)`, `上限(${(level * 100).toFixed(0)}%)`, '区间半宽']];
  r.forecast.forEach((v2, k) => {
    const s = sigma * r.sigmaScale(k + 1);
    rows.push([`T${y.length + k + 1}`, Math.round(v2), Math.round(v2 - z * s), Math.round(v2 + z * s), Math.round(z * s)]);
  });
  document.getElementById('fc-table').innerHTML = `
    <table>
      <thead><tr>${rows[0].map((c, i) => `<th class="${i === 0 ? 'txt' : ''}">${c}</th>`).join('')}</tr></thead>
      <tbody>${rows.slice(1).map((r2) => `<tr>${r2.map((c, i) => `<td class="${i === 0 ? 'txt' : ''}">${typeof c === 'number' ? fmtInt(c) : c}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`;

  // 结论
  const tips = [];
  tips.push(`当前模型 <b>${METHODS[method].name}</b>，${method === 'hw' ? `季节周期 ${m} 期` : method === 'ma' ? `平均期数 ${Math.round(p.n)}` : ''}${['ses', 'holt', 'hw'].includes(method) ? `平滑系数 α=${p.alpha.toFixed(2)}${['holt', 'hw'].includes(method) ? ` β=${p.beta.toFixed(2)}` : ''}${method === 'hw' ? ` γ=${p.gamma.toFixed(2)}` : ''}` : ''}。`);
  if (Number.isFinite(mt.mape)) {
    if (mt.mape < 0.1) tips.push(`拟合 MAPE ${fmtPct1(mt.mape)}，属于<b>良好</b>水平，可直接用于驱动补货参数。`);
    else if (mt.mape < 0.25) tips.push(`拟合 MAPE ${fmtPct1(mt.mape)}，属于<b>中等</b>水平，建议用于 C 类 SKU；对 A 类建议点开「智能推荐」换模型，或用更短周期滚动预测。`);
    else tips.push(`拟合 MAPE ${fmtPct1(mt.mape)}，<b>偏高</b>。需求序列可能含促销、断货或强随机性，建议先剔除异常期、或改用滚动预测 + 人工判断。`);
  }
  if (acFlag) tips.push(`残差在滞后 ${ac.map(Math.abs).indexOf(acMax) + 1} 阶存在显著自相关（${acMax.toFixed(2)}），说明模型<b>尚未提取全部信息</b>，可尝试更高阶方法或加入外部变量。`);
  else tips.push('残差无显著自相关，模型已基本提取序列中的规律。');
  const cvv = sigma / Math.abs(mean(y));
  tips.push(`残差标准差 σ=${fmt(sigma, 1)}（占均值 ${fmtPct1(cvv)}），它会<b>直接乘进安全库存公式</b>：预测越准，需要的安全库存越少。`);
  document.getElementById('fc-tips').innerHTML = tipList(tips);

  document.getElementById('fc-export').onclick = () => {
    downloadFile('需求预测结果.csv', '\ufeff' + toCsv(rows), 'text/csv;charset=utf-8');
  };
}

function fmtPct1(v) {
  return Number.isFinite(v) ? (v * 100).toFixed(1) + '%' : '—';
}

function mapeGrade(v) {
  if (!Number.isFinite(v)) return '—';
  if (v < 0.1) return '良好（<10%）';
  if (v < 0.2) return '可用（10-20%）';
  if (v < 0.35) return '偏高（20-35%）';
  return '很差（>35%）';
}

export default {
  title: '需求预测',
  crumb: 'Demand Forecasting',
  mount(el) {
    el.innerHTML = `
      <div class="grid g-2-1">
        <div style="min-width:0">
          <div class="card">
            <div class="card-h">
              <h3>历史需求序列 <span class="hint">逗号 / 空格 / 换行分隔，可直接从 Excel 粘贴一整列</span></h3>
              <div class="btn-row">
                <button class="btn btn-sm" data-s="flat">平稳</button>
                <button class="btn btn-sm" data-s="trend">趋势</button>
                <button class="btn btn-sm" data-s="season">季节性</button>
              </div>
            </div>
            <textarea id="fc-data" rows="4">${SAMPLES.flat}</textarea>
          </div>

          <div class="card">
            <div class="card-h"><h3>模型设置</h3></div>
            <div id="fc-form">
              <div class="seg" style="margin-bottom:12px;flex-wrap:wrap">
                ${Object.entries(METHODS).map(([k, o]) => `<button data-m="${k}">${o.name}</button>`).join('')}
              </div>
              <input type="hidden" name="method" value="holt">
              <div class="fields">
                <div class="field" data-p="alpha">
                  <label>α 水平平滑 <span class="fq" title="越大越信任最新观测，越小越平滑">?</span></label>
                  <div class="range-row"><input type="range" name="alpha" min="0.05" max="0.95" step="0.05" value="0.35"><span class="rv" id="fc-va">0.35</span></div>
                </div>
                <div class="field" data-p="beta">
                  <label>β 趋势平滑 <span class="fq" title="控制趋势项的跟随速度">?</span></label>
                  <div class="range-row"><input type="range" name="beta" min="0.05" max="0.95" step="0.05" value="0.15"><span class="rv" id="fc-vb">0.15</span></div>
                </div>
                <div class="field" data-p="gamma">
                  <label>γ 季节平滑 <span class="fq" title="控制季节因子的更新速度">?</span></label>
                  <div class="range-row"><input type="range" name="gamma" min="0.05" max="0.95" step="0.05" value="0.25"><span class="rv" id="fc-vg">0.25</span></div>
                </div>
                <div class="field" data-p="n">
                  <label>平均期数 <span class="fq" title="参与平均的历史期数">?</span></label>
                  <div class="range-row"><input type="range" name="n" min="2" max="12" step="1" value="4"><span class="rv" id="fc-vn">4</span></div>
                </div>
                <div class="field hidden" id="fc-mbox">
                  <label>季节周期 m <span class="fq" title="一个完整季节包含的期数，如月度数据年周期=12">?</span></label>
                  <input type="number" name="m" value="12" min="2" step="1">
                </div>
                <div class="field">
                  <label>预测期数</label>
                  <input type="number" name="h" value="6" min="1" max="36" step="1">
                </div>
                <div class="field">
                  <label>区间置信水平</label>
                  <select name="level"><option value="80">80%</option><option value="95" selected>95%</option><option value="99">99%</option></select>
                </div>
              </div>
            </div>
            <div class="btn-row mt12">
              <button class="btn btn-primary btn-sm" id="fc-auto">⚡ 智能推荐方法与参数</button>
              <button class="btn btn-sm" id="fc-tune">仅优化当前参数</button>
            </div>
            <div id="fc-warn" class="mt8"></div>
          </div>
        </div>

        <div style="min-width:0">
          <div id="fc-kpi"></div>
          <div class="card">
            <div class="card-h"><h3>需求预测结果</h3></div>
            <div id="fc-chart" class="chart-box"></div>
          </div>
        </div>
      </div>

      <div class="grid g2">
        <div class="card"><div class="card-h"><h3>残差诊断 <span class="hint">应围绕 0 随机分布</span></h3></div><div id="fc-resid" class="chart-box"></div></div>
        <div class="card"><div class="card-h"><h3>残差自相关 <span class="hint">超出红线说明模型还可改进</span></h3></div><div id="fc-acf" class="chart-box"></div></div>
      </div>

      <div class="card">
        <div class="card-h">
          <h3>预测明细 <span class="hint">区间基于残差标准差的累积近似</span></h3>
          <button class="btn btn-sm" id="fc-export">↓ 导出 CSV</button>
        </div>
        <div class="tw"><div id="fc-table"></div></div>
        <div class="mt12" id="fc-tips"></div>
      </div>

      ${note('<b>方法怎么选：</b>朴素法适合随机游走型需求；移动平均适合短期平稳需求；一次指数平滑（SES）适合无趋势无季节的平稳序列；Holt 适合有明显上升/下降趋势的序列；Holt-Winters 适合既有趋势又有季节性的序列（如月度数据按年周期）。不确定就点「智能推荐」，它会遍历所有方法按 MAPE 挑最优。')}`;

    const form = document.getElementById('fc-form');
    const saved = store.get('fc', null);
    if (saved) {
      if (saved.method) form.querySelector('[name=method]').value = saved.method;
      if (saved.alpha) form.querySelector('[name=alpha]').value = saved.alpha;
      if (saved.beta) form.querySelector('[name=beta]').value = saved.beta;
      if (saved.gamma) form.querySelector('[name=gamma]').value = saved.gamma;
      if (saved.n) form.querySelector('[name=n]').value = saved.n;
      if (saved.m) form.querySelector('[name=m]').value = saved.m;
      if (saved.h) form.querySelector('[name=h]').value = saved.h;
      if (saved.level) form.querySelector('[name=level]').value = saved.level;
    }

    el.querySelectorAll('[data-s]').forEach((b) => {
      b.addEventListener('click', () => {
        document.getElementById('fc-data').value = SAMPLES[b.dataset.s];
        if (b.dataset.s === 'season') {
          form.querySelector('[name=method]').value = 'hw';
          form.querySelector('[name=m]').value = 12;
        } else if (b.dataset.s === 'flat') {
          form.querySelector('[name=method]').value = 'ses';
        } else {
          form.querySelector('[name=method]').value = 'holt';
        }
        render();
      });
    });

    form.querySelector('.seg').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      form.querySelector('[name=method]').value = b.dataset.m;
      render();
    });

    form.addEventListener('input', (e) => {
      if (e.target.name === 'alpha') document.getElementById('fc-va').textContent = Number(e.target.value).toFixed(2);
      if (e.target.name === 'beta') document.getElementById('fc-vb').textContent = Number(e.target.value).toFixed(2);
      if (e.target.name === 'gamma') document.getElementById('fc-vg').textContent = Number(e.target.value).toFixed(2);
      if (e.target.name === 'n') document.getElementById('fc-vn').textContent = e.target.value;
      render();
    });
    document.getElementById('fc-data').addEventListener('input', render);

    document.getElementById('fc-tune').addEventListener('click', () => {
      const y = parseNumbers(document.getElementById('fc-data').value);
      const method = form.querySelector('[name=method]').value;
      const m = Math.max(2, Math.round(Number(form.querySelector('[name=m]').value)));
      const p = optimize(method, y, m);
      if (p.alpha) form.querySelector('[name=alpha]').value = p.alpha;
      if (p.beta) form.querySelector('[name=beta]').value = p.beta;
      if (p.gamma) form.querySelector('[name=gamma]').value = p.gamma;
      if (p.n) form.querySelector('[name=n]').value = p.n;
      render();
    });

    document.getElementById('fc-auto').addEventListener('click', () => {
      const y = parseNumbers(document.getElementById('fc-data').value);
      const m = Math.max(2, Math.round(Number(form.querySelector('[name=m]').value)));
      const best = autoPick(y, m);
      if (!best) return;
      form.querySelector('[name=method]').value = best.method;
      if (best.p.alpha) form.querySelector('[name=alpha]').value = best.p.alpha;
      if (best.p.beta) form.querySelector('[name=beta]').value = best.p.beta;
      if (best.p.gamma) form.querySelector('[name=gamma]').value = best.p.gamma;
      if (best.p.n) form.querySelector('[name=n]').value = best.p.n;
      render();
    });

    // 同步滑块显示
    ['alpha', 'beta', 'gamma', 'n'].forEach((k) => {
      const inp = form.querySelector(`[name=${k}]`);
      const id = { alpha: 'fc-va', beta: 'fc-vb', gamma: 'fc-vg', n: 'fc-vn' }[k];
      document.getElementById(id).textContent = k === 'n' ? inp.value : Number(inp.value).toFixed(2);
    });

    render();
  },
};
