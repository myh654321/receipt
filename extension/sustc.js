// 学校报销系统的业务流程。依赖 lib.js。
const BUSINESSES = {
  daily: { label: '日常费用报销', group: '10000', entry: '100001', detail: '77000' },
  contract: { label: '合同支付', group: '10000', entry: '100016', detail: '0509' },
  domestic: { label: '国内差旅', group: '11000', entry: '110014', detail: 'travelDomesticCmb' },
  asset: { label: '资产报销', group: '25000', entry: '250002', detail: 'zcbxSustc' },
};
const KEYS = Object.fromEntries(Object.entries(BUSINESSES).map(([k, v]) => [v.label, k]));
const KNOWN_NUMBERS = {};

const main = () => document.querySelector('#finalMain');
const businessId = () => main()?.innerText.match(/业务编号[：:]?\s*([A-Z]{1,4}\d{10,})/)?.[1] || null;
const personNumber = (name, given) => given || KNOWN_NUMBERS[name.trim()] || '';

const waitFundTable = scope => waitFor(() => {
  const table = scope?.querySelector('.el-table');
  const mask = table?.querySelector(':scope > .el-loading-mask');
  if (!table || (mask && visible(mask))) return false;
  return all('.el-table__body-wrapper tbody tr', table).length > 0 || visible(table.querySelector('.el-table__empty-block'));
}, '经费列表', 60000);

// 菜单导航与经费选择
async function queryFunds() {
  if (!dialog('检索项目信息')) {
    const fund = await waitFor(() => dialog('经费选择'), '经费选择窗口');
    const end = Date.now() + 60000;
    while (!dialog('检索项目信息') && Date.now() < end) {
      const query = button(fund, '查询');
      if (query) await click(query);
      await sleep(2000);
    }
    if (!dialog('检索项目信息')) throw new Error('未打开检索项目信息窗口');
  }
  await waitFundTable(dialog('检索项目信息'));
}

async function chooseFund(code, trigger) {
  if (trigger) {
    await click(trigger);
    await waitLoading();
  }
  await queryFunds();
  const scope = dialog('检索项目信息');
  const row = await findRow(scope, cells => cells.includes(code), '经费编号', { wait: () => waitFundTable(scope) });
  if (!row) throw new Error('未找到经费编号 ' + code);
  dblclick([...row.querySelectorAll('td')].find(td => txt(td) === code));
  await waitFor(() => !dialog('检索项目信息'), '检索项目信息关闭', 15000);
}

async function openBusiness(key, fundCode) {
  const b = BUSINESSES[key];
  const group = await waitFor(() => document.querySelector(`#my-el-menu2 li.el-submenu[name="${b.group}"]`), '左侧业务菜单', 120000);
  if (group.getAttribute('aria-expanded') !== 'true') await click(group.querySelector(':scope > .el-submenu__title'));
  await click(await waitFor(() => all(`#my-el-menu2 li[role="menuitem"][name="${b.entry}"]`)[0], '业务入口'));
  await waitFor(() => location.pathname === '/wsyy/' + b.entry, '进入业务列表');
  await click(await waitFor(() => button(main(), '新业务填报'), '“新业务填报”按钮'));
  if (key !== 'asset') {
    log('正在选择经费 ' + fundCode);
    await chooseFund(fundCode);
    await waitFor(() => !dialog('检索项目信息') && button(dialog('经费选择'), '下一步'), '经费选择生效');
    await click(button(dialog('经费选择'), '下一步'));
  }
  await waitFor(() => location.pathname === '/wsyy/' + b.detail && businessId(), '进入明细页', 60000);
}

// 日常与合同明细
async function fillFields(fields) {
  for (const [name, value] of Object.entries(fields || {})) {
    if (value === '' || value == null) continue;
    const hosts = all('input,textarea,.dis_input_div', main())
      .filter(e => !e.closest('.el-dialog,.el-table') && !(e.classList.contains('dis_input_div') && e.querySelector('input,textarea')))
      .filter(e => fieldName(e) === name);
    if (!hosts.length) throw new Error('找不到字段：' + name);
    setValue(hosts[0].matches('input,textarea') ? hosts[0] : await editable(hosts[0]), value);
    await sleep(150);
  }
}

function costRows() {
  const table = tableWith(['项目', '子项目', '关键字摘要', '附件张数', '金额']);
  const names = {};
  for (const th of table.querySelectorAll('.el-table__header-wrapper th')) {
    const id = [...th.classList].find(c => /^el-table_\d+_column_\d+$/.test(c));
    if (id) names[id] = txt(th);
  }
  let project = '';
  const rows = [];
  for (const tr of rowsOf(table)) {
    const cell = {};
    for (const td of tr.children) {
      const id = [...td.classList].find(c => names[c]);
      if (id) cell[names[id]] = td;
    }
    if (txt(cell['项目'])) project = txt(cell['项目']);
    if (cell['子项目'] && txt(cell['子项目'])) rows.push({ project, sub: txt(cell['子项目']), 摘要: cell['关键字摘要'], 附件张数: cell['附件张数'], 金额: cell['金额'] });
  }
  return rows;
}

