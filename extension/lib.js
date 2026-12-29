// 通用页面操作：等待、点击、填值、选下拉、翻页找行。与具体学校系统无关。
const sleep = ms => document.hidden
  ? new Promise(r => chrome.runtime.sendMessage({ type: 'sleep', ms }, () => { void chrome.runtime.lastError; r(); }))
  : new Promise(r => setTimeout(r, ms));
const visible = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
const txt = e => (e?.textContent || '').trim().replace(/\s+/g, ' ');
const all = (sel, root = document) => [...root.querySelectorAll(sel)].filter(visible);
let currentTaskId = '';

function setCurrentTaskId(taskId) {
  currentTaskId = taskId || '';
}

function log(message) {
  chrome.runtime.sendMessage({ type: 'progress', taskId: currentTaskId, message });
}

async function waitFor(check, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await sleep(150);
  }
  const hint = all('.el-message,.el-message-box').map(e => e.innerText.trim()).join('；');
  throw new Error('等待超时：' + label + (hint ? '（学校提示：' + hint + '）' : ''));
}

const waitLoading = () => waitFor(() => !all('.fq-loading,.el-loading-mask').length, '页面加载', 60000);

async function click(e) {
  if (!e) throw new Error('找不到要点击的控件');
  e.scrollIntoView({ block: 'center' });
  await sleep(100);
  e.click();
}

function dblclick(e) {
  e.scrollIntoView({ block: 'center' });
  e.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
}

function setValue(input, value) {
  let focused = false;
  let blurred = false;
  const onFocus = () => { focused = true; };
  const onBlur = () => { blurred = true; };
  input.addEventListener('focus', onFocus, { once: true });
  input.addEventListener('blur', onBlur, { once: true });
  input.focus();
  if (!focused) {
    input.dispatchEvent(new FocusEvent('focus', { bubbles: false }));
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  }
  const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, String(value));
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  for (const type of ['keydown', 'keyup']) {
    input.dispatchEvent(new KeyboardEvent(type, { key: 'Tab', code: 'Tab', keyCode: 9, which: 9, bubbles: true }));
  }
  input.blur();
  if (!blurred) {
    input.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  }
  input.removeEventListener('focus', onFocus);
  input.removeEventListener('blur', onBlur);
}

const dialog = title => all('.el-dialog').find(e => e.getAttribute('aria-label') === title || txt(e.querySelector('.el-dialog__title')) === title);
const button = (root, name) => all('button', root).filter(b => !b.disabled && txt(b) === name).pop();
const byText = (text, root = document) => all('*', root).filter(e => txt(e).includes(text) && ![...e.children].some(c => txt(c).includes(text))).pop();

async function pickOption(trigger, expected, { first = false, loose = false } = {}) {
  await click(trigger);
  const items = () => all('.el-select-dropdown li.el-select-dropdown__item:not(.is-disabled),.fq-select-option-group li')
    .filter(li => expected == null || (loose ? txt(li).includes(expected) : txt(li) === expected));
  await waitFor(() => items().length, '下拉选项：' + (expected ?? ''), 5000);
  const list = items();
  if (!first && !loose && list.length !== 1) throw new Error('下拉选项不唯一：' + expected);
  await click(list[0]);
  await waitFor(() => !all('.el-select-dropdown').length, '下拉关闭', 5000);
}

async function findRow(scope, match, label, { wait = waitLoading } = {}) {
  const rows = () => all('.el-table__body-wrapper tbody tr', scope);
  const cells = tr => [...tr.querySelectorAll('td')].map(txt);
  const pager = () => scope.querySelector('.el-pagination');
  const settle = async before => {
    await sleep(300);
    await wait();
    const end = Date.now() + 5000;
    while (before && JSON.stringify(rows().map(cells)) === before && Date.now() < end) await sleep(150);
  };
  const first = pager()?.querySelector('.el-pager li.number');
  if (first && !first.classList.contains('active')) {
    first.click();
    await settle();
  }
  for (let i = 0; i < 100; i++) {
    const hits = rows().filter(tr => match(cells(tr)));
    if (hits.length > 1) throw new Error(label + '存在多条结果，请补充条件');
    if (hits.length) return hits[0];
    const next = pager()?.querySelector('.btn-next:not([disabled])');
    if (!next) return null;
    const before = JSON.stringify(rows().map(cells));
    next.click();
    await settle(before);
  }
  return null;
}

