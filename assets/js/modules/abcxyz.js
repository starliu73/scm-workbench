import { renderChart } from '../charts.js';
import { fmt, fmtInt, fmtPct, mean, std } from '../utils.js';
import { kpiGroup, note, tipList } from '../ui.js';
import { store, readForm } from '../store.js';
import { downloadFile, toCsv } from '../utils.js';

const S_SUM = `M6不锈钢螺栓,0.8,120000,0.25
铝型材4040,42,3200,0.35
步进电机57,186,850,0.55
PLC主控模块,1250,120,0.30
伺服驱动器,2180,46,0.85
气缸SC63,155,620,0.45
接近开关,68,2400,0.28
继电器24V,26,5200,0.32
电源模块24V5A,132,960,0.40
连接器套件,18,7400,0.22
微型轴承,34,3100,0.50
同步带,88,480,0.65
导轨滑块,265,260,0.60
散热风扇4020,45,1900,0.38
线束总成,62,1350,0.75
保险丝10A,3.5,22000,0.30
电解电容470uF,1.2,46000,0.42
LED指示灯,6.5,8800,0.26
按钮开关,12,4100,0.33
端子排,9,6300,0.29`;

const S_MON = `主控板A,890,42,38,51,60,66,71,64,58,72,80,55,45
传感器B,145,210,195,230,240,215,205,198,225,260,275,240,205
气缸总成C,320,18,22,25,30,28,26,24,29,33,35,26,20
线束D,62,150,142,168,175,160,155,148,170,190,205,178,152
五金包E,25,620,580,700,730,690,660,640,720,800,860,740,630
轴承F,34,290,270,310,330,315,300,290,325,360,380,330,285
电源G,132,95,88,102,110,105,100,96,108,120,128,112,96
包装箱H,12,1400,1300,1550,1620,1520,1460,1400,1580,1750,1880,1600,1380`;

const STRATEGY = {
  AX: '连续盘点 (s,S)，服务水平 98%+；重点谈价格与 VMI/JIT，压库存天数',
  AY: '滚动预测 + 安全库存，服务水平 95-98%；与销售协同做需求感知',
  AZ: '高值高波动最危险：走 MTO/按需采购，缩短提前期，减少备货并准备替代料',
  BX: '定期检查 + 定量订货，服务水平 95%；可适度合并订单摊薄订货成本',
  BY: '定量订货 + 中等安全库存，服务水平 92-95%；季度复核参数',
  BZ: '集中订单减少频次，服务水平 90%；推动标准化与料号合并',
  CX: '双仓法/看板，大批量低频率，服务水平 95%——低值料多备一点成本很低',
  CY: '简化管理，定期订货，服务水平 90%；尽量与 C-X 类合并采购',
  CZ: '不设常规备货，按需采购；优先评估淘汰、标准化或外包',
};

const CELL_CLS = { AX: 'm1', AY: 'm1', AZ: 'm1', BX: 'm0', BY: 'm0', BZ: 'm2', CX: 'm3', CY: 'm3', CZ: 'm2' };

function parseSkus(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const cols = line.split(/[,，\t]/).map((s) => s.trim()).filter((s) => s.length);
    const name = cols[0];
    const price = Number(cols[1]);
    if (!name || !Number.isFinite(price)) continue;
    if (cols.length === 3) {
      const qty = Number(cols[2]);
      if (!Number.isFinite(qty)) continue;
      out.push({ name, price, qty, cv: 0.3 });
    } else if (cols.length === 4) {
      const qty = Number(cols[2]);
      const c = Number(cols[3]);
      if (!Number.isFinite(qty)) continue;
      out.push({ name, price, qty, cv: Number.isFinite(c) ? c : 0.3 });
    } else {
      const months = cols.slice(2).map(Number).filter(Number.isFinite);
      if (months.length < 2) continue;
      const mu = mean(months);
      const sd = std(months);
      out.push({ name, price, qty: months.reduce((s, v) => s + v, 0), cv: mu > 0 ? sd / mu : 0, months });
    }
  }
  return out;
}

function classify(items, aCut, bCut, xCut, yCut) {
  const sorted = [...items].sort((p, q) => q.value - p.value);
  const total = sorted.reduce((s, it) => s + it.value, 0) || 1;
  let cum = 0;
  for (const it of sorted) {
    cum += it.value;
    it.cum = cum / total;
    it.abc = it.cum <= aCut / 100 ? 'A' : it.cum <= bCut / 100 ? 'B' : 'C';
    it.xyz = it.cv < xCut / 100 ? 'X' : it.cv <= yCut / 100 ? 'Y' : 'Z';
    it.combo = it.abc + it.xyz;
  }
  return { sorted, total };
}

let C = { pareto: null, scatter: null };