async function fillCosts(items) {
  await waitTable(['项目', '子项目', '关键字摘要', '附件张数', '金额'], main());
  await waitFor(() => costRows().length, '费用明细行', 45000);
  for (const item of items || []) {
    for (const column of ['摘要', '附件张数', '金额']) {
      const rows = costRows().filter(r => r.project === item.项目 && r.sub === item.子项目);
      if (rows.length !== 1) throw new Error('费用行不唯一或不存在：' + item.项目 + ' / ' + item.子项目);
      setValue(await editable(rows[0][column]), item[column]);
      await sleep(150);
    }
  }
}

// 资产报销
async function boxByName(scope, name) {
  let box = all('input,textarea', scope).find(i => i.getAttribute('placeholder')?.includes(name));
  if (box) return box;
  const component = all('.fq-input', scope).find(c => c.querySelector(`[title*="${name}"]`));
  if (!component) return null;
  box = all('input,textarea', component)[0];
  if (box) return box;
  const display = component.querySelector('.dis_input_div');
  if (!display || txt(display)) return null;
  await click(display);
  return waitFor(() => all('input,textarea', component)[0], name + '输入框', 5000);
}

async function fillByName(scope, name, value) {
  await fillEmpty(await boxByName(scope, name), value);
}

async function fillAsset(info) {
  const data = info.业务信息.asset;
  const fund = info.通用信息.经费编号;
  await waitLoading();
  const zcbx = await waitFor(() => document.querySelector('.zcbx'), '资产报销页面');
  await fillByName(zcbx, '资产入库单', data.字段?.['请输入资产入库单']);
  const search = all('.fq-input', zcbx).find(c => c.querySelector('[title*="资产入库单"]'))?.querySelector('.search');
  await click(search);
  await waitLoading();
  await setChecked('合同支付', data.合同支付 === true);
  await waitLoading();
  const assets = await waitFor(() => section(zcbx, '资产明细'), '资产明细区域');
  const table = assets.querySelector('.el-table');
  const rows = rowsOf(table);
  const columns = columnMap(table.querySelector('.el-table__header-wrapper'));
  if (rows.length && '支付经费信息' in columns) {
    const missing = rows.map((r, i) => i).filter(i => !txt(rows[i].children[columns['支付经费信息']]));
    if (missing.length === rows.length) {
      const trigger = all('.fq-input', assets).find(c => c.querySelector('[title*="批量选择经费"]'))?.querySelector('.search');
      await chooseFund(fund, trigger);
    } else {
      for (const i of missing) await chooseFund(fund, byText('选择经费', fixedCell(table, i, '操作')));
    }
  }
  for (const [index, entry] of (data.资产明细 || []).entries()) {
    if (!entry.支出内容) continue;
    const select = rowsOf(table)[index].querySelector('input[placeholder*="请选择"]');
    if (!select.value.trim()) await pickOption(select, entry.支出内容, { loose: true });
  }
  await fillByName(assets, '请输入附件张数', data.字段?.['请输入附件张数']);
  if (data.合同支付) {
    const contract = await waitFor(() => section(zcbx, '合同支付信息'), '合同支付信息区域');
    const values = data.合同支付信息 || {};
    for (const [name, value] of Object.entries(values.字段 || {})) await fillByName(contract, name, value);
    const group = all('.fq-radio', contract).find(g => g.querySelector('[title*="合同类型"]'));
    if (values.合同类型 && group && !group.querySelector('input:checked')) await chooseRadio(group, values.合同类型, { loose: true });
  }
  const parts = [['预付款信息', '有预付款', '预付金额', '请输入预付金额'], ['质保金信息', '有质保金', '质保金金额', '请输入质保金金额'], ['其他费用', '有其他费用', '支出金额', '请输入报销金额']];
  for (const [name, flag, money, placeholder] of parts) {
    if (data[flag] === false) continue;
    const entries = (data[name] || []).filter(r => r.支出内容 || !['', '0', '0.00', 'None'].includes(String(r[money] ?? '').trim()));
    if (!entries.length) continue;
    const area = await waitFor(() => section(zcbx, name), name + '区域');
    const t = area.querySelector('.el-table');
    const cols = columnMap(t.querySelector('.el-table__header-wrapper'));
    for (const [index, entry] of entries.entries()) {
      const code = entry.经费编号 || fund;
      if (index >= rowsOf(t).length) {
        const n = rowsOf(t).length;
        await click(n ? byText('添加', fixedCell(t, n - 1, '操作')) : byText('选择经费', area));
        await waitLoading();
        if (dialog('经费选择') || dialog('检索项目信息')) await chooseFund(code);
        await waitFor(() => rowsOf(t).length > index, '新增行');
      }
      let row = rowsOf(t)[index];
      if (!txt(row.children[cols['支付经费信息']])) {
        await chooseFund(code, byText('选择经费', fixedCell(t, index, '操作')));
        row = rowsOf(t)[index];
      }
      const select = row.querySelector('input[placeholder*="请选择"]');
      if (entry.支出内容 && !select.value.trim()) await pickOption(select, entry.支出内容, { loose: true });
      await fillByName(row, placeholder, entry[money]);
      if (name === '其他费用') {
        const keyword = entry['请输入关键字'] || entry.支出内容关键字;
        if (keyword) await fillByName(row, '请输入关键字', keyword);
        await fillByName(row, '请输入附件张数', entry.附件数量);
      }
    }
  }
}

