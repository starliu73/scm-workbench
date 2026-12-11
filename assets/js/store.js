/* 本地存储：把各模块的参数保留在浏览器里 */

const KEY = 'sco:v1';

function readAll() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch (e) {
    return {};
  }
}

export const store = {
  get(key, fallback) {
    const v = readAll()[key];
    return v === undefined || v === null ? fallback : v;
  },
  set(key, val) {
    const all = readAll();
    all[key] = val;
    try {
      localStorage.setItem(KEY, JSON.stringify(all));
    } catch (e) { /* 忽略配额错误 */ }
  },
  clear() {
    localStorage.removeItem(KEY);
  },
};

/** 把一组表单控件的值按 name 收集为对象 */
export function readForm(root) {
  const out = {};
  root.querySelectorAll('[name]').forEach((el) => {
    if (el.type === 'radio' && !el.checked) return;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'range' || el.type === 'number') out[el.name] = Number(el.value);
    else out[el.name] = el.value;
  });
  return out;
}

/** 把对象写回一组表单控件 */
export function writeForm(root, obj) {
  root.querySelectorAll('[name]').forEach((el) => {
    const v = obj[el.name];
    if (v === undefined) return;
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = String(v);
  });
}
