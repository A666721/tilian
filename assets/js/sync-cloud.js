// 云端同步（WebDAV，默认适配坚果云）：通过安卓壳 TilianNative.cloudRequest 发 HTTPS 请求，
// 避开 WebView CORS；也可以把任一 WebDAV 服务（坚果云 / 自建 Nextcloud 等）作为同步盘。
// 同步策略：先下载云端快照并完整合并到本机（同家族旧题库自动升级、远程新题库加入），
// 再把合并后的最新本机快照上传回云端，保证云端也保存着更新后的题库，其他设备可继续拉取。
import { registerSyncTransport, exportSnapshotText, mergeSnapshot, parseSnapshot } from './sync.js';

export const CLOUD_CONFIG_KEY = 'tilian-cloud-sync';
export const DEFAULT_CLOUD_URL = 'https://dav.jianguoyun.com/dav/tilian/';
const SNAPSHOT_FILE = 'tilian-sync.json';

function defaultConfig() {
  return { url: DEFAULT_CLOUD_URL, username: '', password: '' };
}

/** 规范化 WebDAV 目录地址：补协议、补结尾 /，禁用查询串和片段 */
export function normalizeCloudUrl(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
  let url;
  try { url = new URL(text); } catch (err) { throw new Error('WebDAV 地址格式不正确'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('WebDAV 地址只支持 HTTPS');
  if (url.protocol === 'http:' && !/^(127\.0\.0\.1|localhost)$/i.test(url.hostname)) {
    throw new Error('云同步只支持 HTTPS 地址（账号和题库不会明文传输）');
  }
  url.search = '';
  url.hash = '';
  let path = url.pathname || '/';
  if (!path.endsWith('/')) path += '/';
  url.pathname = path;
  return url.toString();
}

/** 安卓壳的加密存储桥：凭据经 AES-GCM（AndroidKeyStore）落盘，不再明文进 localStorage */
function nativeSecrets() {
  if (typeof window === 'undefined' || !window.TilianNative) return null;
  if (typeof window.TilianNative.getSecureString !== 'function') return null;
  return window.TilianNative;
}

function cloudConfigFrom(parsed) {
  if (!parsed || typeof parsed !== 'object') return defaultConfig();
  let url = DEFAULT_CLOUD_URL;
  try { if (parsed.url) url = normalizeCloudUrl(parsed.url); } catch (err) { /* 保留默认地址，不丢账号 */ }
  return {
    url,
    username: String(parsed.username || ''),
    password: String(parsed.password || ''),
  };
}

export function loadCloudConfig() {
  // 1) 安卓壳：优先读加密存储；发现 localStorage 里的旧明文则迁移后删除
  const native = nativeSecrets();
  if (native) {
    try {
      const raw = native.getSecureString(CLOUD_CONFIG_KEY);
      if (raw) return cloudConfigFrom(JSON.parse(raw));
    } catch (err) { /* 解密失败则尝试迁移路径 */ }
    try {
      const legacy = localStorage.getItem(CLOUD_CONFIG_KEY);
      if (legacy) {
        const migrated = cloudConfigFrom(JSON.parse(legacy));
        native.setSecureString(CLOUD_CONFIG_KEY, JSON.stringify(migrated));
        localStorage.removeItem(CLOUD_CONFIG_KEY);
        return migrated;
      }
    } catch (err) { /* 迁移失败不阻塞读取 */ }
    return defaultConfig();
  }
  // 2) 网页版（无原生桥）：沿用 localStorage
  try {
    const parsed = JSON.parse(localStorage.getItem(CLOUD_CONFIG_KEY) || 'null');
    return cloudConfigFrom(parsed);
  } catch (err) {
    return defaultConfig();
  }
}

export function normalizeCloudConfig(input) {
  const cfg = Object.assign(defaultConfig(), input || {});
  let url;
  try { url = normalizeCloudUrl(cfg.url); } catch (err) { throw err; }
  if (!url) throw new Error('请填写 WebDAV 目录地址');
  const username = String(cfg.username || '').trim();
  const password = String(cfg.password || '');
  if (!username) throw new Error('请填写 WebDAV 账号（坚果云为注册邮箱）');
  if (!password) throw new Error('请填写 WebDAV 应用密码');
  return { url, username, password };
}

export function saveCloudConfig(input) {
  const cfg = normalizeCloudConfig(input);
  const text = JSON.stringify(cfg);
  const native = nativeSecrets();
  if (native) {
    // 安卓壳：写加密存储；顺手清掉可能残留的旧明文
    native.setSecureString(CLOUD_CONFIG_KEY, text);
    try { localStorage.removeItem(CLOUD_CONFIG_KEY); } catch (err) { /* ignore */ }
  } else {
    localStorage.setItem(CLOUD_CONFIG_KEY, text);
  }
  return cfg;
}

export function isCloudConfigured(input) {
  try {
    const cfg = normalizeCloudConfig(input || loadCloudConfig());
    return !!(cfg.url && cfg.username && cfg.password);
  } catch (err) {
    return false;
  }
}

export function cloudFileUrl(dirUrl) {
  return normalizeCloudUrl(dirUrl) + SNAPSHOT_FILE;
}

export function isCloudAvailable() {
  return typeof window !== 'undefined' && !!window.TilianNative
    && typeof window.TilianNative.cloudRequest === 'function';
}

function utf8Base64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function authHeaders(cfg, extra = {}) {
  return Object.assign({
    Authorization: 'Basic ' + utf8Base64(`${cfg.username}:${cfg.password}`),
    Accept: '*/*',
  }, extra);
}

function statusError(status, action) {
  if (status === 401 || status === 403) {
    return new Error('云同步认证失败：请检查账号和坚果云「应用密码」（不是登录密码）');
  }
  if (status === 404) return new Error(`${action}失败：云端目录或文件不存在（HTTP 404）`);
  if (status === 409) return new Error(`${action}失败：云端目录不存在，请检查 WebDAV 地址（如 https://dav.jianguoyun.com/dav/tilian/）`);
  if (status === 507) return new Error(`${action}失败：云端空间不足（HTTP 507）`);
  if (status >= 500) return new Error(`${action}失败：云端服务暂时不可用（HTTP ${status}）`);
  return new Error(`${action}失败（HTTP ${status}）`);
}

async function request(method, url, headers, body = '') {
  if (!isCloudAvailable()) throw new Error('云同步需要在题炼安卓 App 内使用');
  let raw;
  try {
    raw = await window.TilianNative.cloudRequest(method, url, JSON.stringify(headers || {}), body == null ? '' : String(body));
  } catch (err) {
    throw new Error('连接云端失败：' + (err && err.message ? err.message : String(err)));
  }
  let res = raw;
  if (typeof raw === 'string') {
    try { res = JSON.parse(raw); } catch (err) { throw new Error('云端返回格式异常'); }
  }
  if (!res || res.ok !== true) throw new Error((res && res.error) || '连接云端失败');
  return { status: Number(res.status || 0), body: res.body == null ? '' : String(res.body) };
}

async function ensureDir(cfg) {
  const dirUrl = normalizeCloudUrl(cfg.url);
  const headers = authHeaders(cfg, { Depth: '0' });
  const probe = await request('PROPFIND', dirUrl, headers, '');
  if (probe.status === 207 || probe.status === 200) return;
  if (probe.status === 404) {
    const made = await request('MKCOL', dirUrl, authHeaders(cfg), '');
    if (made.status === 201 || made.status === 200 || made.status === 405) return;
    throw statusError(made.status, '创建云端目录');
  }
  throw statusError(probe.status, '检查云端目录');
}

/** 保存并测试连接：创建/检查 WebDAV 目录 */
export async function testCloudConnection(input) {
  const cfg = input ? normalizeCloudConfig(input) : normalizeCloudConfig(loadCloudConfig());
  await ensureDir(cfg);
  return true;
}

async function getRemoteSnapshot(cfg) {
  const res = await request('GET', cloudFileUrl(cfg.url), authHeaders(cfg, {
    'Cache-Control': 'no-cache',
  }), '');
  if (res.status === 404) return null;
  if (res.status !== 200) throw statusError(res.status, '下载云端快照');
  return res.body;
}

async function putRemoteSnapshot(cfg, text) {
  await ensureDir(cfg);
  const headers = authHeaders(cfg, { 'Content-Type': 'application/json; charset=utf-8' });
  let res = await request('PUT', cloudFileUrl(cfg.url), headers, text);
  if (res.status === 409) {
    // 极小概率目录刚被并发删除，重新建目录后重试一次
    await ensureDir(cfg);
    res = await request('PUT', cloudFileUrl(cfg.url), headers, text);
  }
  if (!(res.status === 200 || res.status === 201 || res.status === 204)) {
    throw statusError(res.status, '上传云端快照');
  }
}

/**
 * 云端完整同步：下载云端快照 → 合并（含同家族过期题库升级与新增题库）→ 上传合并后的最新快照。
 * 返回 { summary, remoteExisted, uploadedBytes, downloadedBytes }；summary 为 null 表示云端原本无数据。
 */
export async function cloudSync(input, hooks = {}) {
  const cfg = input ? normalizeCloudConfig(input) : normalizeCloudConfig(loadCloudConfig());
  const onStatus = typeof hooks.onStatus === 'function' ? hooks.onStatus : () => {};
  onStatus('正在下载云端快照…');
  const remoteText = await getRemoteSnapshot(cfg);
  let summary = null;
  let downloadedBytes = 0;
  if (remoteText != null && remoteText.trim()) {
    const remoteSnap = parseSnapshot(remoteText); // 先校验，避免云端内容损坏时误上传覆盖
    downloadedBytes = new TextEncoder().encode(remoteText).length;
    onStatus('正在合并云端题库与进度…');
    summary = await mergeSnapshot(remoteSnap); // 复用已解析对象，少解析一次大 JSON
  }
  onStatus('正在上传最新题库与进度到云端…');
  const latest = await exportSnapshotText();
  try {
    await putRemoteSnapshot(cfg, latest);
  } catch (err) {
    err.summary = summary;
    err.remoteMerged = !!summary;
    throw err;
  }
  return {
    summary,
    remoteExisted: remoteText != null,
    downloadedBytes,
    uploadedBytes: new TextEncoder().encode(latest).length,
  };
}

// 供统一 SyncTransport 注册表使用（同步页另外使用 cloudSync 完成拉取→合并→上传闭环）
const cloudTransport = {
  id: 'cloud',
  title: '云端同步（WebDAV）',
  isAvailable: () => isCloudAvailable() && isCloudConfigured(),
  async publish(snapshotText) {
    const cfg = normalizeCloudConfig(loadCloudConfig());
    await putRemoteSnapshot(cfg, snapshotText);
    return { ok: true };
  },
  async discover() {
    const cfg = normalizeCloudConfig(loadCloudConfig());
    return [{ id: 'webdav', name: '云端同步快照', detail: cfg.url }];
  },
  async pull(peer) {
    const cfg = normalizeCloudConfig(loadCloudConfig());
    const text = await getRemoteSnapshot(cfg);
    if (text == null) throw new Error('云端还没有可拉取的同步数据');
    return text;
  },
  stop() {},
};

registerSyncTransport('cloud', () => cloudTransport);

export { cloudTransport };