// 国内差旅基本信息、人员与补助
async function setByPlaceholder(name, value) {
  if (value == null || value === '') return;
  const box = await waitFor(() => all('input,textarea', main()).find(i => i.getAttribute('placeholder')?.includes(name)), '输入框：' + name);
  setValue(box, value);
  await sleep(150);
}

async function domesticBasic(d) {
  await setByPlaceholder('请填写出差地点', d.出差地点);
  await setByPlaceholder('所有附件张数', d.附件张数);
  const picker = await waitFor(() => all('.fq-date-picker', main()).find(p => p.querySelector('[title*="出差时间"]')), '出差时间');
  const dates = all('input', picker);
  for (const [i, key] of ['出差开始日期', '出差结束日期'].entries()) {
    if (d[key]) { setValue(dates[i], d[key]); await sleep(200); }
  }
  if (d.出差类型) {
    const kind = await waitFor(() => all('.fq-select', main()).find(s => s.querySelector('[title*="出差类型"]')), '出差类型');
    await click(kind.querySelector('.frame'));
    const option = await waitFor(() => all('[title]', kind).find(e => e.getAttribute('title') === d.出差类型), '出差类型选项', 5000);
    await click(option);
  }
  const content = await waitFor(() => all('.fq-input', main()).find(c => c.querySelector('[title*="出差内容"]')), '出差内容');
  if (content && d.出差内容) setValue(await editable(content), d.出差内容);
  for (const [title, key] of [['伙食补助费', '伙食补助'], ['交通补助费', '市内交通补助']]) {
    if (d[key]) await chooseRadio(await waitFor(() => section(main(), title), title), d[key]);
  }
}

async function domesticPeople(d) {
  const people = d.差旅人员 || [];
  const table = await waitTable(['人员类别'], main());
  while (rowsOf(table).length < people.length) {
    const n = rowsOf(table).length;
    await click(byText('添加人员', main()));
    await waitFor(() => rowsOf(table).length === n + 1, '新增出差人员行');
  }
  for (const [i, person] of people.entries()) {
    const nameCell = cellAt(table, i, 2);
    const nameBox = nameCell.querySelector('input');
    const current = nameBox ? nameBox.value.trim() : txt(nameCell);
    if (!current) {
      const kind = cellAt(table, i, 0).querySelector('input[placeholder*="请选择"]');
      if (person.人员类别 && kind && !kind.disabled) await pickOption(kind, person.人员类别, { loose: true });
      if (['校内教职工', '校内学生'].includes(person.人员类别)) {
        const number = personNumber(person.姓名, person['人事编号/学号']);
        await click(cellAt(table, i, 1).querySelector('.search'));
        const box = await waitFor(() => dialog('出差人员'), '出差人员窗口');
        setValue(box.querySelector('input[placeholder*="请输入关键字"]'), number || person.姓名);
        await click(box.querySelector('.el-input-group__append button'));
        await waitLoading();
        const row = await findRow(box, cells => cells.includes(person.姓名.trim()) && (!number || cells.includes(number)), '出差人员');
        if (!row) throw new Error('未找到出差人员：' + person.姓名);
        dblclick(row);
        await waitFor(() => !dialog('出差人员'), '出差人员窗口关闭');
        await waitLoading();
      } else {
        await fillEmptyCell(nameCell, person.姓名);
      }
    }
    await fillEmptyCell(cellAt(table, i, 3), person.所在单位);
    const title = cellAt(table, i, 4).querySelector('input[placeholder*="请选择"]');
    if (person.职称职务 && title && !title.disabled && !title.value.trim()) await pickOption(title, person.职称职务, { loose: true });
  }
}

async function allowances(d) {
  for (const [mode, key, title] of [['伙食补助', '伙食补助明细', '伙食补助费'], ['市内交通补助', '市内交通补助明细', '交通补助费']]) {
    if (d[mode] !== '包干发放') continue;
    const area = await waitFor(() => section(main(), title), title);
    const table = area.querySelector('.el-table');
    const items = d[key]?.length ? d[key] : (d.差旅人员 || []).map(() => ({}));
    while (rowsOf(table).length < items.length) {
      const n = rowsOf(table).length;
      await click(all('button', area).find(b => txt(b).includes('添加出差人')));
      await waitFor(() => rowsOf(table).length !== n, '新增补助行');
    }
    for (const [i, item] of items.entries()) {
      const dates = all('input[placeholder*="选择日期"]', cellAt(table, i, 1));
      await fillEmpty(dates[0], item.开始日期 || d.出差开始日期);
      await fillEmpty(dates[1], item.结束日期 || d.出差结束日期);
      for (const [col, field] of [[3, '实际申报补贴天数'], [5, '扣减数量'], [7, '报销补助金额']]) await fillEmptyCell(cellAt(table, i, col), item[field]);
    }
  }
}

// 差旅发票扫码与手动补填
function scanFields(root) {
  const result = {};
  for (const field of all('.fq-input,.fq-date-picker,.el-form-item', root)) {
    const label = txt(field.querySelector('.label,.el-form-item__label')).replace(/[\s：:*＊]/g, '');
    const value = all('input', field).map(i => i.value.trim()).find(Boolean)
      || (field.querySelector('.value .dis_input_div')?.getAttribute('title') || txt(field.querySelector('.value .dis_input_div span.ellipsis'))).trim();
    if (label && (value || !result[label])) result[label] = value;
  }
  return result;
}