function render() {
  const v = readForm(document.getElementById('ax-form'));
  store.set('ax', v);
  const items = parseSkus(document.getElementById('ax-data').value);
  if (items.length < 2) {
    document.getElementById('ax-warn').innerHTML = note('至少需要 2 行有效数据。支持三种格式：<b>①名称,单价,年需求量,变异系数</b>（最简）；<b>②名称,单价,年需求量</b>（CV 默认 0.3）；<b>③名称,单价,1月,2月,…,12月</b>（自动算 CV）。', 'w');
    return;
  }
  document.getElementById('ax-warn').innerHTML = '';
  for (const it of items) it.value = it.qty * it.price;
  const { sorted, total } = classify(items, v.aCut, v.bCut, v.xCut, v.yCut);

  const cnt = { A: 0, B: 0, C: 0 };
  const val = { A: 0, B: 0, C: 0 };
  const xcnt = { X: 0, Y: 0, Z: 0 };
  for (const it of sorted) {
    cnt[it.abc]++;
    val[it.abc] += it.value;
    xcnt[it.xyz]++;
  }
  const n = sorted.length;

  document.getElementById('ax-kpi').innerHTML = kpiGroup([
    { label: 'SKU 总数', value: n, sub: `年耗用总额 ¥${fmt(total, 0)}`, cls: 't' },
    { label: 'A 类：数量 / 金额', value: `${cnt.A} 个 / ${fmtPct(val.A / total)}`, sub: `${fmtPct(cnt.A / n)} 的 SKU 占 ${fmtPct(val.A / total)} 的钱`, cls: 'd' },
    { label: 'B 类：数量 / 金额', value: `${cnt.B} 个 / ${fmtPct(val.B / total)}`, sub: `占比 ${fmtPct(cnt.B / n)}`, cls: 'a' },
    { label: 'C 类：数量 / 金额', value: `${cnt.C} 个 / ${fmtPct(val.C / total)}`, sub: `${fmtPct(cnt.C / n)} 的 SKU 只占 ${fmtPct(val.C / total)}`, cls: 'i' },
    { label: '需求波动构成', value: `X${xcnt.X} · Y${xcnt.Y} · Z${xcnt.Z}`, sub: `平均 CV ${fmtPct(mean(sorted.map((s) => s.cv)))}`, cls: 'p' },
  ]);

  // 帕累托
  const bars = sorted.map((it, i) => ({ x: i, y: it.value }));
  const cumLine = sorted.map((it, i) => ({ x: i, y: it.cum * 100 }));
  if (C.pareto) C.pareto.destroy();
  C.pareto = renderChart(document.getElementById('ax-pareto'), {
    height: 290,
    series: [
      { name: '年耗用金额', type: 'bar', color: '#0d9488', data: bars, fillOpacity: 0.8, barWidth: 0.72 },
      { name: '累计占比', type: 'line', color: '#f59e0b', data: cumLine, width: 2.2, axis: 'right' },
    ],
    hLines: [
      { y: v.aCut, color: '#dc2626', dash: '4 4' },
      { y: v.bCut, color: '#94a3b8', dash: '4 4' },
    ],
    yFmt: (t) => '¥' + fmt(t, 0),
    y2Fmt: (t) => fmt(t, 0) + '%',
    y2Min: 0,
    y2Max: 100,
    xFmt: (t) => '#' + Math.round(t + 1),
    xLabel: 'SKU（按金额降序）',
    yLabel: '年耗用金额',
    zeroBase: true,
    tipTitle: (p) => sorted[Math.round(p.x)] ? sorted[Math.round(p.x)].name : '',
  });

  // 散点
  const groups = [
    { k: 'A', c: '#dc2626' },
    { k: 'B', c: '#f59e0b' },
    { k: 'C', c: '#2563eb' },
  ];
  const sc = groups.map((g) => ({
    name: `${g.k} 类`,
    type: 'bubble',
    color: g.c,
    data: sorted.filter((it) => it.abc === g.k).map((it) => ({ x: it.cv, y: it.value, r: 6 })),
    tipFmt: (p) => `${g.k} 类：CV ${(p.x * 100).toFixed(0)}%`,
  })).filter((s) => s.data.length);
  if (C.scatter) C.scatter.destroy();
  C.scatter = renderChart(document.getElementById('ax-scatter'), {
    height: 290,
    series: sc,
    vLines: [
      { x: v.xCut / 100, color: '#94a3b8', dash: '3 3', label: 'X/Y' },
      { x: v.yCut / 100, color: '#94a3b8', dash: '3 3', label: 'Y/Z' },
    ],
    xMin: 0,
    xFmt: (t) => (t * 100).toFixed(0) + '%',
    yFmt: (t) => '¥' + fmt(t, 0),
    xLabel: '需求变异系数 CV（波动性）',
    yLabel: '年耗用金额（重要性）',
    zeroBase: true,
  });

  // 矩阵
  const cells = {};
  for (const a of ['A', 'B', 'C']) {
    for (const x of ['X', 'Y', 'Z']) {
      const list = sorted.filter((it) => it.combo === a + x);
      cells[a + x] = list;
    }
  }
  const order = ['AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ'];
  document.getElementById('ax-matrix').innerHTML = `
    <div class="matrix">
      <div></div>
      <div class="mxh">X 稳定<br>CV&lt;${v.xCut}%</div>
      <div class="mxh">Y 中等<br>${v.xCut}-${v.yCut}%</div>
      <div class="mxh">Z 波动<br>&gt;${v.yCut}%</div>
      ${['A', 'B', 'C'].map((a) => `
        <div class="myl">${a} 类</div>
        ${['X', 'Y', 'Z'].map((x) => {
          const list = cells[a + x];
          const sv = list.reduce((s, it) => s + it.value, 0);
          const names = list.slice(0, 3).map((it) => it.name);
          return `<div class="mcell ${CELL_CLS[a + x]}">
            <div class="mk"><span class="mkk">${a}${x}</span><span class="mct">${list.length} 个 · ${fmtPct(sv / total)}</span></div>
            <div class="msku">${names.length ? names.join('、') + (list.length > 3 ? ` 等 ${list.length} 个` : '') : '<span style="color:var(--muted-2)">—</span>'}</div>
            <div class="mstr">${STRATEGY[a + x]}</div>
          </div>`;
        }).join('')}
      `).join('')}
    </div>`;

  // 明细表
  const rows = [['SKU', '单价', '年需求量', '年耗用金额', '累计占比', 'CV', '金额类', '波动类', '管控策略']];
  for (const it of sorted) {
    rows.push([it.name, it.price, fmtInt(it.qty), '¥' + fmt(it.value, 0), fmtPct(it.cum), fmtPct(it.cv, 0), it.abc, it.xyz, STRATEGY[it.combo]]);
  }
  document.getElementById('ax-table').innerHTML = `
    <table>
      <thead><tr>${rows[0].map((t, i) => `<th class="${i === 0 || i === 8 ? 'txt' : ''}">${t}</th>`).join('')}</tr></thead>
      <tbody>${rows.slice(1).map((r) => `
        <tr>
          <td class="txt">${r[0]}</td>
          <td>¥${r[1]}</td>
          <td>${r[2]}</td>
          <td>${r[3]}</td>
          <td>${r[4]}</td>
          <td>${r[5]}</td>
          <td><span class="badge ${r[6] === 'A' ? 'b-d' : r[6] === 'B' ? 'b-c' : 'b-b'}">${r[6]}</span></td>
          <td><span class="badge ${r[7] === 'Z' ? 'b-d' : r[7] === 'Y' ? 'b-c' : 'b-a'}">${r[7]}</span></td>
          <td class="txt" style="white-space:normal;min-width:260px">${r[8]}</td>
        </tr>`).join('')}</tbody>
    </table>`;

  // 结论
  const tips = [];
  const aList = sorted.filter((it) => it.abc === 'A');
  tips.push(`<b>A 类 ${aList.length} 个 SKU 占了 ${fmtPct(val.A / total)} 的年耗用金额</b>（${aList.map((it) => it.name).slice(0, 4).join('、')}${aList.length > 4 ? ' 等' : ''}）。这些应该拿到最高的管理颗粒度：单独建预测、单独设服务水平、单独谈价。`);
  const cz = sorted.filter((it) => it.combo === 'CZ');
  if (cz.length) tips.push(`识别出 <b>${cz.length} 个 C-Z 类 SKU</b>（${cz.map((it) => it.name).slice(0, 4).join('、')}${cz.length > 4 ? ' 等' : ''}）：金额低且需求极不稳定，最不值得占用库存。建议改为按需采购、不设常规库存，并评估标准化或淘汰。`);
  const az = sorted.filter((it) => it.combo === 'AZ');
  if (az.length) tips.push(`<b>${az.length} 个 A-Z 类 SKU</b>（${az.map((it) => it.name).join('、')}）是风险最高的组合：金额高又难预测。靠堆安全库存没有出路，应优先缩短提前期、改 MTO、或建立替代料与备用供应商。`);
  const xr = xcnt.X / n;
  if (xr > 0.6) tips.push(`X 类占 ${fmtPct(xr)}，需求整体<b>可预测性较好</b>，具备推进 VMI、看板等拉动式补货的基础条件。`);
  else if (xr < 0.25) tips.push(`X 类仅占 ${fmtPct(xr)}，需求<b>波动普遍偏大</b>。先别急着上精细算法，把促销节奏、客户订单批量、最小起订量这些"人为波动源"梳理掉，收益比换模型更直接。`);
  const cShare = val.C / total;
  tips.push(`C 类 SKU 数占 ${fmtPct(cnt.C / n)} 但金额只占 ${fmtPct(cShare)}。对它们的正确做法不是"精确管理"而是<b>降低管理动作本身</b>：双仓法、看板、年度框架协议 + 自动补货，把 S&OP 的时间腾给 A 类。`);
  document.getElementById('ax-tips').innerHTML = tipList(tips);

  document.getElementById('ax-export').onclick = () => {
    downloadFile('ABC-XYZ分类结果.csv', '\ufeff' + toCsv(rows), 'text/csv;charset=utf-8');
  };
}

