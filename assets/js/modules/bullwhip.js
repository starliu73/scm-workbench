import { renderChart } from '../charts.js';
import { fmt, mean, makeNormal, std } from '../utils.js';
import { kpiGroup, note, tipList } from '../ui.js';
import { store, readForm } from '../store.js';
import { downloadFile, toCsv } from '../utils.js';

const NAMES = ['零售商', '批发商', '分销商', '工厂'];
const COLORS = ['#0d9488', '#2563eb', '#f59e0b', '#dc2626'];
const ZMAP = { 90: 1.28, 95: 1.65, 98: 2.05, 99: 2.33 };

function simulate(p) {
  const T = Math.round(p.T);
  const D0 = p.D0;
  const cvv = p.cv / 100;
  const z = ZMAP[Math.round(p.sl)] || 1.65;
  const rnd = makeNormal(p.seed);
  const Ls = [Math.round(p.L), Math.round(p.L), Math.round(p.L), Math.round(p.Lp)];

  // 终端需求
  const dem = [];
  for (let t = 0; t < T; t++) {
    let d = D0 + D0 * cvv * rnd();
    if (p.stepPct !== 0 && t >= p.stepT) d *= 1 + p.stepPct / 100;
    dem.push(Math.max(0, Math.round(d)));
  }

  const levels = NAMES.map((nm, i) => ({
    name: nm,
    L: Ls[i],
    inv: 0,
    inTransit: 0,
    backlog: 0,
    prevF: D0,
    curDemand: D0,
    hist: [],
    orders: [],
    arrivals: new Array(T + Ls[i] + 6).fill(0),
    invSeries: [],
    stockout: 0,
    served: 0,
    demand: 0,
    orderSum: 0,
  }));

  // 稳态初始化
  for (const lv of levels) {
    lv.inv = D0 * (lv.L + 1) + z * D0 * cvv * Math.sqrt(lv.L + 1);
    lv.inTransit = D0 * lv.L;
    for (let k = 0; k < lv.L; k++) lv.arrivals[k] = D0;
  }

  for (let t = 0; t < T; t++) {
    // 到货
    for (const lv of levels) {
      const arr = lv.arrivals[t] || 0;
      lv.inv += arr;
      lv.inTransit -= arr;
    }
    // 需求到达（上游订单传递 1 期延迟）
    for (let i = 0; i < levels.length; i++) {
      const lv = levels[i];
      const d = i === 0 ? dem[t] : (t > 0 ? levels[i - 1].orders[t - 1] : D0);
      lv.curDemand = d;
      lv.demand += d;
      const tot = d + lv.backlog;
      const ship = Math.min(Math.max(0, lv.inv), tot);
      lv.inv -= ship;
      lv.served += ship;
      lv.stockout += tot - ship;
      lv.backlog = tot - ship;
      lv.hist.push(d);
    }
    // 预测并向上游下单
    for (const lv of levels) {
      const h = lv.hist;
      let f;
      let sig;
      if (p.method === 'ma') {
        const k = Math.max(1, Math.min(Math.round(p.n), h.length));
        const seg = h.slice(-k);
        f = mean(seg);
        sig = std(seg);
      } else {
        f = p.alpha * lv.curDemand + (1 - p.alpha) * lv.prevF;
        const seg = h.slice(-8);
        sig = std(seg);
      }
      if (!Number.isFinite(sig) || sig <= 0) sig = D0 * cvv;
      lv.prevF = f;
      const target = f * (lv.L + 1) + z * sig * Math.sqrt(lv.L + 1);
      const ip = lv.inv + lv.inTransit - lv.backlog;
      const q = Math.round(Math.max(0, target - ip));
      lv.orders.push(q);
      lv.orderSum += q;
      lv.arrivals[t + lv.L] = (lv.arrivals[t + lv.L] || 0) + q;
      lv.inTransit += q;
      lv.invSeries.push({ x: t, y: Math.max(0, lv.inv) });
    }
  }
  return { dem, levels, T };
}

let C = { main: null, inv: null, amp: null };
let SEED = 7;

