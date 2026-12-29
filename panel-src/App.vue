<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';

const API = typeof globalThis.SERVER !== 'undefined' ? globalThis.SERVER : 'http://127.0.0.1:8765';
const STATUS = {
  recognizing: { text: '识别中', cls: 'st-run' },
  ready: { text: '待填报', cls: 'st-ready' },
  allocating: { text: '准备中', cls: 'st-run' },
  queued: { text: '排队中', cls: 'st-wait' },
  filling: { text: '填写中', cls: 'st-run' },
  done: { text: '已完成', cls: 'st-done' },
  error: { text: '失败', cls: 'st-err' },
};
const BUSY = new Set(['recognizing', 'allocating', 'filling']);

const version = chrome.runtime.getManifest().version;
const updateMsg = ref('');
const settingsOpen = ref(false);
const account = ref('');
const password = ref('');

const fileInput = ref(null);
const infoInput = ref(null);
const photos = ref([]);
const noteText = ref('');
const submitPay = ref(true);

const tasks = ref([]);
const selectedId = ref('');
const infoText = ref('');
const logMsg = ref('');
const logErr = ref(false);

const selectedTask = computed(() => tasks.value.find(t => t.id === selectedId.value) || null);

function show(message, error = false) {
  logMsg.value = message;
  logErr.value = error;
}

function syncSelected(force = false) {
  const task = selectedTask.value;
  const formatted = task?.info ? JSON.stringify(task.info, null, 2) : '';
  if (force || document.activeElement !== infoInput.value) {
    infoText.value = formatted;
  }
  if (task) {
    const detail = task.error && task.error !== task.message
      ? [task.message, task.error].filter(Boolean).join('\n')
      : (task.error || task.message || '');
    show(detail, task.status === 'error');
  }
}

watch(selectedId, () => syncSelected(true));

async function addFile(file) {
  if (file.type === 'application/pdf') {
    const res = await fetch(API + '/api/pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: file,
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message);
    data.images.forEach(item => photos.value.push({ name: item.name, image: item.data }));
    return;
  }
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  photos.value.push({
    name: file.name || 'image.png',
    image: canvas.toDataURL('image/png').split(',')[1],
  });
}

async function addFiles(fileList) {
  if (!fileList?.length) return;
  try {
    for (const file of fileList) await addFile(file);
    show(`已添加 ${photos.value.length} 张材料`);
  } catch (e) {
    show(e.message, true);
  }
}

function onFileChange(e) {
  addFiles(e.target.files);
}

function onPaste(e) {
  const imgs = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
  if (imgs.length) addFiles(imgs);
}

function removePhoto(index) {
  photos.value.splice(index, 1);
}

function clearMaterials() {
  photos.value = [];
  noteText.value = '';
  if (fileInput.value) fileInput.value.value = '';
  show('已清空材料');
}

function saveSettings() {
  chrome.storage.local.set({
    account: account.value.trim(),
    password: password.value,
  });
  settingsOpen.value = false;
  show('设置已保存');
}

function recognize() {
  const payload = {
    photos: photos.value.map(({ name, image }) => ({ name, image })),
    text: noteText.value,
    submitPay: submitPay.value,
  };
  photos.value = [];
  noteText.value = '';
  if (fileInput.value) fileInput.value.value = '';
  chrome.runtime.sendMessage({ type: 'createTask', ...payload }, response => {
    if (chrome.runtime.lastError || !response?.ok) {
      show(chrome.runtime.lastError?.message || response?.message || '无法创建任务', true);
    } else if (response.id) {
      selectedId.value = response.id;
    }
  });
}

function fillSchool() {
  try {
    const info = JSON.parse(infoText.value);
    chrome.runtime.sendMessage(
      { type: 'fillTask', taskId: selectedTask.value?.id || '', info, submitPay: submitPay.value },
      response => {
        if (!response?.ok) show(response?.message || '任务不存在', true);
        else if (response.id) selectedId.value = response.id;
      },
    );
  } catch (e) {
    show('JSON 格式不正确：' + e.message, true);
  }
}

function focusTab(tabId) {
  chrome.tabs.update(tabId, { active: true });
}

function deleteTask(taskId) {
  chrome.runtime.sendMessage({ type: 'deleteTask', taskId });
}

function applyTasks(list) {
  tasks.value = list || [];
  if (!tasks.value.some(t => t.id === selectedId.value)) {
    selectedId.value = tasks.value.at(-1)?.id || '';
  }
  syncSelected();
}

function onMessage(message) {
  if (message.type === 'tasks') applyTasks(message.tasks);
}

