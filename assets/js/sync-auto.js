// 同一 Wi-Fi 下自动同步过期题库：
//  - 开启后自动把本机快照共享到局域网（复用 sync-lan.js 的原生 HTTP + UDP 发现）
//  - 每隔几秒发现同 Wi-Fi 下另一台同样开启自动同步的设备，拉取快照后只更新“过期题库”
//    （mergeSnapshot(..., { onlyOutdatedBanks: true })：同家族题库对端更新才替换，不自动新增题库，也不合并进度）
//  - 自动同步只在本页开启并停留时运行；离开同步页后停止共享。
import { getSyncTransport, exportSnapshotText, mergeSnapshot, summarize } from './sync.js';

const AUTO_KEY = 'tilian-auto-sync';
const SCAN_INTERVAL_MS = 3000;

let running = false;
let busy = false;
let timer = null;
let shareInfo = null;
let lastSummary = null;
let lastError = '';
let lastScanAt = 0;
let processed = new Set();
const listeners = new Set();

function notify() {
  const st = getAutoSyncState();
  for (const fn of Array.from(listeners)) {
    try { fn(st); } catch (err) { /* ignore */ }
  }
}

export function isAutoSyncEnabled() {
  try { return localStorage.getItem(AUTO_KEY) === '1'; } catch (err) { return false; }
}

export function setAutoSyncEnabled(on) {
  try {
    if (on) localStorage.setItem(AUTO_KEY, '1');
    else localStorage.removeItem(AUTO_KEY);
  } catch (err) { /* ignore */ }
}

export function getAutoSyncState() {
  return {
    enabled: isAutoSyncEnabled(),
    running,
    busy,
    shareInfo,
    lastSummary,
    lastError,
    lastScanAt,
    processedCount: processed.size,
  };
}

export function onAutoSyncChange(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function peerKey(p) {
  return `${p.ip}:${p.port}:${p.token || ''}`;
}

async function republish(lan) {
  const text = await exportSnapshotText();
  shareInfo = await lan.publish(text);
}

async function scanOnce(lan) {
  if (!running || busy) return;
  busy = true;
  const prevError = lastError;
  const prevSummary = lastSummary;
  let updatedAny = false;
  try {
    const peers = await lan.discover();
    lastScanAt = Date.now();
    lastError = '';
    for (const peer of peers) {
      if (!running) break;
      const key = peerKey(peer);
      if (!key || processed.has(key)) continue;
      try {
        const text = await lan.pull(peer);
        const summary = await mergeSnapshot(text, { onlyOutdatedBanks: true });
        processed.add(key);
        if (summary.banksUpdated) {
          updatedAny = true;
          lastSummary = summary;
          notify();
        }
      } catch (err) {
        lastError = err && err.message ? err.message : String(err);
      }
    }
    if (updatedAny && running) {
      // 把升级后的题库重新共享，方便第三台设备或对端也拿到新版
      try { await republish(lan); } catch (err) { /* 保持本轮已更新的数据 */ }
    }
  } catch (err) {
    lastError = err && err.message ? err.message : String(err);
  } finally {
    busy = false;
    // 没有变化时不通知页面重绘，避免每 3 秒打断用户输入（例如云端密码输入框失焦）
    if (updatedAny || lastError !== prevError || lastSummary !== prevSummary) notify();
  }
}

/** 开启自动同步：立即共享本机快照并开始自动发现。需已处于同一 Wi-Fi 的安卓 App 内。 */
export async function startAutoSync() {
  const lan = getSyncTransport('lan');
  if (!lan || !lan.isAvailable()) throw new Error('自动同步需要在安卓 App 内、连接同一 Wi-Fi 时使用');
  if (running) return getAutoSyncState();
  running = true;
  busy = false;
  processed = new Set();
  lastSummary = null;
  lastError = '';
  lastScanAt = 0;
  notify();
  try {
    await republish(lan);
  } catch (err) {
    running = false;
    shareInfo = null;
    lastError = err && err.message ? err.message : String(err);
    notify();
    throw err;
  }
  if (!running) {
    // 启动过程中页面已离开 / 用户已关闭自动同步：停止刚启动的本地服务，不留下定时器
    try { lan.stop(); } catch (err) { /* ignore */ }
    shareInfo = null;
    notify();
    return getAutoSyncState();
  }
  notify();
  scanOnce(lan);
  timer = setInterval(() => { if (running) scanOnce(lan); }, SCAN_INTERVAL_MS);
  return getAutoSyncState();
}

export function stopAutoSync() {
  running = false;
  busy = false;
  if (timer) { clearInterval(timer); timer = null; }
  const lan = getSyncTransport('lan');
  if (lan && typeof lan.stop === 'function') {
    try { lan.stop(); } catch (err) { /* ignore */ }
  }
  shareInfo = null;
  processed = new Set();
  notify();
}

/** 手动触发一次扫描（测试 / 页面按钮可用） */
export function triggerAutoSyncScan() {
  const lan = getSyncTransport('lan');
  if (!running || !lan) return Promise.resolve();
  return scanOnce(lan);
}

export { summarize };
