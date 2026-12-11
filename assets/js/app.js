/* 路由与页面调度 */

import overview from './modules/overview.js';
import forecast from './modules/forecast.js';
import inventory from './modules/inventory.js';
import abcxyz from './modules/abcxyz.js';
import supplier from './modules/supplier.js';
import bullwhip from './modules/bullwhip.js';
import network from './modules/network.js';

const PAGES = { overview, forecast, inventory, abc: abcxyz, supplier, bullwhip, network };
const ORDER = ['overview', 'forecast', 'inventory', 'abc', 'supplier', 'bullwhip', 'network'];

const ICONS = {
  overview: '◈', forecast: '◢', inventory: '▣', abc: '⊞',
  supplier: '⬡', bullwhip: '∿', network: '◎',
};

let current = null;
const mounted = new Set();

function go(key) {
  if (!PAGES[key]) key = 'overview';
  if (current === key) return;
  const mod = PAGES[key];
  const el = document.getElementById('page-' + key);
  document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
  el.classList.remove('hidden');
  document.getElementById('pageTitle').textContent = mod.title;
  document.getElementById('pageCrumb').textContent = mod.crumb || '';
  document.querySelectorAll('#sideNav .nav-item').forEach((b) => b.classList.toggle('on', b.dataset.go === key));
  document.querySelectorAll('#mobileNav button').forEach((b) => b.classList.toggle('on', b.dataset.go === key));
  if (!mounted.has(key)) {
    try {
      mod.mount(el);
      mounted.add(key);
    } catch (e) {
      el.innerHTML = `<div class="card"><div class="empty">模块加载失败：${e.message}</div></div>`;
      console.error(e);
    }
  }
  if (typeof mod.onShow === 'function') mod.onShow(el);
  current = key;
  location.hash = key === 'overview' ? '' : key;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function initNav() {
  const mn = document.getElementById('mobileNav');
  mn.innerHTML = ORDER.map((k) => `<button data-go="${k}">${ICONS[k]} ${PAGES[k].title}</button>`).join('');
  document.getElementById('sideNav').addEventListener('click', (e) => {
    const b = e.target.closest('.nav-item');
    if (b) go(b.dataset.go);
  });
  mn.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) go(b.dataset.go);
  });
  document.getElementById('btnTopReset').addEventListener('click', () => {
    if (!confirm('确定要清空全部本地数据并恢复默认设置吗？')) return;
    localStorage.removeItem('sco:v1');
    location.hash = '';
    location.reload();
  });
}

function fromHash() {
  const h = (location.hash || '').replace('#', '');
  return PAGES[h] ? h : 'overview';
}

initNav();
window.addEventListener('hashchange', () => go(fromHash()));
go(fromHash());

