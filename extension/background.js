importScripts('config.js');

const MAX_TABS = 1;
const SCHOOL_URL = '';
const CAS_URL = '';
let tasks = [];
let nextSeq = 1;
let loginPromise = null;
const occupiedTabs = new Set();
const activeTabs = new Set();
let allocLock = Promise.resolve();

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

const notify = () => chrome.runtime.sendMessage({ type: 'tasks', tasks: publicTasks() }).catch(() => {});
const publicTasks = () => tasks.map(({ photos, ...task }) => task);

async function persist() {
  await chrome.storage.session.set({ tasks: publicTasks(), nextSeq });
  notify();
}

function update(task, values) {
  Object.assign(task, values);
  persist();
}

function extractCompanyPay(text, common) {
  if (common?.对公支付 || common?.收款单位) return { 对公支付: true, 收款单位: (common.收款单位 || '').trim(), 收款人: [] };
  if (!text) return null;
  let m = text.match(/对公(?:报销?|支付|转账|付款)?(?:给|到|至)?\s*([^\s，,。；;、]+)/) || text.match(/付给\s*([^\s，,。；;、]+)/);
  if (!m && Array.isArray(common?.收款人) && common.收款人.length === 0) {
    m = text.match(/报\s*([^\s，,。；;、]+)/);
    if (m && /^(?:本人|负责人|项目负责人)$/.test(m[1])) m = null;
  }
  if (!m && !/对公/.test(text)) return null;
  let keyword = m ? m[1].replace(/(?:报销|费用|款项|发票)$/, '') : '';
  if (/^(?:报销|支付|转账|付款)$/.test(keyword)) keyword = '';
  return { 对公支付: true, 收款单位: keyword, 收款人: [] };
}

function label(task) {
  return task.info?.业务类型 || (task.status === 'recognizing' ? '识别中' : '待识别');
}