function render() {
  const form = document.getElementById('bw-form');
  const v = readForm(form);
  store.set('bw', v);
  const p = {
    T: v.T, D0: v.D0, cv: v.cv, L: v.L, Lp: v.Lp, sl: v.sl,
    method: v.bmethod, n: v.bn, alpha: v.balpha, stepPct: v.stepPct,
    stepT: v.stepT, seed: SEED,
  };
  const { dem, levels, T } = simulate(p);

  document.querySelectorAll('#bw-form [data-p]').forEach((el) => {
    el.classList.toggle('hidden', !['ma'].includes(v.bmethod) && el.dataset.p === 'n');
    el.classList.toggle('hidden', v.bmethod !== 'ses' && el.dataset.p === 'balpha');
  });

  // 统计窗口（排除预热与需求阶跃）
  const w0 = 10;
  const w1 = p.stepPct !== 0 ? Math.min(T, Math.round(p.stepT)) : T;
  const seg = (a) => a.slice(w0, w1);
  const sd = (a) => std(a) || 1;
  const dsd = sd(seg(dem));
  const amps = levels.map((lv) => sd(seg(lv.orders)) / dsd);
  const peaks = levels.map((lv) => {
    const ms = seg(lv.orders);
    return (Math.max(...ms) - Math.min(...ms)) / (mean(seg(dem)) || 1);
  });
  const fill = levels.map((lv) => lv.served / Math.max(1, lv.demand));

  document.getElementById('bw-kpi').innerHTML = kpiGroup([
    { label: '终端需求波动', value: '±' + (dsd / (mean(seg(dem)) || 1) * 100).toFixed(1) + '%', sub: `期均 ${fmt(mean(seg(dem)), 1)} 件`, cls: 't' },
    { label: '零售商订单放大', value: '×' + amps[0].toFixed(2), sub: `订单波动 ±${(sd(seg(levels[0].orders)) / (mean(seg(dem)) || 1) * 100).toFixed(1)}%`, cls: 'i' },
    { label: '分销商订单放大', value: '×' + amps[2].toFixed(2), sub: `峰值波幅 ${(peaks[2] * 100).toFixed(0)}%`, cls: 'a' },
    { label: '工厂生产订单放大', value: '×' + amps[3].toFixed(2), sub: `峰值波幅 ${(peaks[3] * 100).toFixed(0)}%`, cls: 'd' },
    { label: '全链末端满足率', value: (fill[3] * 100).toFixed(1) + '%', sub: `工厂累计欠货 ${fmt(levels[3].stockout, 0)} 件`, cls: 'p' },
  ]);

  const series = [{ name: '终端实际需求', type: 'line', color: '#0f172a', data: dem.map((d, i) => ({ x: i, y: d })), width: 2.6, opacity: 0.85 }];
  levels.forEach((lv, i) => {
    series.push({ name: `${lv.name}订单`, type: 'line', color: COLORS[i], data: lv.orders.map((q, t) => ({ x: t, y: q })), width: 1.8 });
  });
  if (C.main) C.main.destroy();
  C.main = renderChart(document.getElementById('bw-main'), {
    height: 320,
    series,
    xFmt: (t) => 'T' + Math.round(t + 1),
    yFmt: (t) => fmt(t, 0),
    xLabel: '期次',
    yLabel: '订单量（件）',
    zeroBase: false,
  });

  const invS = [2, 3].map((i) => ({
    name: `${levels[i].name}库存`,
    type: 'line',
    color: COLORS[i],
    data: levels[i].invSeries,
    width: 1.9,
  }));
  invS.push({ name: '零售商库存', type: 'line', color: COLORS[0], data: levels[0].invSeries, width: 1.6, dash: '4 3' });
  if (C.inv) C.inv.destroy();
  C.inv = renderChart(document.getElementById('bw-inv'), {
    height: 260,
    series: invS,
    hLines: [{ y: 0, color: '#94a3b8' }],
    xFmt: (t) => 'T' + Math.round(t + 1),
    yFmt: (t) => fmt(t, 0),
    xLabel: '期次',
    yLabel: '库存（件）',
    zeroBase: false,
  });

  if (C.amp) C.amp.destroy();
  C.amp = renderChart(document.getElementById('bw-amp'), {
    height: 260,
    series: [{
      name: '订单波动放大倍数',
      type: 'bar',
      color: '#0d9488',
      data: [{ x: 0, y: 1 }, ...amps.map((a, i) => ({ x: i + 1, y: a }))],
      fillOpacity: 0.85,
      barWidth: 0.6,
    }],
    hLines: [{ y: 1, color: '#dc2626', dash: '4 3', label: '终端需求=1' }],
    xCategories: ['终端需求', '零售', '批发', '分销', '工厂'],
    xType: 'category',
    yLabel: '波动放大倍数',
    legend: false,
    zeroBase: true,
  });

  const tips = [];
  const maxAmp = amps[3];
  tips.push(`终端需求只波动 <b>±${(dsd / (mean(seg(dem)) || 1) * 100).toFixed(1)}%</b>，传到工厂时生产订单的波动放大到 <b>${maxAmp.toFixed(2)} 倍</b>。这就是为什么最上游永远在救火：不是市场真的在剧烈变化，而是<b>订单信号在链条上被逐级放大了</b>。`);
  tips.push(`仿真的三个放大源：① <b>需求预测更新</b>（每级都用有限历史做移动平均/指数平滑，随机噪声被当成趋势）；② <b>提前期</b>（L 越长，安全库存目标越高，订单越集中）；③ <b>批量与订单延迟</b>（本期下单下期才被上游看到）。可以拖动参数逐个验证。`);
  if (p.L >= 3) tips.push(`当前补货提前期 ${p.L} 期、工厂生产提前期 ${p.Lp} 期。<b>把提前期从 ${p.L} 降到 1</b> 试试——放大倍数会明显下降。这是所有对策里最直接的一条。`);
  else tips.push(`当前提前期已经很短（${p.L} 期），放大倍数仍为 ${maxAmp.toFixed(2)} 倍，说明主要放大源是<b>预测方式</b>而非提前期。把移动平均期数从 ${p.n} 调大可以更平滑，但响应变慢——这正是牛鞭的两难。`);
  if (p.stepPct > 0) tips.push(`第 ${p.stepT} 期需求上台阶 +${p.stepPct}%。观察曲线：终端只是<b>平移</b>了一个台阶，而上游会出现<b>超调振荡</b>（先过度订货、再恐慌砍单），并持续多期才收敛——现实中这类振荡就是产能闲置与紧急加班的根源。`);
  const worst = levels.reduce((a, b) => (a.stockout > b.stockout ? a : b));
  tips.push(`振荡的代价：全链累计欠货 <b>${fmt(levels.reduce((s, l) => s + l.stockout, 0), 0)} 件</b>（${worst.name}最严重），而各级仓库里还压着大量库存。同一时间既缺货又积压，是典型的牛鞭症状。`);
  tips.push('<b>四条对策：</b>① 信息共享——把终端 POS/实际需求数据共享给全链，让每级都基于真实需求而不是上游订单做预测（效果最大）；② 缩短提前期——本地化、VMI、快速换产；③ 减小批量与稳定价格——取消促销性批量采购、降低最小起订量；④ 缩短链条——减少中间层级，直供+区域仓。');
  document.getElementById('bw-tips').innerHTML = tipList(tips);

  document.getElementById('bw-export').onclick = () => {
    const rows = [['期次', '终端需求', ...levels.map((l) => l.name + '订单'), ...levels.map((l) => l.name + '库存')]];
    for (let t = 0; t < T; t++) {
      rows.push([`T${t + 1}`, dem[t], ...levels.map((l) => l.orders[t]), ...levels.map((l) => Math.round(l.invSeries[t].y))]);
    }
    downloadFile('牛鞭效应仿真.csv', '\ufeff' + toCsv(rows), 'text/csv;charset=utf-8');
  };
}