onMounted(() => {
  document.addEventListener('paste', onPaste);
  chrome.runtime.onMessage.addListener(onMessage);

  chrome.storage.local.get(['account', 'password'], v => {
    account.value = v.account || '';
    password.value = v.password || '';
    if (!v.account) settingsOpen.value = true;
  });

  chrome.storage.session.get(['tasks']).then(saved => applyTasks(saved.tasks));

  fetch(API + '/api/version')
    .then(r => r.json())
    .then(v => {
      if (v.version && v.version !== version) {
        updateMsg.value = `发现新版本 ${v.version}，请重新下载：${API}/extension.zip`;
      }
    })
    .catch(() => {});
});

onUnmounted(() => {
  document.removeEventListener('paste', onPaste);
  chrome.runtime.onMessage.removeListener(onMessage);
});
</script>

<template>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <span class="title">报销助手</span>
        <span class="ver">v{{ version }}</span>
      </div>
      <button class="btn-ghost" @click="settingsOpen = !settingsOpen">
        {{ settingsOpen ? '收起设置' : '账号设置' }}
      </button>
    </header>

    <div v-if="updateMsg" class="banner">{{ updateMsg }}</div>

    <section v-if="settingsOpen" class="card">
      <div class="card-hd">自动登录设置（仅存本机浏览器）</div>
      <input v-model="account" class="ipt" type="text" placeholder="学校账号">
      <input v-model="password" class="ipt" type="password" placeholder="学校密码">
      <div class="row-end">
        <button class="btn-primary" @click="saveSettings">保存</button>
      </div>
    </section>

    <section class="card">
      <div class="card-hd">
        <span>1. 上传材料</span>
        <span class="muted">图片 / PDF / 粘贴截图</span>
      </div>
      <div class="row">
        <label class="btn-outline file-btn">
          选择文件
          <input ref="fileInput" type="file" accept="image/*,application/pdf" multiple hidden @change="onFileChange">
        </label>
        <button class="btn-ghost" :disabled="!photos.length && !noteText" @click="clearMaterials">清空</button>
        <span v-if="photos.length" class="muted">已选 {{ photos.length }} 张</span>
      </div>
      <div v-if="photos.length" class="thumbs">
        <div v-for="(p, i) in photos" :key="i" class="thumb">
          <img :src="'data:image/png;base64,' + p.image" :alt="p.name" :title="p.name">
          <button class="thumb-del" title="移除" @click="removePhoto(i)">×</button>
        </div>
      </div>
      <textarea v-model="noteText" class="ipt area" rows="2" placeholder="补充说明（可选），如：报本人 / 报张三 / 报特航"></textarea>
      <button class="btn-primary full" @click="recognize">识别并加入队列</button>
    </section>

    <section v-if="tasks.length" class="card">
      <div class="card-hd">
        <span>2. 任务队列</span>
        <span class="muted">{{ tasks.length }} 笔</span>
      </div>
      <div class="queue">
        <div
          v-for="task in tasks"
          :key="task.id"
          class="task"
          :class="{ active: task.id === selectedId }"
          @click="selectedId = task.id"
        >
          <div class="task-main">
            <div class="task-top">
              <span class="task-seq">#{{ task.seq }}</span>
              <span class="task-biz">{{ task.info?.业务类型 || (task.status === 'recognizing' ? '识别中' : '待识别') }}</span>
              <span class="badge" :class="STATUS[task.status]?.cls">{{ STATUS[task.status]?.text || task.status }}</span>
            </div>
            <div v-if="task.message" class="task-msg">{{ task.message }}</div>
          </div>
          <div class="task-ops" @click.stop>
            <button v-if="task.tabId != null" class="btn-mini" @click="focusTab(task.tabId)">看</button>
            <button class="btn-mini" :disabled="BUSY.has(task.status)" @click="deleteTask(task.id)">删</button>
          </div>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-hd">
        <span>3. 识别结果与填报</span>
        <span class="muted">可直接编辑 JSON</span>
      </div>
      <textarea ref="infoInput" v-model="infoText" class="ipt code" spellcheck="false" placeholder="识别完成后在此显示结果"></textarea>
      <div class="row-between">
        <label class="chk">
          <input v-model="submitPay" type="checkbox">
          <span>自动提交支付页</span>
        </label>
        <button class="btn-primary" :disabled="!infoText.trim()" @click="fillSchool">填入学校页面</button>
      </div>
    </section>

    <div v-if="logMsg" class="log" :class="{ err: logErr }">{{ logMsg }}</div>
  </div>
</template>