export default {
  title: 'ABC-XYZ 分类',
  crumb: 'ABC / XYZ Segmentation',
  mount(el) {
    el.innerHTML = `
      <div class="card">
        <div class="card-h">
          <h3>SKU 数据 <span class="hint">每行一个 SKU，逗号 / 制表符分隔，可直接从 Excel 复制</span></h3>
          <div class="btn-row">
            <button class="btn btn-sm" data-s="sum">汇总示例</button>
            <button class="btn btn-sm" data-s="mon">月度明细示例</button>
          </div>
        </div>
        <textarea id="ax-data" rows="8">${S_SUM}</textarea>
        <div class="mt8" style="font-size:12px;color:var(--muted)">
          格式：<span class="tag">名称,单价,年需求量,变异系数</span>
          <span class="tag">名称,单价,年需求量</span>
          <span class="tag">名称,单价,1月,2月,…,12月</span>
        </div>
        <div id="ax-form" class="fields mt12">
          <div class="field"><label>A 类累计金额上限</label><div class="suffix"><input type="number" name="aCut" value="80" min="50" max="95" step="1"><span class="su">%</span></div></div>
          <div class="field"><label>B 类累计金额上限</label><div class="suffix"><input type="number" name="bCut" value="95" min="60" max="99" step="1"><span class="su">%</span></div></div>
          <div class="field"><label>X 类 CV 上限</label><div class="suffix"><input type="number" name="xCut" value="50" min="10" max="90" step="5"><span class="su">%</span></div></div>
          <div class="field"><label>Y 类 CV 上限</label><div class="suffix"><input type="number" name="yCut" value="100" min="20" max="200" step="10"><span class="su">%</span></div></div>
        </div>
        <div id="ax-warn" class="mt8"></div>
      </div>

      <div id="ax-kpi"></div>

      <div class="grid g2">
        <div class="card"><div class="card-h"><h3>帕累托分析 <span class="hint">金额降序 + 累计占比</span></h3></div><div id="ax-pareto" class="chart-box"></div></div>
        <div class="card"><div class="card-h"><h3>重要性 × 波动性 <span class="hint">纵轴金额，横轴 CV</span></h3></div><div id="ax-scatter" class="chart-box"></div></div>
      </div>

      <div class="card">
        <div class="card-h"><h3>九宫格管控矩阵 <span class="hint">每格给出具体策略，不要对所有 SKU 用同一套参数</span></h3></div>
        <div id="ax-matrix"></div>
      </div>

      <div class="card">
        <div class="card-h">
          <h3>结论与行动建议</h3>
        </div>
        <div id="ax-tips"></div>
      </div>

      <div class="card">
        <div class="card-h"><h3>SKU 明细 <span class="hint">按年耗用金额降序</span></h3><button class="btn btn-sm" id="ax-export">↓ 导出 CSV</button></div>
        <div class="tw"><div id="ax-table"></div></div>
      </div>

      ${note('<b>XYZ 的判定口径：</b>CV（变异系数）= 需求标准差 ÷ 需求均值。X 类 CV<50%（需求平稳、好预测）；Y 类 50%-100%（有一定波动）；Z 类 >100%（间歇性需求、极难预测）。阈值可按行业调整——快消常用 20%/50%，工业备件常放宽到 50%/100%。')}`;

    const saved = store.get('ax', null);
    if (saved) {
      for (const k of ['aCut', 'bCut', 'xCut', 'yCut']) {
        if (saved[k]) document.querySelector(`#ax-form [name=${k}]`).value = saved[k];
      }
    }
    el.querySelectorAll('[data-s]').forEach((b) => {
      b.addEventListener('click', () => {
        document.getElementById('ax-data').value = b.dataset.s === 'sum' ? S_SUM : S_MON;
        render();
      });
    });
    document.getElementById('ax-data').addEventListener('input', render);
    document.getElementById('ax-form').addEventListener('input', render);
    render();
  },
};