async function recognize(task) {
  try {
    const res = await fetch(SERVER + '/api/recognize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photos: task.photos, text: task.text }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message);
    if (!data.info) throw new Error('未能识别业务类型，请补充材料后重试');
    const corp = extractCompanyPay(task.text, data.info.通用信息);
    if (corp) data.info.通用信息 = { ...(data.info.通用信息 || {}), ...corp };
    task.info = data.info;
    update(task, { status: 'ready', message: '识别完成，核对后点击填入学校页面', error: '' });
  } catch (e) {
    update(task, { status: 'error', error: e.message, message: e.message });
  }
}

async function getSchoolTabs() {
  return chrome.tabs.query({ url: '' });
}

async function ensureLogin() {
  let tabs = await getSchoolTabs();
  if (tabs.length) return tabs[0];
  if (!loginPromise) {
    loginPromise = (async () => {
      const { account, password } = await chrome.storage.local.get(['account', 'password']);
      if (!account || !password) throw new Error('请先保存学校账号密码，或手动登录学校报销系统');
      await chrome.storage.local.set({ autoLoginUntil: Date.now() + 180000 });
      const created = await chrome.tabs.create({ url: CAS_URL, active: true });
      for (let i = 0; i < 360; i++) {
        await new Promise(resolve => setTimeout(resolve, 500));
        let tab;
        try { tab = await chrome.tabs.get(created.id); }
        catch { throw new Error('学校标签页已关闭'); }
        if (tab.url?.startsWith(SCHOOL_URL)) return tab;
      }
      throw new Error('自动登录超时，请在打开的页面中手动完成认证');
    })().finally(async () => {
      await chrome.storage.local.set({ autoLoginUntil: 0 });
      loginPromise = null;
    });
  }
  return loginPromise;
}

async function allocateTab() {
  const allocation = allocLock.then(async () => {
    const tabs = await getSchoolTabs();
    let tab = tabs.find(item => !occupiedTabs.has(item.id));
    if (!tab) {
      if (!tabs.length) tab = await ensureLogin();
      else {
        await chrome.storage.local.set({ autoLoginUntil: Date.now() + 180000 });
        const created = await chrome.tabs.create({ url: CAS_URL, active: true });
        try {
          for (let i = 0; i < 360; i++) {
            await new Promise(resolve => setTimeout(resolve, 500));
            try { tab = await chrome.tabs.get(created.id); }
            catch { throw new Error('学校标签页已关闭'); }
            if (tab.url?.startsWith(SCHOOL_URL)) break;
          }
          if (!tab?.url?.startsWith(SCHOOL_URL)) throw new Error('自动登录超时，请在打开的页面中手动完成认证');
        } finally {
          await chrome.storage.local.set({ autoLoginUntil: 0 });
        }
      }
    }
    occupiedTabs.add(tab.id);
    await chrome.tabs.update(tab.id, { active: true });
    return tab;
  });
  allocLock = allocation.catch(() => {});
  return allocation;
}

async function runTask(task) {
  let tab;
  try {
    tab = await allocateTab();
    activeTabs.delete('pending:' + task.id);
    task.tabId = tab.id;
    activeTabs.add(tab.id);
    update(task, { status: 'filling', tabId: tab.id, message: '正在准备填报', error: '' });
    const configRes = await fetch(SERVER + '/api/config');
    const config = await configRes.json();
    if (!configRes.ok || !config.ok) throw new Error(config.message || '获取配置失败');
    let result;
    for (let i = 0; i < 30; i++) {
      try {
        result = await chrome.tabs.sendMessage(tab.id, {
          type: 'fill', taskId: task.id, info: { ...task.info, 提交支付页: task.submitPay }, options: config.options,
        });
        break;
      } catch (e) {
        if (i === 29 || !/Receiving end does not exist/i.test(e.message)) throw e;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    if (!result?.ok) throw new Error(result?.message || '填报失败');
    update(task, { message: '已接单，正在填写' });
  } catch (e) {
    activeTabs.delete('pending:' + task.id);
    update(task, { status: 'error', error: e.message, message: e.message });
    if (tab) {
      activeTabs.delete(tab.id);
      occupiedTabs.delete(tab.id);
    }
    schedule();
  }
}

function finishTask(task, ok, message) {
  if (!task || task.status !== 'filling') return;
  task.fillAccepted = false;
  activeTabs.delete(task.tabId);
  if (!ok) occupiedTabs.delete(task.tabId);
  update(task, ok ? { status: 'done', message: message || '填报流程已完成' } : { status: 'error', error: message || '填报失败', message: message || '填报失败' });
  schedule();
}

async function schedule() {
  while (activeTabs.size < MAX_TABS) {
    const task = tasks.find(item => item.status === 'queued');
    if (!task) return;
    task.status = 'allocating';
    activeTabs.add('pending:' + task.id);
    runTask(task);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

chrome.tabs.onRemoved.addListener(tabId => {
  occupiedTabs.delete(tabId);
  activeTabs.delete(tabId);
  const task = tasks.find(item => item.tabId === tabId && item.status === 'filling');
  if (task) finishTask(task, false, '标签页已关闭');
  schedule();
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab.url?.startsWith('')) return;
  const { autoLoginUntil } = await chrome.storage.local.get('autoLoginUntil');
  if (!autoLoginUntil || Date.now() > autoLoginUntil) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: jumpFromPortal });
  } catch {}
});

function jumpFromPortal() {
  if (window.__receiptPortalJumped) return;
  window.__receiptPortalJumped = true;
  window.open = url => { if (url) location.href = url; return window; };
  const submit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () { this.target = '_self'; return submit.apply(this, arguments); };
  const trigger = () => {
    if (typeof window.toNewPage === 'function') { window.toNewPage('toNewPage.action', 'sysLink_1003'); return true; }
    const link = document.querySelector('a#sysLink_1003');
    if (link) { link.target = '_self'; link.click(); return true; }
    return false;
  };
  if (!trigger()) {
    let count = 0;
    const timer = setInterval(() => { if (trigger() || ++count > 40) clearInterval(timer); }, 250);
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type === 'createTask') {
    const task = {
      id: crypto.randomUUID(), seq: nextSeq++, text: message.text || '', photos: message.photos || [],
      submitPay: !!message.submitPay, status: 'recognizing', message: '正在识别',
      info: null, tabId: null, error: '',
    };
    tasks.push(task);
    persist();
    recognize(task);
    reply({ ok: true, id: task.id });
    return;
  }
  if (message.type === 'fillTask') {
    let task = tasks.find(item => item.id === message.taskId);
    if (!task && message.info) {
      task = {
        id: crypto.randomUUID(), seq: nextSeq++, text: '', photos: [], submitPay: !!message.submitPay,
        status: 'queued', message: '等待填报', info: message.info, tabId: null, error: '',
      };
      tasks.push(task);
      persist();
      schedule();
      reply({ ok: true, id: task.id });
      return;
    }
    if (!task) { reply({ ok: false, message: '任务不存在' }); return; }
    if (['recognizing', 'allocating', 'filling'].includes(task.status)) {
      reply({ ok: false, message: '该任务正在处理中' });
      return;
    }
    update(task, { info: message.info, submitPay: !!message.submitPay, tabId: null, status: 'queued', message: '等待填报', error: '' });
    schedule();
    reply({ ok: true });
    return;
  }
  if (message.type === 'deleteTask') {
    const index = tasks.findIndex(item => item.id === message.taskId);
    if (index >= 0 && !['recognizing', 'allocating', 'filling'].includes(tasks[index].status)) tasks.splice(index, 1);
    persist();
    reply({ ok: true });
    return;
  }
  if (message.type === 'fillDone') {
    const task = tasks.find(item => item.id === message.taskId && item.tabId === sender.tab?.id);
    finishTask(task, message.ok, message.message);
    return;
  }
  if (message.type === 'progress') {
    const task = tasks.find(item => item.id === message.taskId) || tasks.find(item => item.tabId === sender.tab?.id);
    if (task?.status === 'filling') update(task, { message: message.message });
    return;
  }
  if (message.type === 'sleep') {
    setTimeout(() => reply({ ok: true }), Math.max(0, Number(message.ms) || 0));
    return true;
  }
});

chrome.storage.session.get(['tasks', 'nextSeq']).then(saved => {
  tasks = (saved.tasks || []).map(task => ({ ...task, photos: [] }));
  nextSeq = saved.nextSeq || Math.max(1, ...tasks.map(task => task.seq + 1));
  tasks.forEach(task => {
    if (['filling', 'allocating'].includes(task.status)) update(task, { status: 'error', error: '浏览器重启，填报已中断', message: '浏览器重启，填报已中断' });
    if (task.status === 'recognizing') update(task, { status: 'error', error: '浏览器重启，识别未完成', message: '浏览器重启，识别未完成' });
  });
  persist();
});