async function linkInvoice(sectionTitle, expected, label, seen, table) {
  const beforeCount = table ? rowsOf(table).length : 0;
  const area = await waitFor(() => section(main(), sectionTitle), sectionTitle);
  const choose = [...area.querySelectorAll('button')].find(b => txt(b).includes('选择发票'));
  await click(choose);
  const outer = await waitFor(() => dialog('选择票据及事项'), '选择票据及事项窗口', 10000);
  await click(all('button', outer).find(b => txt(b).includes('新增票据')));
  const inner = await waitFor(() => dialog('票据识别'), '票据识别窗口', 10000);
  await waitFor(() => inner.querySelector('[title*="微信扫一扫"]')?.src && inner.querySelector('img[alt="Scan me!"]')?.src, '二维码', 15000);
  log('请扫码：' + label + (expected ? '（发票号码 ' + expected + '）' : '') + '；若不扫码，直接关闭弹窗将自动转为手动填写。');
  const scanned = await waitFor(() => {
    if (!visible(inner)) return '__closed__';
    const fields = scanFields(inner);
    const number = Object.entries(fields).find(([k, v]) => k.includes('发票号码') && v)?.[1];
    const date = Object.entries(fields).find(([k, v]) => k.includes('开票日期') && v)?.[1];
    return number && date && number;
  }, '小程序回传发票信息', 900000);
  if (scanned === '__closed__') {
    await waitFor(() => !dialog('票据识别') && !dialog('选择票据及事项'), '弹窗全部关闭', 300000);
    await sleep(300);
    const afterCount = table ? rowsOf(table).length : 0;
    if (afterCount > beforeCount) return 'linked';
    log(sectionTitle + '未扫码，已转为手动填写。');
    return 'manual';
  }
  if (expected && scanned !== expected) throw new Error('扫码发票与预计票据不一致：预计 ' + expected + '，实际 ' + scanned);
  if (seen.has(scanned)) throw new Error('本次已扫描此发票，请勿重复扫码：' + scanned);
  const success = () => all('.el-message .el-message__content').some(e => new RegExp('发票号码[：:]\\s*' + scanned + '\\s*验真成功').test(txt(e)));
  if (!success()) {
    await click(all('button', inner).find(b => txt(b).includes('发票查验')));
    await waitFor(success, '发票验真成功', 120000);
  }
  await click(button(inner, '关闭'));
  await waitFor(() => !dialog('票据识别'), '识别窗口关闭', 10000);
  await waitFor(() => txt(outer).includes(scanned), '发票进入已选列表', 10000);
  const row = all('.el-table__body-wrapper tbody tr', outer).find(tr => txt(tr).includes(scanned));
  const box = row.querySelector('input[type="checkbox"]');
  if (!box.checked) await click(box.closest('label') || box);
  await click(button(outer, '确定'));
  await waitFor(() => !dialog('选择票据及事项'), '票据窗口关闭', 10000);
  seen.add(scanned);
  return 'linked';
}

async function linkTravel(d) {
  const seen = new Set();
  for (const [flag, key, title, headers] of [
    ['添加行程', '行程', '城市间交通费', ['出发地', '到达地', '交通工具']],
    ['添加住宿', '住宿', '住宿费', ['入住及离开时间', '住宿地点']],
  ]) {
    if (!d[flag]) continue;
    const table = await waitTable(headers, main());
    const planned = new Set();
    let n = 0;
    for (const item of d[key] || []) {
      const expected = String(item.发票号码 || '').trim();
      if (expected && planned.has(expected)) continue;
      if (expected) planned.add(expected);
      n++;
      const status = await linkInvoice(title, expected, key + '第' + n + '张票据', seen, table);
      if (status === 'manual') break;
    }
  }
}

async function linkOther(d) {
  const seen = new Set();
  const table = document.querySelector('#finalMain .exp-other > .el-table');
  for (let i = 0; i < d.其他费用个数; i++) {
    const status = await linkInvoice('其他费用', '', '其他费用第' + (i + 1) + '张票据', seen, table);
    if (status === 'manual') break;
  }
}

async function fillTransport(cell, value, choices) {
  if (!value) return;
  const box = cell.querySelector('input[placeholder*="请选择"]');
  if (!box || box.disabled || box.value.trim()) return;
  const path = typeof value === 'string' ? choices.find(p => p[p.length - 1] === value) : value;
  if (!path) throw new Error('交通工具不在可选目录中：' + value);
  await click(box);
  for (let level = 0; level < path.length; level++) {
    const menuNode = () => [...(all('.el-cascader-menu')[level]?.querySelectorAll('.el-cascader-node:not(.is-disabled)') || [])].find(n => txt(n) === path[level]);
    const node = await waitFor(menuNode, '交通工具：' + path[level], 5000);
    if (level === path.length - 1) { await click(node); break; }
    node.dispatchEvent(new MouseEvent('mouseenter'));
    const end = Date.now() + 800;
    while (all('.el-cascader-menu').length <= level + 1 && Date.now() < end) await sleep(100);
    if (all('.el-cascader-menu').length <= level + 1) await click(node);
  }
}

