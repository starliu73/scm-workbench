import { renderChart } from '../charts.js';
import { fmt, fmtInt, invNorm, makeNormal, normCdf, normLoss, serviceToZ } from '../utils.js';
import { kpiGroup, note, tipList } from '../ui.js';
import { store, readForm, writeForm } from '../store.js';
import { downloadFile, toCsv } from '../utils.js';

const DEFAULTS = {
  D: 24000, C: 85, S: 320, i: 22, days: 250, L: 12, cv: 30, sdLT: 1, basis: 'csl', target: 97,
};

/** 已知目标满足率，反解安全系数 z：σL·E(z)/Q = 1-fill */
function solveZForFill(fill, Q, sigmaL) {
  const targetLoss = ((1 - fill) * Q) / Math.max(1e-9, sigmaL);
  if (targetLoss <= 0) return 6;
  let lo = -3;
  let hi = 8;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (normLoss(mid) > targetLoss) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function calc(v) {
  const D = Math.max(1, v.D);
  const days = Math.max(1, v.days);
  const d = D / days;                       // 日均需求
  const sd = d * (v.cv / 100);              // 日需求标准差
  const L = Math.max(0.1, v.L);
  const sdLT = Math.max(0, v.sdLT);
  const H = v.C * (v.i / 100);              // 单位年持有成本
  const eoq = Math.sqrt((2 * D * v.S) / Math.max(1e-6, H));
  const N = D / eoq;
  const cycle = days / N;
  const sigmaL = Math.sqrt(L * sd * sd + d * d * sdLT * sdLT);
  const target = v.target / 100;
  let z;
  if (v.basis === 'csl') z = serviceToZ(target);
  else z = solveZForFill(target, eoq, sigmaL);
  const ss = z * sigmaL;
  const rop = d * L + ss;
  const holdCycle = (H * eoq) / 2;
  const orderCost = v.S * N;
  const holdSS = H * ss;
  const total = holdCycle + orderCost + holdSS;
  const avgInv = eoq / 2 + ss;
  const fill = 1 - (sigmaL * normLoss(z)) / eoq;
  const csl = normCdf(z);
  return {
    d, sd, L, sdLT, H, eoq, N, cycle, sigmaL, z, ss, rop,
    holdCycle, orderCost, holdSS, total, avgInv,
    turnoverDays: avgInv / d, invValue: avgInv * v.C, ssValue: ss * v.C,
    purchaseCost: D * v.C, fill, csl,
  };
}

/** (Q,R) 连续盘点策略下的库存水位仿真 */
function simulate(v, c, days) {
  const rnd = makeNormal(20261021);
  const L = Math.max(1, Math.round(c.L));
  let inv = c.rop + c.eoq * 0.35;
  const arrivals = new Array(days + L + 3).fill(0);
  let inTransit = 0;
  const series = [];
  const orders = [];
  let stockout = 0;
  let served = 0;
  let demand = 0;
  let orderCount = 0;
  for (let t = 0; t < days; t++) {
    const arr = arrivals[t] || 0;
    inv += arr;
    inTransit -= arr;
    const dem = Math.max(0, Math.round(c.d + c.sd * rnd()));
    demand += dem;
    const got = Math.min(Math.max(0, inv), dem);
    served += got;
    inv -= got;
    if (dem > got) stockout += dem - got;
    // 库存位置 = 现有 + 在途；触及 ROP 即下 EOQ
    if (inv + inTransit <= c.rop) {
      arrivals[t + L] += c.eoq;
      inTransit += c.eoq;
      orders.push({ x: t, y: c.eoq });
      orderCount++;
    }
    series.push({ x: t, y: Math.max(0, inv) });
  }
  return { series, orders, stockout, served, demand, orderCount, fillRate: served / Math.max(1, demand) };
}

let C = { cost: null, sim: null, sl: null };

function render() {
  const form = document.getElementById('iv-form');
  const v = readForm(form);
  store.set('iv', v);
  const c = calc(v);

  document.getElementById('iv-kpi').innerHTML = kpiGroup([
    { label: '经济订货批量 EOQ', value: fmtInt(c.eoq) + '<span style="font-size:12px;color:var(--muted)"> 件</span>', sub: `≈ ${fmt(c.cycle, 1)} 天补货一次`, cls: 't' },
    { label: '再订货点 ROP', value: fmtInt(c.rop), sub: `提前期需求 ${fmtInt(c.d * c.L)} + 安全库存 ${fmtInt(c.ss)}`, cls: 'i' },
    { label: '安全库存 SS', value: fmtInt(c.ss), sub: `占用资金 ¥${fmt(c.ssValue, 0)}`, cls: 'a' },
    { label: '年相关总成本', value: '¥' + fmt(c.total, 0), sub: `订货 ¥${fmt(c.orderCost, 0)} + 持有 ¥${fmt(c.holdCycle + c.holdSS, 0)}`, cls: 'p' },
    { label: '平均库存 / 周转天数', value: fmtInt(c.avgInv) + '<span style="font-size:12px;color:var(--muted)"> 件</span>', sub: `${fmt(c.turnoverDays, 1)} 天 · ¥${fmt(c.invValue, 0)}`, cls: 'd' },
  ]);

  // ---- 成本曲线 ----
  const qMax = c.eoq * 3;
  const qMin = Math.max(1, c.eoq / 6);
  const steps = 80;
  const ptsH = [];
  const ptsO = [];
  const ptsT = [];
  for (let i = 0; i <= steps; i++) {
    const q = qMin + ((qMax - qMin) * i) / steps;
    const h1 = (c.H * q) / 2;
    const o1 = (v.S * v.D) / q;
    ptsH.push({ x: q, y: h1 });
    ptsO.push({ x: q, y: o1 });
    ptsT.push({ x: q, y: h1 + o1 });
  }
  if (C.cost) C.cost.destroy();
  C.cost = renderChart(document.getElementById('iv-cost'), {
    height: 260,
    series: [
      { name: '年持有成本', type: 'line', color: '#2563eb', data: ptsH, width: 1.6, dash: '5 3' },
      { name: '年订货成本', type: 'line', color: '#f59e0b', data: ptsO, width: 1.6, dash: '5 3' },
      { name: '总相关成本', type: 'line', color: '#0d9488', data: ptsT, width: 2.4 },
    ],
    vLines: [{ x: c.eoq, color: '#dc2626', label: 'EOQ' }],
    annotations: [{ type: 'dot', x: c.eoq, y: c.holdCycle + c.orderCost, color: '#dc2626', size: 4 }],
    xFmt: (t) => fmt(t, 0),
    yFmt: (t) => '¥' + fmt(t, 0),
    xLabel: '订货批量 Q（件）',
    yLabel: '年成本',
    zeroBase: false,
  });

  // ---- 库存水位仿真 ----
  const sim = simulate(v, c, 90);
  if (C.sim) C.sim.destroy();
  C.sim = renderChart(document.getElementById('iv-sim'), {
    height: 260,
    series: [
      { name: '可用库存', type: 'area', color: '#0d9488', data: sim.series, fillOpacity: 0.14, width: 1.8 },
    ],
    hLines: [
      { y: c.rop, color: '#f59e0b', label: 'ROP 再订货点' },
      { y: c.ss, color: '#dc2626', dash: '2 4', label: '安全库存' },
    ],
    annotations: sim.orders.map((o) => ({ type: 'text', x: o.x, y: Math.max(...sim.series.map((s) => s.y)) * 1.02, text: '↓订', color: '#2563eb', dy: 0 })),
    xFmt: (t) => 'D' + Math.round(t + 1),
    yFmt: (t) => fmt(t, 0),
    xLabel: '仿真天数',
    yLabel: '库存（件）',
    zeroBase: false,
    tipTitle: (p) => `第 ${Math.round(p.x + 1)} 天`,
  });

  // ---- 服务水平 → 安全库存 ----
  const slPts = [];
  const slCost = [];
  for (let s = 80; s <= 99.5; s += 0.5) {
    const z = serviceToZ(s / 100);
    slPts.push({ x: s, y: z * c.sigmaL });
    slCost.push({ x: s, y: c.H * z * c.sigmaL });
  }
  if (C.sl) C.sl.destroy();
  C.sl = renderChart(document.getElementById('iv-sl'), {
    height: 240,
    series: [
      { name: '所需安全库存（件）', type: 'line', color: '#0d9488', data: slPts, width: 2.2 },
      { name: '安全库存年持有成本', type: 'line', color: '#f59e0b', data: slCost, width: 1.8, dash: '5 3' },
    ],
    vLines: [{ x: v.target, color: '#2563eb', label: '当前' }],
    xFmt: (t) => fmt(t, 1) + '%',
    yFmt: (t) => fmt(t, 0),
    xLabel: '周期服务水平 CSL',
    yLabel: '件 / 元',
    zeroBase: true,
  });

  // ---- 敏感性 ----
  const scen = [
    { n: '基准', f: (x) => x },
    { n: '需求 +20%', f: (x) => ({ ...x, D: x.D * 1.2 }) },
    { n: '需求 -20%', f: (x) => ({ ...x, D: x.D * 0.8 }) },
    { n: '订货成本 -50%', f: (x) => ({ ...x, S: x.S * 0.5 }) },
    { n: '提前期 -50%', f: (x) => ({ ...x, L: x.L * 0.5 }) },
    { n: '提前期 +50%', f: (x) => ({ ...x, L: x.L * 1.5 }) },
    { n: '需求波动 -50%', f: (x) => ({ ...x, cv: x.cv * 0.5 }) },
    { n: '持有成本率 -30%', f: (x) => ({ ...x, i: x.i * 0.7 }) },
  ];
  const base = c;
  const rows = [['情景', 'EOQ', '再订货点', '安全库存', '周转天数', '年相关成本', '成本变化']];
  scen.forEach((s) => {
    const cc = calc(s.f(v));
    const dc = (cc.total - base.total) / base.total;
    rows.push([
      s.n, fmtInt(cc.eoq), fmtInt(cc.rop), fmtInt(cc.ss), fmt(cc.turnoverDays, 1),
      '¥' + fmt(cc.total, 0), (dc >= 0 ? '+' : '') + (dc * 100).toFixed(1) + '%',
    ]);
  });
  document.getElementById('iv-sens').innerHTML = `
    <table>
      <thead><tr>${rows[0].map((t, i) => `<th class="${i === 0 ? 'txt' : ''}">${t}</th>`).join('')}</tr></thead>
      <tbody>${rows.slice(1).map((r, idx) => `
        <tr>${r.map((t, i) => `<td class="${i === 0 ? 'txt' : ''}">${i === 6 && idx > 0 ? `<span style="color:${t.startsWith('+') ? '#dc2626' : '#16a34a'};font-weight:600">${t}</span>` : t}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`;

  // ---- 结论 ----
  const tips = [];
  tips.push(`当前服务水平口径为 <b>${v.basis === 'csl' ? '周期服务水平 CSL' : '产品满足率 Fill Rate'}</b> = ${v.target}%，对应安全系数 z=<b>${c.z.toFixed(2)}</b>，安全库存 <b>${fmtInt(c.ss)} 件</b>（占年需求 ${((c.ss / v.D) * 100).toFixed(1)}%）。`);
  tips.push(`提前期 ${c.L} 天内需求标准差 σ<sub>L</sub>=<b>${fmt(c.sigmaL, 1)}</b>。提前期缩短一半，安全库存可降至 ${fmtInt(c.ss / Math.SQRT2)} 件，年省持有成本约 <b>¥${fmt(c.H * c.ss * (1 - 1 / Math.SQRT2), 0)}</b>——这是投入产出比最高的一招。`);
  tips.push(`在 EOQ 附近总成本曲线非常平坦：批量在 <b>${fmtInt(c.eoq * 0.7)} ~ ${fmtInt(c.eoq * 1.4)}</b> 之间浮动，年成本上升不到 5%。所以完全可以凑整、凑托盘、凑集装箱，不必死守理论值。`);
  if (c.cycle > 30) tips.push(`当前补货周期 ${fmt(c.cycle, 1)} 天偏长。若能把单次订货成本从 ¥${fmt(v.S, 0)} 降到 ¥${fmt(v.S * 0.5, 0)}（例如合并采购、电子化下单），EOQ 可降到 ${fmtInt(calc({ ...v, S: v.S * 0.5 }).eoq)}，库存下降约 29%。`);
  else if (c.cycle < 7) tips.push(`当前补货周期仅 ${fmt(c.cycle, 1)} 天，订货过于频繁。可考虑合并订单或改为定期订货（如每 ${fmt(Math.max(7, c.cycle * 3), 0)} 天一次），把订货成本摊薄。`);
  else tips.push(`当前补货周期 ${fmt(c.cycle, 1)} 天，处于合理区间。可进一步做<b>联合补货</b>：把同供应商的多个 SKU 合并下单，共享订货成本。`);
  tips.push(`仿真 90 天的结果：实际满足率 <b>${(sim.fillRate * 100).toFixed(1)}%</b>，缺货 ${fmtInt(sim.stockout)} 件，共订货 ${sim.orderCount} 次。仿真只含需求随机性，未含提前期延误——若供应商到货不稳定，把「提前期标准差」调到实际值再看。`);
  document.getElementById('iv-tips').innerHTML = tipList(tips);

  document.getElementById('iv-sum').innerHTML = `
    <table>
      <tbody>
        <tr><td class="txt">日均需求 d</td><td>${fmt(c.d, 1)} 件</td><td class="txt">日需求标准差 σ<sub>d</sub></td><td>${fmt(c.sd, 1)}</td></tr>
        <tr><td class="txt">单位年持有成本 H</td><td>¥${fmt(c.H, 2)}</td><td class="txt">年订货次数</td><td>${fmt(c.N, 1)} 次</td></tr>
        <tr><td class="txt">周期持有成本</td><td>¥${fmt(c.holdCycle, 0)}</td><td class="txt">安全库存持有成本</td><td>¥${fmt(c.holdSS, 0)}</td></tr>
        <tr><td class="txt">年采购金额</td><td>¥${fmt(c.purchaseCost, 0)}</td><td class="txt">实际产品满足率</td><td>${(c.fill * 100).toFixed(1)}%</td></tr>
        <tr><td class="txt">库存周转天数</td><td>${fmt(c.turnoverDays, 1)} 天</td><td class="txt">平均库存金额</td><td>¥${fmt(c.invValue, 0)}</td></tr>
      </tbody>
    </table>`;

  document.getElementById('iv-export').onclick = () => {
    const out = [['参数', '值'], ['年需求量', v.D], ['单位采购价', v.C], ['单次订货成本', v.S], ['年持有成本率%', v.i], ['年营业天数', v.days], ['提前期天', v.L], ['日需求CV%', v.cv], ['提前期标准差', v.sdLT], ['服务水平口径', v.basis], ['目标%', v.target],
      [], ['结果', '值'], ['EOQ', Math.round(c.eoq)], ['再订货点', Math.round(c.rop)], ['安全库存', Math.round(c.ss)], ['z', c.z.toFixed(3)], ['σL', c.sigmaL.toFixed(2)], ['年相关总成本', Math.round(c.total)], ['周转天数', c.turnoverDays.toFixed(1)]];
    downloadFile('库存优化结果.csv', '\ufeff' + toCsv(out), 'text/csv;charset=utf-8');
  };
}

export default {
  title: '库存优化',
  crumb: 'Inventory Optimization',
  mount(el) {
    el.innerHTML = `
      <div class="card">
        <div class="card-h">
          <h3>基础参数 <span class="hint">改任意一项，下方所有图表与结论实时重算</span></h3>
          <button class="btn btn-sm" id="iv-reset">恢复默认</button>
        </div>
        <div id="iv-form">
          <div class="fields">
            <div class="field"><label>年需求量 D</label><div class="suffix"><input type="number" name="D" value="${DEFAULTS.D}" step="100"><span class="su">件</span></div></div>
            <div class="field"><label>单位采购价 C</label><div class="suffix"><input type="number" name="C" value="${DEFAULTS.C}" step="1"><span class="su">元</span></div></div>
            <div class="field"><label>单次订货成本 S <span class="fq" title="下单、跟单、运输、收货、检验的全部固定成本">?</span></label><div class="suffix"><input type="number" name="S" value="${DEFAULTS.S}" step="10"><span class="su">元</span></div></div>
            <div class="field"><label>年持有成本率 i <span class="fq" title="资金占用+仓储+保险+损耗+跌价，制造业常用 20-30%">?</span></label><div class="suffix"><input type="number" name="i" value="${DEFAULTS.i}" step="1"><span class="su">%</span></div></div>
            <div class="field"><label>年营业天数</label><div class="suffix"><input type="number" name="days" value="${DEFAULTS.days}" step="1"><span class="su">天</span></div></div>
            <div class="field"><label>补货提前期 L <span class="fq" title="从下单到可用的总时长，含生产+运输+收货">?</span></label><div class="suffix"><input type="number" name="L" value="${DEFAULTS.L}" step="1"><span class="su">天</span></div></div>
            <div class="field"><label>日需求变异系数 CV <span class="fq" title="日需求标准差/日均值，30% 属中等波动">?</span></label><div class="suffix"><input type="number" name="cv" value="${DEFAULTS.cv}" step="1"><span class="su">%</span></div></div>
            <div class="field"><label>提前期标准差 <span class="fq" title="到货时间的波动，准时则填 0">?</span></label><div class="suffix"><input type="number" name="sdLT" value="${DEFAULTS.sdLT}" step="0.5"><span class="su">天</span></div></div>
            <div class="field"><label>服务水平口径</label>
              <select name="basis"><option value="csl">周期服务水平 CSL</option><option value="fill">产品满足率 Fill Rate</option></select>
            </div>
            <div class="field"><label>目标服务水平</label><div class="suffix"><input type="number" name="target" value="${DEFAULTS.target}" step="0.5" min="50" max="99.9"><span class="su">%</span></div></div>
          </div>
        </div>
      </div>

      <div id="iv-kpi"></div>

      <div class="grid g2">
        <div class="card"><div class="card-h"><h3>成本-批量曲线 <span class="hint">最低点即 EOQ</span></h3></div><div id="iv-cost" class="chart-box"></div></div>
        <div class="card"><div class="card-h"><h3>(Q,R) 库存水位仿真 <span class="hint">90 天，库存触 ROP 即补 EOQ</span></h3></div><div id="iv-sim" class="chart-box"></div></div>
      </div>

      <div class="grid g-1-2">
        <div class="card"><div class="card-h"><h3>服务水平代价 <span class="hint">边际成本递增</span></h3></div><div id="iv-sl" class="chart-box"></div></div>
        <div class="card">
          <div class="card-h"><h3>关键指标</h3></div>
          <div class="tw"><div id="iv-sum"></div></div>
        </div>
      </div>

      <div class="card">
        <div class="card-h">
          <h3>敏感性分析 <span class="hint">一眼看清各杠杆的作用大小</span></h3>
          <button class="btn btn-sm" id="iv-export">↓ 导出 CSV</button>
        </div>
        <div class="tw"><div id="iv-sens"></div></div>
      </div>

      <div class="card">
        <div class="card-h"><h3>结论与行动建议</h3></div>
        <div id="iv-tips"></div>
      </div>

      ${note('<b>口径说明：</b>CSL（周期服务水平）= 一个补货周期内不缺货的概率；Fill Rate（产品满足率）= 需求被即时满足的比例。同样的 97%，Fill Rate 要求更高的安全库存。公式：EOQ=√(2DS/H)，σ<sub>L</sub>=√(L·σ<sub>d</sub>²+d²·σ<sub>LT</sub>²)，SS=z·σ<sub>L</sub>，ROP=d·L+SS。')}`;

    const form = document.getElementById('iv-form');
    writeForm(form, store.get('iv', DEFAULTS));
    form.addEventListener('input', render);
    document.getElementById('iv-reset').addEventListener('click', () => {
      writeForm(form, DEFAULTS);
      render();
    });
    render();
  },
};
