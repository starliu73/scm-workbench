import { renderRadar } from '../charts.js';
import { clamp, fmt } from '../utils.js';
import { kpiGroup, note, tipList } from '../ui.js';
import { store, readForm, writeForm } from '../store.js';

const DIMS = [
  { key: 'mape', name: '需求预测精度', unit: '%', def: 22, w: 0.15, pts: [[8, 100], [20, 70], [35, 40], [60, 0]], desc: '预测 MAPE', better: '低' },
  { key: 'days', name: '库存周转天数', unit: '天', def: 62, w: 0.2, pts: [[30, 100], [60, 70], [100, 40], [180, 0]], desc: '成品+原材料库存可供天数', better: '低' },
  { key: 'otif', name: '订单准时足量交付率', unit: '%', def: 91, w: 0.25, pts: [[70, 0], [88, 50], [95, 80], [99, 100]], desc: 'OTIF', better: '高' },
  { key: 'stockout', name: '缺货率', unit: '%', def: 3.5, w: 0.15, pts: [[0.5, 100], [3, 70], [8, 40], [15, 0]], desc: '缺货订单占比', better: '低' },
  { key: 'lead', name: '采购提前期', unit: '天', def: 21, w: 0.1, pts: [[5, 100], [15, 75], [35, 45], [60, 0]], desc: '下单到入库', better: '低' },
  { key: 'cost', name: '供应链成本占营收', unit: '%', def: 13, w: 0.15, pts: [[7, 100], [12, 70], [18, 40], [26, 0]], desc: '采购+物流+仓储+缺货损失', better: '低' },
];

const MODULES = [
  { key: 'forecast', ic: '◢', t: '需求预测', d: '移动平均 / 指数平滑 / Holt 趋势 / 季节性，自动寻优并给出预测区间' },
  { key: 'inventory', ic: '▣', t: '库存优化', d: 'EOQ 经济订货批量、安全库存、再订货点与库存水位仿真' },
  { key: 'abc', ic: '⊞', t: 'ABC-XYZ 分类', d: '金额 ABC × 波动 XYZ 九宫格，输出差异化管控策略' },
  { key: 'supplier', ic: '⬡', t: '供应商评估', d: '六维加权打分卡、雷达对比、采购份额建议与 Kraljic 定位' },
  { key: 'bullwhip', ic: '∿', t: '牛鞭效应仿真', d: '多级供应链啤酒游戏仿真，量化订单放大倍数' },
  { key: 'network', ic: '◎', t: '网络选址优化', d: '重心法单仓选址、K-means 多仓规划与总吨公里对比' },
];