async function selectHotelCity(cell, city) {
  dblclick(cell.querySelector('.operate'));
  const box = await waitFor(() => dialog('地区选择'), '地区选择窗口', 5000);
  const fixed = ['北京', '上海', '广州', '深圳', '三亚'];
  const name = String(city).replace(/市$/, '');
  const query = fixed.includes(name) ? String(city) : '其他';
  setValue(box.querySelector('input[placeholder*="请输入省份"]'), query);
  await click(box.querySelector('.el-input-group__append button'));
  await sleep(300);
  await waitLoading();
  const row = await findRow(box, cells => cells.slice(1, 3).some(v => v.replace(/市$/, '') === query.replace(/市$/, '')), '住宿地区');
  if (!row) throw new Error('未找到住宿地区：' + query);
  const target = [...row.querySelectorAll('td')].find(td => txt(td).replace(/市$/, '') === query.replace(/市$/, '')) || row;
  await click(target);
  dblclick(target);
  await sleep(300);
  if (dialog('地区选择')) {
    const ok = button(box, '确定');
    if (ok) await click(ok);
  }
  await waitFor(() => !dialog('地区选择'), '地区选择关闭', 5000);
}

async function selectTravelPerson(table, index, name, people) {
  const targetName = (name || (people?.length === 1 ? people[0].姓名 : '') || '').trim();
  if (!targetName) return;
  const cols = columnMap(table.querySelector('.el-table__header-wrapper'));
  const col = Object.entries(cols).find(([k]) => /出差人员|出差人|住宿人员|住宿人|入住人|人员|姓名/.test(k))?.[1];
  let cell = col != null ? cellAt(table, index, col) : null;
  if (!cell) {
    const row = rowsOf(table)[index];
    for (let c = 0; c < (row?.children.length || 0); c++) {
      const candidate = cellAt(table, index, c);
      if (candidate?.querySelector('.operate .el-icon-search')) { cell = candidate; break; }
    }
  }
  if (!cell) throw new Error('未找到人员选择单元格');
  const selectedText = () => [...cell.querySelectorAll('.operate span')].filter(visible).map(txt).join(' ');
  if (selectedText().includes(targetName)) return;
  const expected = personNumber(targetName, (people || []).find(p => p.姓名 === targetName)?.['人事编号/学号'] || '');
  await click(cell.querySelector('.operate') || cell);
  const tag = await waitFor(() => {
    const tags = all('.el-popover .el-tag');
    const hits = tags.filter(t => {
      const label = txt(t), num = (t.getAttribute('title') || '').trim();
      const matchName = label === targetName || (num && label === targetName + num) || label.startsWith(targetName);
      return matchName && (!expected || num === expected || label.includes(expected));
    });
    return hits.length === 1 ? { target: hits[0], all: tags } : null;
  }, '出差人员标签：' + targetName, 8000);
  for (const t of tag.all) {
    if (t !== tag.target && (t.classList.contains('selected') || t.querySelector('.selected'))) await click(t);
  }
  if (!tag.target.classList.contains('selected') && !tag.target.querySelector('.selected')) await click(tag.target);
  await waitFor(() => selectedText().includes(targetName) || tag.target.classList.contains('selected') || tag.target.querySelector('.selected'), '出差人员选中生效', 5000);
  const header = table.querySelector(':scope > .el-table__header-wrapper th:not(.is-hidden) .cell');
  if (header) await click(header);
  await sleep(150);
}

async function ensureTravelRows(sectionTitle, table, count) {
  const area = await waitFor(() => section(main(), sectionTitle), sectionTitle);
  while (rowsOf(table).length < count) {
    const before = rowsOf(table).length;
    const addBtn = [...area.querySelectorAll('button')].find(b => !b.disabled && /添加|新增/.test(txt(b)) && !txt(b).includes('发票'))
      || byText('添加', area);
    await click(addBtn);
    await waitFor(() => rowsOf(table).length > before, sectionTitle + '新增行', 8000);
    await sleep(200);
  }
}

async function completeTravel(d, choices) {
  for (const [key, title, headers, dateCol, amountCol] of [
    ['行程', '城市间交通费', ['出发地', '到达地', '交通工具'], 2, 8],
    ['住宿', '住宿费', ['入住及离开时间', '住宿地点'], 1, 7],
  ]) {
    if (!d['添加' + key]) continue;
    const items = d[key] || [];
    const table = await waitTable(headers, main());
    await ensureTravelRows(title, table, items.length);
    const cols = columnMap(table.querySelector('.el-table__header-wrapper'));
    for (const [i, item] of items.entries()) {
      await selectTravelPerson(table, i, item.出差人员, d.差旅人员);
      const dates = all('input[placeholder*="选择日期"]', cellAt(table, i, dateCol));
      await fillEmpty(dates[0], item.开始日期);
      await fillEmpty(dates[1], item.结束日期);
      if (key === '行程') {
        for (const [col, field] of [[3, '出发地'], [4, '到达地'], [6, '票价(元)']]) await fillEmptyCell(cellAt(table, i, col), item[field]);
        await fillTransport(cellAt(table, i, 5), item.交通工具类型及等级, choices);
      } else {
        const cell = cellAt(table, i, 2);
        if (item.住宿地点 && !txt(cell)) await selectHotelCity(cell, item.住宿地点);
        const stayCol = Object.entries(cols).find(([k]) => k.includes('住宿金额'))?.[1];
        if (stayCol != null) await fillEmptyCell(cellAt(table, i, stayCol), item.住宿金额 || item.实报金额);
      }
      const invCol = Object.entries(cols).find(([k]) => k.includes('发票号码'))?.[1];
      if (invCol != null) await fillEmptyCell(cellAt(table, i, invCol), item.发票号码);
      await fillEmptyCell(cellAt(table, i, amountCol), item.实报金额);
    }
  }
}