async function editable(host) {
  const find = () => all('input,textarea', host).find(i => !i.disabled && !i.readOnly);
  if (find()) return find();
  await click(host.querySelector('.dis_input_div') || host);
  return waitFor(find, '输入框进入编辑状态', 5000);
}

async function fillEmpty(box, value) {
  if (value == null || String(value).trim() === '' || !box || box.disabled || box.readOnly || box.value.trim()) return;
  setValue(box, value);
  await sleep(150);
}

async function fillEmptyCell(cell, value) {
  if (value == null || String(value).trim() === '' || !cell) return;
  let box = all('input:not([readonly]):not([disabled]),textarea', cell)[0];
  if (!box) {
    const display = all('.dis_input_div', cell)[0];
    if (!display || txt(display) || display.getAttribute('title') || display.classList.contains('fq-input-disabled')) return;
    await click(display);
    box = await waitFor(() => all('input,textarea', cell)[0], '单元格进入编辑', 5000);
  }
  await fillEmpty(box, value);
}

async function chooseRadio(root, label, { loose = false } = {}) {
  const options = all('.fq-radio-option,.el-radio', root).filter(e => loose ? txt(e).includes(label) : txt(e) === label);
  if (!options.length) throw new Error('找不到选项：' + label);
  if (!options[0].querySelector('input')?.checked) await click(options[0]);
}

async function setChecked(label, on) {
  const box = all('label.el-checkbox,.el-checkbox', document).find(e => txt(e).includes(label));
  if (!box) throw new Error('找不到复选框：' + label);
  if (!!box.querySelector('input').checked !== on) await click(box);
}

const columnMap = root => {
  const map = {};
  [...root.querySelectorAll('th')].forEach((th, i) => {
    const name = th.textContent.replace(/\s+/g, '');
    if (name && !(name in map)) map[name] = i;
  });
  return map;
};

const rowsOf = table => [...table.querySelectorAll(':scope > .el-table__body-wrapper tbody tr')];

function cellAt(table, index, col) {
  const td = rowsOf(table)[index]?.children[col];
  if (td && !td.classList.contains('is-hidden')) return td;
  for (const sel of [':scope > .el-table__fixed .el-table__fixed-body-wrapper tbody tr', ':scope > .el-table__fixed-right .el-table__fixed-body-wrapper tbody tr']) {
    const fixed = table.querySelectorAll(sel)[index]?.children[col];
    if (fixed && !fixed.classList.contains('is-hidden')) return fixed;
  }
  return td;
}

function fixedCell(table, index, header) {
  const fixed = table.querySelector(':scope > .el-table__fixed-right');
  const col = fixed && columnMap(fixed)[header];
  const td = col != null && fixed.querySelectorAll('.el-table__fixed-body-wrapper tbody tr')[index]?.children[col];
  if (!td) throw new Error('找不到右侧固定列：' + header);
  return td;
}

function tableWith(headers, root) {
  const found = all('.el-table', root).find(t => headers.every(h => txt(t.querySelector('.el-table__header-wrapper')).includes(h)));
  if (!found) throw new Error('找不到表格：' + headers.join('/'));
  return found;
}

const waitTable = (headers, root) => waitFor(() => { try { return tableWith(headers, root); } catch { return null; } }, '表格：' + headers.join('/'), 45000);

const section = (root, title) => all('.fq-collapse', root).find(c => txt(c.querySelector(':scope > .fq-cols-header')).includes(title));

function fieldName(e) {
  return e.getAttribute('placeholder')?.trim()
    || txt(e.closest('.el-form-item')?.querySelector('.el-form-item__label'))
    || txt(e.closest('.fq-input,.fq-select')?.querySelector(':scope > .label'));
}
