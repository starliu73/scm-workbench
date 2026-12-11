import { renderChart, renderRadar } from '../charts.js';
import { fmt, fmtInt } from '../utils.js';
import { kpiGroup, note, tipList } from '../ui.js';
import { store, readForm } from '../store.js';
import { downloadFile, toCsv } from '../utils.js';

const DIMS = [
  { k: 'price', n: '价格竞争力', d: '相对市场水平的采购成本优势' },
  { k: 'quality', n: '质量水平', d: '来料合格率、批次稳定性、质量体系' },
  { k: 'delivery', n: '交付能力', d: 'OTIF 准时足量交付率、交期长度' },
  { k: 'response', n: '响应速度', d: '紧急订单、改单、异常响应时效' },
  { k: 'tech', n: '技术能力', d: '协同研发、工艺支持、工程变更响应' },
  { k: 'finance', n: '财务与持续性', d: '经营稳健度、合规、产能保障' },
];

const PRESETS = {
  balance: { name: '均衡', w: [5, 5, 5, 5, 5, 5] },
  cost: { name: '成本优先', w: [10, 6, 6, 3, 2, 3] },
  quality: { name: '质量优先', w: [5, 10, 7, 4, 4, 4] },
  delivery: { name: '交付优先', w: [5, 7, 10, 7, 3, 4] },
};

const SAMPLE = `华东精工,82,95,88,90,85,92,1250,35
南方精密,95,78,72,80,70,85,860,45
恒信电子,70,88,95,85,80,78,2100,30
德胜制造,88,82,80,88,92,90,640,55
快捷五金,98,65,90,95,60,70,320,25
联合材料,76,90,85,70,78,88,1480,40`;

function parseSups(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const c = line.split(/[,，\t]/).map((s) => s.trim()).filter((s) => s.length);
    if (c.length < 7) continue;
    const nums = c.slice(1).map(Number);
    out.push({
      name: c[0],
      s: DIMS.map((d, i) => (Number.isFinite(nums[i]) ? Math.min(100, Math.max(0, nums[i])) : 60)),
      spend: Number.isFinite(nums[6]) ? nums[6] : 0,
      risk: Number.isFinite(nums[7]) ? Math.min(100, Math.max(0, nums[7])) : 50,
    });
  }
  return out;
}

function score(s, w) {
  let a = 0;
  let b = 0;
  for (let i = 0; i < 6; i++) {
    a += w[i] * s[i];
    b += w[i];
  }
  return b ? a / b : 0;
}

function grade(t) {
  if (t >= 85) return { t: 'A', c: '核心供应商', cl: 'b-a' };
  if (t >= 75) return { t: 'B', c: '合格供应商', cl: 'b-b' };
  if (t >= 62) return { t: 'C', c: '观察供应商', cl: 'b-c' };
  return { t: 'D', c: '待淘汰/整改', cl: 'b-d' };
}

/** 带上限的份额分配（water-filling） */
function allocate(items, caps) {
  const share = items.map((it) => (it.score >= 62 ? Math.pow(Math.max(0, it.score - 60), 2) : 0));
  let total = share.reduce((s, v) => s + v, 0);
  if (total <= 0) {
    const n = items.length;
    return items.map(() => 1 / n);
  }
  let res = share.map((v) => v / total);
  for (let iter = 0; iter < 40; iter++) {
    let over = 0;
    const active = [];
    res.forEach((v, i) => {
      if (v > caps[i] + 1e-9) {
        over += v - caps[i];
        res[i] = caps[i];
      } else {
        active.push(i);
      }
    });
    if (over < 1e-9 || !active.length) break;
    // 把超出的份额按权重分给未达上限者
    const wsum = active.reduce((s, i) => s + share[i], 0);
    if (wsum <= 0) break;
    for (const i of active) res[i] += (over * share[i]) / wsum;
    // 重分配后可能再次超限，循环处理
    over = 0;
    const act2 = [];
    res.forEach((v, i) => {
      if (v > caps[i] + 1e-9) {
        over += v - caps[i];
        res[i] = caps[i];
      } else act2.push(i);
    });
    if (over < 1e-9 || !act2.length) break;
    const w2 = act2.reduce((s, i) => s + share[i], 0);
    if (w2 <= 0) break;
    for (const i of act2) res[i] += (over * share[i]) / w2;
  }
  const sum = res.reduce((s, v) => s + v, 0);
  return res.map((v) => v / sum);
}