// 支付页（对公/对私）与提交预警
async function acknowledgeAndNext() {
  const boxes = all('label.el-checkbox,.el-checkbox', main()).filter(e => /已知晓|已知悉|已阅知.*财务管理负面清单/.test(txt(e) + txt(e.parentElement)));
  if (!boxes.length) throw new Error('未找到“已知晓”勾选框');
  if (!boxes[0].querySelector('input').checked) await click(boxes[0]);
  const id = businessId();
  await click(await waitFor(() => button(main(), '下一步'), '“下一步”按钮'));
  await waitFor(() => location.pathname === '/wsyy/pay' && businessId() === id, '进入支付页', 30000);
}

const PAY = { 支付方式: 0, 收款方人员类型: 1, 收款方工号: 2, 收款方姓名: 3, '卡/银行类型': 4, 银行账号: 5, 备注: 6, 金额: 7 };
const payTable = () => tableWith(['银行账号', '收款方人员类型'], main());
const payCell = (index, name) => cellAt(payTable(), index, PAY[name]);

async function choosePay(index, name, expected) {
  await waitLoading();
  const box = await waitFor(() => { const i = payCell(index, name)?.querySelector('input[placeholder="请选择"]'); return i && !i.disabled && i; }, name + '下拉框');
  await pickOption(box, expected, { first: name === '卡/银行类型' });
  await waitLoading();
}

async function clearPersonalPay() {
  const table = all('.el-table', main()).find(t => !t.closest('#toCompanyList') && ['银行账号', '收款方人员类型'].every(n => txt(t.querySelector('.el-table__header-wrapper')).includes(n)));
  if (!table) return;
  for (let round = 0; round < 10; round++) {
    const del = all(':scope > .el-table__fixed-right .el-table__fixed-body-wrapper span, :scope > .el-table__fixed-right .el-table__fixed-body-wrapper button, :scope > .el-table__body-wrapper span, :scope > .el-table__body-wrapper button', table)
      .find(e => txt(e) === '删除' || e.querySelector('.el-icon-delete'));
    if (!del) break;
    const before = rowsOf(table).length;
    await click(del);
    await sleep(300);
    const confirm = all('.el-message-box button').find(b => !b.disabled && /^(确定|确认)$/.test(txt(b)));
    if (confirm) { await click(confirm); await sleep(300); }
    await waitLoading();
    if (rowsOf(table).length >= before) break;
  }
  for (let i = 0; i < rowsOf(table).length; i++) {
    const amtCell = cellAt(table, i, PAY.金额);
    if (amtCell && txt(amtCell) && Number(txt(amtCell).replace(/,/g, '')) !== 0) {
      try {
        setValue(await editable(amtCell), '0');
        await sleep(150);
      } catch {}
    }
  }
}

async function fillCompanyPayment(common) {
  const keyword = (common.收款单位 || '').trim();
  if (!keyword) throw new Error('已识别为对公支付，但未提取到收款单位关键词，请在识别结果“收款单位”中补充');
  await clearPersonalPay();
  const boxRoot = await waitFor(() => document.querySelector('#toCompanyList'), '对公支付容器 #toCompanyList', 15000);
  const bodyRows = () => [...boxRoot.querySelectorAll('.el-table__body-wrapper tbody tr.el-table__row')].filter(visible);
  let targetIndex = bodyRows().findIndex(tr => !txt(tr.children[1]));
  if (targetIndex === -1) {
    const addBtn = all('.el-table__fixed-right .el-table__fixed-header-wrapper .el-icon-circle-plus-outline', boxRoot)[0]?.closest('span,button,div')
      || all('.el-table__fixed-right .el-table__fixed-header-wrapper span', boxRoot).find(e => txt(e) === '添加');
    if (!addBtn) throw new Error('未找到对公支付“添加”按钮');
    const before = bodyRows().length;
    await click(addBtn);
    await waitFor(() => bodyRows().length > before, '新增对公收款行', 8000);
    await waitLoading();
    targetIndex = bodyRows().length - 1;
  }
  const row = bodyRows()[targetIndex];
  const searchBtn = row.children[1]?.querySelector('div.search.dis_button, .search, .el-icon-search');
  if (!searchBtn) throw new Error('未找到对公收款单位搜索按钮');
  await click(searchBtn);

  const dlg = await waitFor(() => {
    const list = all('.el-dialog').filter(d => d.getAttribute('aria-label') !== '选择收款人' && d.querySelector('input[placeholder*="请输入"], .el-input-group__append'));
    return list[list.length - 1] || null;
  }, '对公收款单位选择弹窗', 10000);
  const searchInput = all('input', dlg).find(i => !i.disabled && !i.readOnly);
  if (!searchInput) throw new Error('未找到收款单位搜索输入框');
  setValue(searchInput, keyword);
  const queryBtn = dlg.querySelector('.el-input-group__append button') || all('button', dlg).find(b => /查询|搜索/.test(txt(b)));
  if (queryBtn) await click(queryBtn);
  else searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  await sleep(300);
  await waitLoading();

  const matchRow = await waitFor(() => {
    const rows = all('.el-table__body-wrapper tbody tr', dlg);
    return rows.find(tr => txt(tr).includes(keyword)) || rows[0] || null;
  }, '收款单位查询结果：' + keyword, 10000);
  const targetCell = matchRow.querySelector('td:nth-child(2)') || matchRow;
  await click(targetCell);
  dblclick(targetCell);
  await sleep(300);
  if (visible(dlg)) {
    const okBtn = button(dlg, '确定') || button(dlg, '确认');
    if (okBtn) await click(okBtn);
  }
  await waitFor(() => !visible(dlg), '收款单位弹窗关闭', 5000);
  await waitLoading();

  const fixedRows = [...boxRoot.querySelectorAll('.el-table__fixed-right .el-table__fixed-body-wrapper tbody tr')].filter(visible);
  const amountRow = fixedRows[targetIndex] || bodyRows()[targetIndex];
  const cells = amountRow ? [...amountRow.children] : [];
  const amtCell = cells.length >= 2 ? cells[cells.length - 2] : null;
  const pageText = main()?.innerText || '';
  const pageAmount = pageText.match(/差额(?:[（(]元[）)])?[：:\s]*([\d,]+(?:\.\d+)?)/)?.[1]?.replace(/,/g, '')
    || pageText.match(/报销金额(?:[（(]元[）)])?[：:\s]*([\d,]+(?:\.\d+)?)/)?.[1]?.replace(/,/g, '');
  const fillTotal = (pageAmount && Number(pageAmount) > 0 ? pageAmount : common.报销总额) || '';
  if (amtCell && fillTotal) {
    const current = (amtCell.querySelector('input')?.value || txt(amtCell)).trim();
    if (!current || Number(current.replace(/,/g, '')) === 0) {
      const host = amtCell.querySelector('.fq-input') || amtCell;
      setValue(await editable(host), fillTotal);
      await sleep(150);
    }
  }
}