export default {
  title: '牛鞭效应仿真',
  crumb: 'Bullwhip Effect Simulation',
  mount(el) {
    el.innerHTML = `
      <div class="card">
        <div class="card-h">
          <h3>仿真参数 <span class="hint">四级链条：零售商 → 批发商 → 分销商 → 工厂</span></h3>
          <div class="btn-row">
            <button class="btn btn-primary btn-sm" id="bw-run">↻ 换一组随机样本</button>
            <button class="btn btn-sm" id="bw-step">载入「需求上台阶」情景</button>
          </div>
        </div>
        <div id="bw-form" class="fields">
          <div class="field"><label>仿真期数</label><div class="range-row"><input type="range" name="T" min="30" max="120" step="10" value="60"><span class="rv" id="bw-vT">60</span></div></div>
          <div class="field"><label>终端需求均值</label><div class="range-row"><input type="range" name="D0" min="50" max="300" step="10" value="100"><span class="rv" id="bw-vD0">100</span></div></div>
          <div class="field"><label>需求随机波动 CV</label><div class="range-row"><input type="range" name="cv" min="5" max="50" step="5" value="20"><span class="rv" id="bw-vcv">20%</span></div></div>
          <div class="field"><label>补货提前期 L（期）</label><div class="range-row"><input type="range" name="L" min="1" max="6" step="1" value="2"><span class="rv" id="bw-vL">2</span></div></div>
          <div class="field"><label>工厂生产提前期（期）</label><div class="range-row"><input type="range" name="Lp" min="1" max="8" step="1" value="3"><span class="rv" id="bw-vLp">3</span></div></div>
          <div class="field"><label>目标服务水平</label>
            <select name="sl"><option value="90">90%</option><option value="95" selected>95%</option><option value="98">98%</option><option value="99">99%</option></select>
          </div>
          <div class="field"><label>需求预测方法</label>
            <select name="bmethod"><option value="ma">移动平均</option><option value="ses">指数平滑</option></select>
          </div>
          <div class="field" data-p="n"><label>移动平均期数</label><div class="range-row"><input type="range" name="bn" min="2" max="12" step="1" value="4"><span class="rv" id="bw-vn">4</span></div></div>
          <div class="field hidden" data-p="balpha"><label>平滑系数 α</label><div class="range-row"><input type="range" name="balpha" min="0.1" max="0.9" step="0.1" value="0.3"><span class="rv" id="bw-va">0.3</span></div></div>
          <div class="field"><label>需求阶跃幅度</label><div class="range-row"><input type="range" name="stepPct" min="0" max="50" step="5" value="0"><span class="rv" id="bw-vsp">0%</span></div></div>
          <div class="field"><label>阶跃发生期</label><div class="range-row"><input type="range" name="stepT" min="10" max="60" step="5" value="30"><span class="rv" id="bw-vst">30</span></div></div>
        </div>
      </div>

      <div id="bw-kpi"></div>

      <div class="card">
        <div class="card-h"><h3>订单波动沿链条放大 <span class="hint">黑线是终端真实需求，其余是各级向上游下的订单</span></h3></div>
        <div id="bw-main" class="chart-box"></div>
      </div>

      <div class="grid g2">
        <div class="card"><div class="card-h"><h3>库存振荡 <span class="hint">同一时刻既缺货又积压</span></h3></div><div id="bw-inv" class="chart-box"></div></div>
        <div class="card"><div class="card-h"><h3>逐级放大倍数 <span class="hint">订单标准差 / 需求标准差</span></h3></div><div id="bw-amp" class="chart-box"></div></div>
      </div>

      <div class="card">
        <div class="card-h"><h3>仿真结论 <span class="hint">拖动参数可实时看到对策的效果</span></h3><button class="btn btn-sm" id="bw-export">↓ 导出 CSV</button></div>
        <div id="bw-tips"></div>
      </div>

      ${note('<b>模型说明：</b>四级链条，每级用历史订单做移动平均（或指数平滑）预测，按"目标库存 = 预测×(L+1) + z·σ·√(L+1)"下单，订单向上游传递有 1 期延迟，到货有 L 期延迟，工厂生产提前期另计。放大倍数 = 各级订单序列标准差 ÷ 终端需求标准差（统计窗口已排除预热期与需求阶跃后的段落）。')}`;

    const form = document.getElementById('bw-form');
    const saved = store.get('bw', null);
    if (saved) {
      for (const k of ['T', 'D0', 'cv', 'L', 'Lp', 'sl', 'bmethod', 'bn', 'balpha', 'stepPct', 'stepT']) {
        const inp = form.querySelector(`[name=${k}]`);
        if (inp && saved[k] !== undefined) inp.value = saved[k];
      }
    }
    const sync = () => {
      const v = readForm(form);
      document.getElementById('bw-vT').textContent = v.T;
      document.getElementById('bw-vD0').textContent = v.D0;
      document.getElementById('bw-vcv').textContent = v.cv + '%';
      document.getElementById('bw-vL').textContent = v.L;
      document.getElementById('bw-vLp').textContent = v.Lp;
      document.getElementById('bw-vn').textContent = v.bn;
      document.getElementById('bw-va').textContent = Number(v.balpha).toFixed(1);
      document.getElementById('bw-vsp').textContent = v.stepPct + '%';
      document.getElementById('bw-vst').textContent = v.stepT;
    };
    form.addEventListener('input', () => {
      sync();
      render();
    });
    document.getElementById('bw-run').addEventListener('click', () => {
      SEED = (SEED * 1103515245 + 12345) % 2147483647;
      render();
    });
    document.getElementById('bw-step').addEventListener('click', () => {
      form.querySelector('[name=stepPct]').value = 20;
      form.querySelector('[name=stepT]').value = 30;
      sync();
      render();
    });
    sync();
    render();
  },
};