let C = { bar: null, kral: null };

function render() {
  const form = document.getElementById('sp-form');
  const v = readForm(form);
  store.set('sp', v);
  const w = DIMS.map((d) => Math.max(0, Number(v['w_' + d.k]) || 0));
  const wsum = w.reduce((s, x) => s + x, 0) || 1;
  const wn = w.map((x) => (x / wsum) * 100);

  document.querySelectorAll('#sp-form .wv').forEach((el) => {
    el.textContent = (Number(el.parentElement.querySelector('input').value) || 0) + '';
  });
  document.getElementById('sp-wsum').textContent = wn.map((x, i) => `${DIMS[i].n} ${x.toFixed(0)}%`).join(' · ');

  const sups = parseSups(document.getElementById('sp-data').value);
  if (sups.length < 2) {
    document.getElementById('sp-warn').innerHTML = note('请至少输入 2 家供应商。格式：<b>名称,价格分,质量分,交付分,响应分,技术分,财务分,年采购额(万),供应风险分</b>，各分数 0-100，后两列可省略。', 'w');
    return;
  }
  document.getElementById('sp-warn').innerHTML = '';

  for (const s of sups) {
    s.score = score(s.s, w);
    s.g = grade(s.score);
    const maxI = s.s.indexOf(Math.max(...s.s));
    const minI = s.s.indexOf(Math.min(...s.s));
    s.best = DIMS[maxI].n;
    s.worst = DIMS[minI].n;
    s.worstI = minI;
  }
  const rank = [...sups].sort((a, b) => b.score - a.score);
  const top = rank[0];
  const totalSpend = sups.reduce((s, x) => s + x.spend, 0);
  const wAvg = sups.reduce((s, x) => s + x.score * x.spend, 0) / Math.max(1, totalSpend);

  document.getElementById('sp-kpi').innerHTML = kpiGroup([
    { label: `领先供应商`, value: top.name, sub: `综合得分 ${top.score.toFixed(1)}（${top.g.t} 级）`, cls: 't' },
    { label: '加权平均得分', value: wAvg.toFixed(1), sub: '按年采购额加权', cls: 'i' },
    { label: 'A/B 级供应商', value: `${sups.filter((s) => 'AB'.includes(s.g.t)).length} / ${sups.length}`, sub: `C/D 级 ${sups.filter((s) => 'CD'.includes(s.g.t)).length} 家需整改`, cls: 'a' },
    { label: '管理集中度', value: (totalSpend ? ([...sups].sort((a, b) => b.spend - a.spend).slice(0, 2).reduce((s, x) => s + x.spend, 0) / totalSpend * 100).toFixed(0) : 0) + '%', sub: '前两大供应商采购额占比', cls: 'd' },
    { label: '高风险供应商', value: sups.filter((s) => s.risk >= 50).length + ' 家', sub: '供应风险分 ≥50', cls: 'p' },
  ]);

  // 雷达：前 3 名
  const colors = ['#0d9488', '#f59e0b', '#2563eb'];
  renderRadar(document.getElementById('sp-radar'), {
    size: 330,
    max: 100,
    axes: DIMS.map((d) => ({ name: d.n })),
    series: rank.slice(0, 3).map((s, i) => ({ name: s.name, color: colors[i], values: s.s })),
  });

  // 总分柱状
  if (C.bar) C.bar.destroy();
  const bars = rank.map((s, i) => ({ x: i, y: s.score }));
  C.bar = renderChart(document.getElementById('sp-bar'), {
    height: 250,
    series: [
      { name: '综合得分', type: 'bar', color: '#0d9488', data: bars, fillOpacity: 0.85, barWidth: 0.6 },
    ],
    hLines: [{ y: 85, color: '#16a34a', dash: '4 3', label: 'A 级线' }, { y: 75, color: '#f59e0b', dash: '4 3', label: 'B 级线' }, { y: 62, color: '#dc2626', dash: '4 3', label: 'C 级线' }],
    xCategories: rank.map((s) => s.name),
    xType: 'category',
    yMin: 0,
    yMax: 100,
    yLabel: '综合得分',
    legend: false,
    tipTitle: (p) => rank[Math.round(p.x)].name,
  });

  // Kraljic
  const maxSpend = Math.max(...sups.map((s) => s.spend)) * 1.15 || 1;
  const medSpend = [...sups.map((s) => s.spend)].sort((a, b) => a - b)[Math.floor(sups.length / 2)] || 1;
  if (C.kral) C.kral.destroy();
  C.kral = renderChart(document.getElementById('sp-kral'), {
    height: 250,
    series: [
      {
        name: '供应商', type: 'bubble', color: '#7c3aed', data: sups.map((s) => ({ x: s.risk, y: s.spend, r: 7 })), fillOpacity: 0.4,
      },
    ],
    vLines: [{ x: 50, color: '#94a3b8', dash: '4 3' }],
    hLines: [{ y: medSpend, color: '#94a3b8', dash: '4 3' }],
    annotations: [
      { type: 'text', x: 78, y: maxSpend * 0.92, text: '战略品：共建/长期协议', color: '#dc2626' },
      { type: 'text', x: 22, y: maxSpend * 0.92, text: '杠杆品：比价压价', color: '#2563eb' },
      { type: 'text', x: 78, y: maxSpend * 0.08, text: '瓶颈品：保供+找替代', color: '#f59e0b' },
      { type: 'text', x: 22, y: maxSpend * 0.08, text: '非关键品：简化采购', color: '#16a34a' },
    ],
    xMin: 0,
    xMax: 100,
    yMin: 0,
    xFmt: (t) => fmt(t, 0),
    yFmt: (t) => fmt(t, 0) + '万',
    xLabel: '供应风险 →',
    yLabel: '年采购额',
    legend: false,
  });
  // 给气泡加上名称标签
  const svg = document.querySelector('#sp-kral svg');
  if (svg) {
    const circles = svg.querySelectorAll('circle[fill="#7c3aed"]');
    circles.forEach((c, i) => {
      const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      t.setAttribute('x', c.getAttribute('cx'));
      t.setAttribute('y', Number(c.getAttribute('cy')) - 10);
      t.setAttribute('text-anchor', 'middle');
      t.setAttribute('font-size', '10');
      t.setAttribute('fill', '#475569');
      t.textContent = sups[i].name;
      svg.insertBefore(t, c.nextSibling);
    });
  }

  // 排名表
  const caps = rank.map((s) => (s.g.t === 'D' ? 0 : s.g.t === 'C' ? 0.1 : s.g.t === 'B' ? 0.4 : 0.6));
  const shares = allocate(rank, caps);
  const rows = [['供应商', '综合得分', '等级', '最强项', '最弱项', '年采购额', '建议份额', '份额对应金额']];
  rank.forEach((s, i) => {
    rows.push([
      s.name, s.score.toFixed(1), s.g.t, s.best, `${s.worst} (${s.s[s.worstI]})`,
      s.spend ? fmtInt(s.spend) + ' 万' : '—',
      (shares[i] * 100).toFixed(0) + '%',
      s.spend ? fmtInt(s.spend * shares[i]) + ' 万' : '—',
    ]);
  });
  document.getElementById('sp-table').innerHTML = `
    <table>
      <thead><tr>${rows[0].map((t, i) => `<th class="${i === 0 || i === 3 || i === 4 ? 'txt' : ''}">${t}</th>`).join('')}</tr></thead>
      <tbody>${rows.slice(1).map((r, i) => `
        <tr>
          <td class="txt">${r[0]}</td>
          <td><b>${r[1]}</b></td>
          <td><span class="badge ${rank[i].g.cl}">${r[2]}</span></td>
          <td class="txt">${r[3]}</td>
          <td class="txt">${r[4]}</td>
          <td>${r[5]}</td>
          <td><b>${r[6]}</b></td>
          <td>${r[7]}</td>
        </tr>`).join('')}</tbody>
    </table>`;

  // 结论
  const tips = [];
  tips.push(`在当前权重下（${wn.map((x, i) => `${DIMS[i].n} ${x.toFixed(0)}%`).slice(0, 3).join('、')}…），<b>${top.name}</b> 以 ${top.score.toFixed(1)} 分领先。权重一变排名就会变——这正是供应商评估的意义：先想清楚你这个品类<b>到底在买什么</b>，再决定权重。`);
  const low = rank.filter((s) => s.g.t === 'C' || s.g.t === 'D');
  if (low.length) {
    tips.push(`<b>${low.map((s) => s.name).join('、')}</b> 得分低于 75。${low.map((s) => `${s.name}的最弱项是${s.worst}（${s.s[s.worstI]} 分）`).join('；')}。对 C 级给改进期 + 减份额，对 D 级直接启动替代源开发。`);
  }
  const improve = [...rank].sort((a, b) => a.s[a.worstI] - b.s[b.worstI])[0];
  if (improve && improve.s[improve.worstI] < 75) {
    const gain = (10 * w[improve.worstI]) / wsum;
    tips.push(`性价比最高的一次改进：让 <b>${improve.name}</b> 的<b>${improve.worst}</b> 提升 10 分（${improve.s[improve.worstI]} → ${Math.min(100, improve.s[improve.worstI] + 10)}），在当前权重下可拉高其总分 <b>${gain.toFixed(1)} 分</b>。若要动 C 级供应商，这是最省力的一刀。`);
  }
  const strategic = sups.filter((s) => s.risk >= 50 && s.spend >= medSpend);
  const bottleneck = sups.filter((s) => s.risk >= 50 && s.spend < medSpend);
  if (strategic.length) tips.push(`按 Kraljic 定位，<b>${strategic.map((s) => s.name).join('、')}</b> 属于<b>战略品</b>（金额高 + 风险高）：不适合频繁比价，应签长期协议、共享需求预测、联合降本，必要时做双源但明确主供地位。`);
  if (bottleneck.length) tips.push(`<b>${bottleneck.map((s) => s.name).join('、')}</b> 属于<b>瓶颈品</b>（金额低但风险高）：金额小不代表可以忽视，一旦断供整线停摆。做法是提高安全库存、提前锁定产能、并主动开发替代料/替代源。`);
  const lever = sups.filter((s) => s.risk < 50 && s.spend >= medSpend);
  if (lever.length) tips.push(`<b>${lever.map((s) => s.name).join('、')}</b> 属于<b>杠杆品</b>（金额高、风险低）：这是降本的主战场，用集中量 + 招标竞价能拿到最直接的降价空间。`);
  const conc = sups.reduce((s, x) => s + x.spend, 0);
  const top1 = [...sups].sort((a, b) => b.spend - a.spend)[0];
  if (conc > 0 && top1.spend / conc > 0.5) tips.push(`⚠️ <b>${top1.name}</b> 一家占了 ${(top1.spend / conc * 100).toFixed(0)}% 的采购额，集中度过高。即使它现在表现好，也应准备第二供应商并保留 10-20% 的量做验证，否则议价权会逐年丧失。`);
  document.getElementById('sp-tips').innerHTML = tipList(tips);

  document.getElementById('sp-export').onclick = () => {
    const out = [['供应商', ...DIMS.map((d) => d.n), '综合得分', '等级', '年采购额(万)', '供应风险', '建议份额%']];
    rank.forEach((s, i) => {
      out.push([s.name, ...s.s, s.score.toFixed(1), s.g.t, s.spend || '', s.risk, (shares[i] * 100).toFixed(0)]);
    });
    downloadFile('供应商评估结果.csv', '\ufeff' + toCsv(out), 'text/csv;charset=utf-8');
  };
}