async function fillPayment(common) {
  await waitFor(() => location.pathname === '/wsyy/pay', '支付页');
  await waitLoading();
  const group = all('.fq-radio', main()).find(g => g.querySelector('[title="采购类型为政府采购"]'));
  const radio = group?.querySelector(`input[type="radio"][value="${common.政府采购 ? 1 : 0}"]`);
  if (radio && !radio.checked) await click(radio.closest('label') || radio);
  await waitLoading();
  if (common.对公支付 || common.收款单位) {
    await fillCompanyPayment(common);
    return;
  }
  await waitTable(['银行账号', '收款方人员类型'], main());
  await waitFor(() => rowsOf(payTable()).length, '支付表');
  for (const [index, payee] of (common.收款人 || []).entries()) {
    if (rowsOf(payTable()).length <= index) {
      const add = all(':scope > .el-table__fixed-right .el-table__fixed-header-wrapper span, :scope > .el-table__header-wrapper span', payTable())
        .find(e => txt(e) === '添加' || e.querySelector('.el-icon-circle-plus-outline'));
      await click(add);
      await waitFor(() => rowsOf(payTable()).length === index + 1, '新增收款行');
      await waitLoading();
    }
    await choosePay(index, '收款方人员类型', payee.人员类型 === '其他人员' ? '其他人' : payee.人员类型);
    if (payee.人员类型 === '项目负责人') await choosePay(index, '收款方工号');
    if (payee.人员类型 === '其他人员') {
      await click(payCell(index, '收款方工号').querySelector('.search'));
      const box = await waitFor(() => dialog('选择收款人'), '选择收款人窗口');
      setValue(box.querySelector('input[placeholder*="请输入关键字"]'), payee.姓名);
      await click(box.querySelector('.el-input-group__append button'));
      await waitLoading();
      const number = personNumber(payee.姓名, '');
      const row = await findRow(box, cells => cells.includes(payee.姓名) && (!number || cells.includes(number)), '收款人');
      if (!row) throw new Error('未找到收款人：' + payee.姓名);
      dblclick(row);
      await waitFor(() => !dialog('选择收款人'), '收款人选择关闭');
      await waitLoading();
    }
    await choosePay(index, '卡/银行类型', payee['卡/银行类型'] || undefined);
    if ((common.收款人 || []).length > 1 && payee.金额) {
      const amtCell = payCell(index, '金额');
      if (amtCell) {
        setValue(await editable(amtCell), payee.金额);
        await sleep(150);
      }
    }
  }
}

const SUCCESS_RE = /(?:^|[\s：:])(?:业务|报销单|单据|报销)?(?:已)?(?:提交|报销|预约|办理)成功(?:[！!。，,:\s]|$)/;

function explainFor(message, info) {
  if (/住宿|住店/.test(message)) return info.业务信息?.domestic?.无住宿说明 || '实际未产生住宿费用';
  if (/1000|1,000|1千|一千|公务卡|超.*金额|大额/.test(message)) return info.通用信息?.超千元说明 || '未使用公务卡，使用个人银行卡支付';
  return info.通用信息?.超千元说明 || info.业务信息?.domestic?.无住宿说明 || info.业务信息?.domestic?.出差内容 || '按实际业务情况据实报销';
}