function render() {
  const root = document.getElementById('ov-body');
  const form = document.getElementById('ov-form');
  const v = readForm(form);
  store.set('ov', v);

  const scores = DIMS.map((d) => {
    const raw = Number(v[d.key]);
    return { d, raw, s: clamp(Math.round(
      (raw - d.pts[0][0]) === 0 ? d.pts[0][1] : interpolate(raw, d.pts, d.better === '低')
    ), 0, 100) };
  });
  let total = 0;
  let wsum = 0;
  for (const { d, s } of scores) {
    total += s * d.w;
    wsum += d.w;
  }
  total = Math.round(total / wsum);
  const grade = total >= 85 ? { t: 'A', c: '优秀', cl: 'b-a' } : total >= 70 ? { t: 'B', c: '良好', cl: 'b-b' } : total >= 55 ? { t: 'C', c: '一般', cl: 'b-c' } : { t: 'D', c: '待改善', cl: 'b-d' };

  document.getElementById('ov-score').innerHTML = `
    <div style="display:flex;align-items:baseline;gap:6px">
      <span style="font-size:38px;font-weight:750;letter-spacing:-.03em;line-height:1">${total}</span>
      <span style="color:var(--muted);font-size:13px">/ 100</span>
      <span class="badge ${grade.cl}" style="margin-left:6px">${grade.t} · ${grade.c}</span>
    </div>
    <div style="color:var(--muted);font-size:12.5px;margin-top:4px">${gradeText(total)}</div>`;

  const sorted = [...scores].sort((a, b) => a.s - b.s);

  document.getElementById('ov-kpi').innerHTML = kpiGroup([
    { label: '加权健康分', value: total + '<span style="font-size:13px;color:var(--muted)"> 分</span>', sub: `等级 ${grade.t}（${grade.c}）`, cls: 't' },
    { label: '最大短板', value: sorted[0].d.name, sub: `得分 ${sorted[0].s}（${sorted[0].raw} ${sorted[0].d.unit}）`, cls: 'd' },
    { label: '次优短板', value: sorted[1].d.name, sub: `得分 ${sorted[1].s}（${sorted[1].raw} ${sorted[1].d.unit}）`, cls: 'a' },
    { label: '最强项', value: sorted[sorted.length - 1].d.name, sub: `得分 ${sorted[sorted.length - 1].s}`, cls: 'i' },
  ]);

  renderRadar(document.getElementById('ov-radar'), {
    size: 320,
    max: 100,
    axes: DIMS.map((d) => ({ name: d.name })),
    series: [
      { name: '你的得分', color: '#0d9488', values: scores.map((s) => s.s) },
      { name: '行业良好线(80)', color: '#f59e0b', values: DIMS.map(() => 80), fillOpacity: 0 },
    ],
  });

  document.getElementById('ov-table').innerHTML = `
    <table>
      <thead><tr><th class="txt">维度</th><th>当前值</th><th>得分</th><th>权重</th><th class="txt">状态</th></tr></thead>
      <tbody>${scores.map(({ d, raw, s }) => `
        <tr>
          <td class="txt">${d.name}</td>
          <td>${fmt(raw, 1)}${d.unit}</td>
          <td>${s}</td>
          <td>${Math.round(d.w * 100)}%</td>
          <td class="txt"><span class="badge ${s >= 80 ? 'b-a' : s >= 60 ? 'b-b' : s >= 40 ? 'b-c' : 'b-d'}">${s >= 80 ? '达标' : s >= 60 ? '接近' : s >= 40 ? '偏低' : '亟需改善'}</span></td>
        </tr>`).join('')}</tbody>
    </table>`;

  const advice = sorted.slice(0, 3).map(({ d, s }) => {
    const a = ADVICE[d.key];
    return `<b>${d.name}（${s} 分，${d.raw} ${d.unit}）：</b>${a}`;
  });
  document.getElementById('ov-advice').innerHTML = tipList(advice);
}