export default {
  title: '供应商评估',
  crumb: 'Supplier Scorecard',
  mount(el) {
    el.innerHTML = `
      <div class="card">
        <div class="card-h">
          <h3>评分权重 <span class="hint">先想清楚这个品类在买什么，再决定权重——权重决定排名</span></h3>
          <div class="btn-row">
            ${Object.entries(PRESETS).map(([k, p]) => `<button class="btn btn-sm" data-preset="${k}">${p.name}</button>`).join('')}
          </div>
        </div>
        <div id="sp-form" class="fields">
          ${DIMS.map((d, i) => `
            <div class="field">
              <label>${d.n} <span class="fq" title="${d.d}">?</span></label>
              <div class="range-row">
                <input type="range" name="w_${d.k}" min="0" max="10" step="1" value="${PRESETS.balance.w[i]}">
                <span class="wv rv">${PRESETS.balance.w[i]}</span>
              </div>
            </div>`).join('')}
        </div>
        <div class="mt8" style="font-size:12px;color:var(--muted)">归一化权重：<span id="sp-wsum"></span></div>
      </div>

      <div class="card">
        <div class="card-h">
          <h3>供应商数据 <span class="hint">名称,价格,质量,交付,响应,技术,财务,年采购额(万),供应风险分</span></h3>
          <button class="btn btn-sm" data-load="1">载入示例</button>
        </div>
        <textarea id="sp-data" rows="7">${SAMPLE}</textarea>
        <div class="mt8" style="font-size:12px;color:var(--muted)">各维度得分 0-100；供应风险分越高代表替代越难、断供影响越大（0=完全可替代，100=独家垄断）</div>
        <div id="sp-warn" class="mt8"></div>
      </div>

      <div id="sp-kpi"></div>

      <div class="grid g-2-1">
        <div style="min-width:0">
          <div class="card">
            <div class="card-h"><h3>综合排名与份额建议 <span class="hint">份额按得分平方分配，并受单源上限约束</span></h3></div>
            <div class="tw"><div id="sp-table"></div></div>
          </div>
          <div class="card">
            <div class="card-h"><h3>结论与行动建议</h3></div>
            <div id="sp-tips"></div>
          </div>
        </div>
        <div style="min-width:0;display:flex;flex-direction:column;gap:16px">
          <div class="card" style="margin:0">
            <div class="card-h"><h3>能力雷达 <span class="hint">前三名对比</span></h3></div>
            <div id="sp-radar" class="chart-box"></div>
          </div>
        </div>
      </div>

      <div class="grid g2">
        <div class="card"><div class="card-h"><h3>综合得分排序</h3></div><div id="sp-bar" class="chart-box"></div></div>
        <div class="card"><div class="card-h"><h3>Kraljic 组合定位 <span class="hint">采购金额 × 供应风险</span></h3></div><div id="sp-kral" class="chart-box"></div></div>
      </div>

      <div class="card">
        <div class="card-h"><h3></h3><button class="btn btn-sm" id="sp-export">↓ 导出 CSV</button></div>
        ${note('<b>怎么用这套打分卡：</b>① 六个维度的分数优先用客观数据换算（如交付分 = OTIF 达成率，质量分 = 来料合格率），避免拍脑袋；② 权重必须按品类定——买标准件就重价格，买关键件就重质量与交付；③ 份额不要只看得分，还要留 10-20% 给备选源保持竞争与韧性；④ Kraljic 象限决定的是<b>关系策略</b>而不是供应商好坏：杠杆品该压价，战略品该共建，瓶颈品该保供。')}
      </div>`;

    const form = document.getElementById('sp-form');
    const saved = store.get('sp', null);
    if (saved) {
      for (const d of DIMS) {
        if (saved['w_' + d.k] !== undefined) form.querySelector(`[name=w_${d.k}]`).value = saved['w_' + d.k];
      }
    }
    form.addEventListener('input', render);
    document.getElementById('sp-data').addEventListener('input', render);
    el.querySelector('[data-load]').addEventListener('click', () => {
      document.getElementById('sp-data').value = SAMPLE;
      render();
    });
    el.querySelectorAll('[data-preset]').forEach((b) => {
      b.addEventListener('click', () => {
        const p = PRESETS[b.dataset.preset];
        DIMS.forEach((d, i) => {
          form.querySelector(`[name=w_${d.k}]`).value = p.w[i];
        });
        render();
      });
    });
    render();
  },
};