async function submitPayment(info) {
  const id = businessId();
  const submitBtn = await waitFor(() => all('button', main()).find(b => !b.disabled && /下一步[（(]?提交线下签字/.test(txt(b))), '提交线下签字按钮', 15000);
  await click(submitBtn);
  const acted = new Set();
  const end = Date.now() + 90000;
  const inputSel = 'textarea,input:not([type=hidden]):not([type=checkbox]):not([type=radio])';
  while (Date.now() < end) {
    const notices = all('.el-message--success,.el-alert--success,h1,h2,h3,.success').map(txt);
    if (location.pathname === '/wsyy/printv2') {
      const printed = all('button', main()).some(b => /打印报销单|导出报销单/.test(txt(b)));
      if (printed || notices.some(m => /保存成功/.test(m))) return;
    }
    if (notices.some(m => SUCCESS_RE.test(m))) return;
    const dialogs = all('.el-message-box,.el-dialog,[role="dialog"]')
      .filter(d => !all('.el-message-box,.el-dialog,[role="dialog"]', d).length)
      .sort((a, b) => (parseInt(getComputedStyle(a).zIndex) || 0) - (parseInt(getComputedStyle(b).zIndex) || 0));
    if (dialogs.length) {
      const box = dialogs[dialogs.length - 1];
      const message = txt(box);
      if (box.getAttribute('aria-label') === '无合同报销情况说明' || message.includes('无合同报销情况说明')) {
        throw new Error('出现“无合同报销情况说明”弹窗，请在学校页面填写说明后手动提交');
      }
      if (SUCCESS_RE.test(message)) return;
      if (/撤回|作废|删除|取消提交|撤销/.test(message)) throw new Error('出现撤销或删除类提示，请核对学校页面');
      const inputs = all(inputSel, box);
      const okBtn = all('button', box).find(b => !b.disabled && txt(b) === '继续提交')
        || all('button', box).find(b => !b.disabled && /^(确定|确认|确认提交|提交)$/.test(txt(b)));
      const key = message + '::' + inputs.length;
      if (okBtn && !acted.has(key)) {
        if (inputs.length) {
          const rows = all('.el-table__body-wrapper tbody tr', box);
          const targets = rows.length ? rows.map(r => [all(inputSel, r), txt(r)]) : [[inputs, message]];
          for (const [list, text] of targets) {
            for (const el of list) {
              if (!el.value.trim()) setValue(el, explainFor(text, info));
            }
          }
          await sleep(250);
        }
        acted.add(key);
        log('正在自动填写提交预警并继续提交…');
        await click(okBtn);
      }
    } else {
      const errs = all('.el-message--error,.el-message--warning').map(txt).filter(m => !(m.includes('信息获取中') && m.includes('稍后尝试操作')));
      if (errs.length) throw new Error('学校校验提示：' + errs.join('；'));
    }
    if (id && businessId() && businessId() !== id) throw new Error('提交后业务编号不一致，请核对页面');
    await sleep(300);
  }
  throw new Error('已点击提交，但未看到明确成功提示，请核对学校页面（不会重复提交）');
}

// 填报主入口
async function run(info, options) {
  const key = KEYS[info.业务类型];
  if (!key) throw new Error('未识别的业务类型：' + info.业务类型);
  const data = info.业务信息[key];
  log('正在打开“' + BUSINESSES[key].label + '”');
  await openBusiness(key, info.通用信息.经费编号);
  log('正在填写明细页');
  if (key === 'asset') await fillAsset(info);
  else if (key === 'domestic') {
    await waitLoading();
    await domesticBasic(data);
    await domesticPeople(data);
    await allowances(data);
    if (data.添加行程 || data.添加住宿) {
      await linkTravel(data);
      await completeTravel(data, options?.业务信息?.domestic?.行程?.交通工具类型及等级 || []);
    }
    if (data.其他费用个数) await linkOther(data);
  } else {
    if (key === 'contract') {
      const group = all('.fq-radio', main()).find(g => g.querySelector('[title*="合同类型"]')) || main();
      await chooseRadio(group, data.合同类型, { loose: true });
      await fillFields(data.字段);
    }
    await fillCosts(data.费用明细);
  }
  log('正在进入支付页');
  await acknowledgeAndNext();
  log('正在填写支付页');
  await fillPayment(info.通用信息);
  if (info.提交支付页) {
    log('正在提交支付页…');
    await submitPayment(info);
    log('已确认提交成功！');
    return;
  }
  const note = info.通用信息.超千元说明 ? ' 提交时如需超千元说明：' + info.通用信息.超千元说明 : '';
  const lodging = key === 'domestic' && data.无住宿费 && data.无住宿说明 ? ' 无住宿说明：' + data.无住宿说明 : '';
  log('已填完支付页（未勾选自动提交），请核对后自行点击提交。' + note + lodging);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type !== 'fill') return;
  if (currentTaskId) { reply({ ok: false, message: '当前标签页正在填写其他任务' }); return; }
  setCurrentTaskId(message.taskId);
  reply({ ok: true });
  run(message.info, message.options)
    .then(() => chrome.runtime.sendMessage({ type: 'fillDone', taskId: message.taskId, ok: true, message: '填报流程已完成' }))
    .catch(e => chrome.runtime.sendMessage({ type: 'fillDone', taskId: message.taskId, ok: false, message: e.message }))
    .finally(() => setCurrentTaskId(''));
});