function interpolate(x, pts, lowerBetter) {
  // pts 按 x 递增；分数随 x 上升或下降
  const arr = lowerBetter ? [...pts].reverse() : pts;
  if (x <= arr[0][0]) return arr[0][1];
  if (x >= arr[arr.length - 1][0]) return arr[arr.length - 1][1];
  for (let i = 1; i < arr.length; i++) {
    if (x <= arr[i][0]) {
      const [x0, y0] = arr[i - 1];
      const [x1, y1] = arr[i];
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return 0;
}

function gradeText(t) {
  if (t >= 85) return '供应链协同水平处于行业上游，可重点投入预测精度与端到端可视化。';
  if (t >= 70) return '整体健康，主要改善空间在库存结构与服务水平的平衡。';
  if (t >= 55) return '存在明显短板，建议按下方优先级逐项攻坚。';
  return '供应链存在系统性风险，建议先解决最薄弱的 1-2 项。';
}

const ADVICE = {
  mape: '用「需求预测」模块换一种方法（Holt 趋势或季节性）并开启自动寻优，通常能把 MAPE 降低 5-15 个百分点；同时把促销/大客户订单作为外部变量单独处理。',
  days: '用「库存优化」模块重算 EOQ 与安全库存，把资金从 C 类慢动销 SKU 里抽出来；配合「ABC-XYZ」对 C-Z 类做按需采购或取消备货。',
  otif: '用「供应商评估」找出交付维度得分低的供应商，把份额向其替代源转移；同时用「牛鞭效应仿真」确认提前期与预测方法造成的失真幅度。',
  stockout: '提高 A-X 类 SKU 的服务水平（如 95%→98%），但只对这少数 SKU 提，避免全线上调导致库存暴涨；同步缩短补货提前期。',
  lead: '提前期每缩短一半，安全库存可降低约 30%。优先级：本地化供应、VMI/寄售、提高订货频次、标准化料号。',
  cost: '用「网络选址优化」复核仓网结构，通常 2-3 仓比单仓可省 10-25% 干线运费；同时核查紧急空运与加急采购的支出占比。',
};

export default {
  title: '健康度体检',
  crumb: 'Supply Chain Health Check',
  mount(el) {
    el.innerHTML = `
      <div class="card">
        <div class="card-h">
          <h3>供应链健康度自评 <span class="hint">填入 6 项关键指标，立即得到加权评分与改善优先级</span></h3>
          <button class="btn btn-sm" id="ov-sample">载入示例</button>
        </div>
        <div class="fields" id="ov-form">
          ${DIMS.map((d) => `
            <div class="field">
              <label>${d.name} <span class="fq" title="${d.desc}（越${d.better}越好）">?</span></label>
              <div class="suffix"><input type="number" name="${d.key}" value="${d.def}" min="0" step="0.1"><span class="su">${d.unit}</span></div>
            </div>`).join('')}
        </div>
      </div>

      <div class="grid g-2-1">
        <div class="card" style="margin:0">
          <div class="card-h"><h3>诊断结论</h3></div>
          <div id="ov-kpi"></div>
          <div class="sec-title">改善优先级（按短板排序）</div>
          <div id="ov-advice"></div>
          <div id="ov-score" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line)"></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:16px">
          <div class="card" style="margin:0">
            <div class="card-h"><h3>能力雷达</h3><span class="hint">对比行业良好线</span></div>
            <div id="ov-radar" class="chart-box"></div>
          </div>
          <div class="card" style="margin:0">
            <div class="card-h"><h3>明细</h3></div>
            <div class="tw"><div id="ov-table"></div></div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-h"><h3>工具箱 <span class="hint">进入对应模块继续深挖</span></h3></div>
        <div class="grid g3" id="ov-mod">
          ${MODULES.map((m) => `
            <button class="card" data-go="${m.key}" style="margin:0;text-align:left;cursor:pointer;transition:transform .15s,box-shadow .15s">
              <div style="display:flex;align-items:center;gap:9px">
                <span style="width:30px;height:30px;border-radius:8px;background:var(--brand-l);color:var(--brand-d);display:grid;place-items:center;font-size:15px">${m.ic}</span>
                <b style="font-size:14px">${m.t}</b>
              </div>
              <div style="color:var(--muted);font-size:12.5px;margin-top:7px;line-height:1.6">${m.d}</div>
            </button>`).join('')}
        </div>
      </div>

      ${note('<b>评分口径：</b>六项指标按插值映射到 0-100 分，再按预测 15%、周转 20%、OTIF 25%、缺货 15%、提前期 10%、成本 15% 加权。基准参照离散制造与快消行业的常见水平，可用于横向对比与年度追踪，不建议直接跨行业比较。')}

      <div class="card" style="margin-top:16px">
        <div class="card-h"><h3>怎么用这套工具</h3></div>
        ${tipList([
          '<b>先体检：</b>把 6 项指标填准，得到短板优先级，再按顺序进对应模块。',
          '<b>再算账：</b>需求预测解决"要多少"，库存优化解决"订多少、何时订"，两者是上下游关系——预测误差直接进入安全库存公式。',
          '<b>分层管控：</b>ABC-XYZ 告诉你哪些 SKU 值得精细管理，哪些该放开；不要对所有 SKU 用同一套参数。',
          '<b>看系统效应：</b>牛鞭效应仿真能解释为什么终端只是小幅波动、工厂却在救火；网络选址则给出仓网结构的成本底线。',
          '<b>全部本地运行：</b>所有计算都在浏览器里完成，数据不上传；页面自带的示例数据可直接替换成你自己的。',
        ])}
      </div>`;

    const form = document.getElementById('ov-form');
    writeForm(form, store.get('ov', {}));
    form.addEventListener('input', render);

    document.getElementById('ov-sample').addEventListener('click', () => {
      writeForm(form, { mape: 14, days: 45, otif: 96, stockout: 1.8, lead: 12, cost: 9.5 });
      render();
    });
    document.getElementById('ov-mod').addEventListener('click', (e) => {
      const b = e.target.closest('[data-go]');
      if (b) location.hash = b.dataset.go;
    });
    render();
  },
};