<style>
* { box-sizing: border-box; }
body {
  margin: 0;
  background: #f4f6f9;
  color: #1f2937;
  font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.wrap { padding: 10px; display: flex; flex-direction: column; gap: 10px; }

.topbar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 2px 2px 0;
}
.brand { display: flex; align-items: baseline; gap: 6px; }
.title { font-size: 15px; font-weight: 600; color: #111827; }
.ver { font-size: 11px; color: #6b7280; background: #e5e7eb; padding: 1px 6px; border-radius: 10px; }

.banner {
  background: #fef3c7; color: #92400e; border: 1px solid #fcd34d;
  border-radius: 8px; padding: 8px 10px; font-size: 12px; word-break: break-all;
}

.card {
  background: #fff; border: 1px solid #e5e7eb; border-radius: 10px;
  padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, .03);
}
.card-hd {
  display: flex; align-items: center; justify-content: space-between;
  font-weight: 600; font-size: 13px; color: #111827;
}
.muted { font-weight: 400; font-size: 12px; color: #6b7280; }

.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.row-end { display: flex; justify-content: flex-end; }
.row-between { display: flex; align-items: center; justify-content: space-between; gap: 8px; }

.ipt {
  width: 100%; border: 1px solid #d1d5db; border-radius: 6px;
  padding: 6px 8px; font: inherit; color: #111827; background: #fff;
  outline: none; transition: border-color .15s;
}
.ipt:focus { border-color: #2563eb; }
.area { resize: vertical; }
.code {
  height: 220px; resize: vertical;
  font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: #f9fafb;
}

button, .file-btn {
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 6px; padding: 6px 12px; font: inherit; font-weight: 500;
  cursor: pointer; border: 1px solid transparent; transition: all .15s;
}
button:disabled { opacity: .45; cursor: not-allowed; }
.btn-primary { background: #2563eb; color: #fff; }
.btn-primary:hover:not(:disabled) { background: #1d4ed8; }
.btn-outline { background: #fff; color: #2563eb; border-color: #bfdbfe; }
.btn-outline:hover { background: #eff6ff; }
.btn-ghost { background: transparent; color: #4b5563; border-color: #e5e7eb; padding: 4px 10px; font-size: 12px; }
.btn-ghost:hover:not(:disabled) { background: #f3f4f6; }
.btn-mini { padding: 2px 7px; font-size: 12px; background: #f3f4f6; color: #374151; border-color: #e5e7eb; }
.btn-mini:hover:not(:disabled) { background: #e5e7eb; }
.full { width: 100%; }

.thumbs { display: flex; flex-wrap: wrap; gap: 6px; }
.thumb { position: relative; width: 52px; height: 52px; border-radius: 6px; overflow: hidden; border: 1px solid #e5e7eb; }
.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.thumb-del {
  position: absolute; top: 1px; right: 1px; width: 16px; height: 16px; padding: 0;
  border-radius: 50%; background: rgba(0, 0, 0, .6); color: #fff; font-size: 11px; line-height: 1;
}

.queue { display: flex; flex-direction: column; gap: 6px; max-height: 180px; overflow-y: auto; }
.task {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 6px;
  padding: 7px 8px; border-radius: 7px; border: 1px solid #e5e7eb;
  background: #fafafa; cursor: pointer; transition: border-color .15s, background .15s;
}
.task.active { border-color: #2563eb; background: #eff6ff; }
.task-main { flex: 1; min-width: 0; }
.task-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.task-seq { font-size: 12px; color: #6b7280; }
.task-biz { font-weight: 600; font-size: 12px; color: #111827; }
.task-msg { font-size: 11px; color: #4b5563; margin-top: 2px; word-break: break-all; }
.task-ops { display: flex; gap: 4px; flex-shrink: 0; }

.badge { font-size: 11px; padding: 1px 6px; border-radius: 10px; font-weight: 500; }
.st-run { background: #dbeafe; color: #1d4ed8; }
.st-ready { background: #e0e7ff; color: #4338ca; }
.st-wait { background: #f3f4f6; color: #4b5563; }
.st-done { background: #dcfce7; color: #15803d; }
.st-err { background: #fee2e2; color: #b91c1c; }

.chk { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: #374151; cursor: pointer; }
.chk input { margin: 0; }

.log {
  background: #fff; border: 1px solid #e5e7eb; border-left: 3px solid #2563eb;
  border-radius: 6px; padding: 8px 10px; font-size: 12px; color: #374151;
  white-space: pre-wrap; word-break: break-word;
}
.log.err { border-left-color: #dc2626; color: #b91c1c; background: #fef2f2; }
</style>
