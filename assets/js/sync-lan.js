// 局域网同步通道：同一 Wi-Fi 下两台设备直传（依赖安卓壳 MainActivity 里的 TilianNative 同步桥）。
// 注册为 SyncTransport id='lan'；云同步可按 sync.js 顶部注释实现同一接口后注册，不动本文件与同步页。
import { registerSyncTransport } from './sync.js';

function bridge() {
  if (typeof window === 'undefined') return null;
  const b = window.TilianNative;
  if (!b || typeof b.syncBeginShare !== 'function' || typeof b.syncStartServer !== 'function'
    || typeof b.syncDiscover !== 'function' || typeof b.syncPull !== 'function') return null;
  return b;
}

function bytesToBase64(bytes) {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function parseJsonSafe(text) {
  try { return JSON.parse(text || 'null'); } catch (err) { return null; }
}

const lanTransport = {
  id: 'lan',
  title: '同一 Wi-Fi 局域网互传',
  shareInfo: null,

  isAvailable() {
    return !!bridge();
  },

  /**
   * 作为发送方：把本机快照按 256KB 分块经原生桥写入共享文件，再启动本机 HTTP 服务（随机端口）
   * 与 UDP 发现应答；返回 { ok, port, name, ips }。另一台设备 discover() 后即可 pull()。
   */
  async publish(snapshotText, hooks = {}) {
    const b = bridge();
    if (!b) throw new Error('局域网互传需要在安卓 App 内使用');
    // 先停掉上一轮分享服务，避免写入新快照期间旧服务读到被截断的文件
    if (typeof b.syncStop === 'function') {
      try { b.syncStop(); } catch (err) { /* ignore */ }
    }
    if (b.syncBeginShare() === false) throw new Error('无法写入共享数据');
    const bytes = new TextEncoder().encode(snapshotText);
    const CHUNK = 512 * 1024; // 原始字节：base64 后约 683KB，减少过半 JS 桥往返与文件同步次数
    let chunkIdx = 0;
    for (let off = 0; off < bytes.length; off += CHUNK) {
      const b64 = bytesToBase64(bytes.subarray(off, off + CHUNK));
      const ok = b.syncWriteShareChunk(b64);
      if (ok === false) throw new Error('写入共享数据失败（存储空间不足？）');
      if (typeof hooks.onProgress === 'function') {
        hooks.onProgress(Math.min(off + CHUNK, bytes.length), bytes.length);
      }
      chunkIdx += 1;
      // 每两块让出一次主线程，兼顾大数据量写入速度与界面响应
      if (off + CHUNK < bytes.length && chunkIdx % 2 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    const res = parseJsonSafe(b.syncStartServer());
    if (!res || !res.ok) throw new Error((res && res.error) || '启动局域网服务失败');
    this.shareInfo = res;
    return res;
  },

  /** 作为接收方：UDP 广播发现同一 Wi-Fi 下正在分享的设备（含本次分享的配对码） */
  async discover() {
    const b = bridge();
    if (!b) throw new Error('局域网互传需要在安卓 App 内使用');
    let raw = null;
    if (typeof b.syncDiscoverStart === 'function' && typeof b.syncDiscoverResult === 'function') {
      // 优先使用异步发现：原生后台线程收 UDP 回复，网页不卡住，收到第一台后约 180ms 返回
      const started = parseJsonSafe(await b.syncDiscoverStart());
      if (!started || !started.ok) throw new Error((started && started.error) || '查找设备失败');
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        raw = b.syncDiscoverResult();
        if (raw != null) break;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      if (raw == null) throw new Error('查找设备超时，请重试或手动输入地址');
    } else {
      raw = b.syncDiscover();
    }
    const list = parseJsonSafe(raw);
    if (!Array.isArray(list)) throw new Error((list && list.error) || '查找设备失败');
    return list.filter((p) => p && p.ip && p.port && p.token).map((p) => ({
      id: `${p.ip}:${p.port}`,
      name: p.name || p.ip,
      ip: p.ip,
      port: p.port,
      token: p.token,
    }));
  },

  /**
   * 作为接收方：让原生侧携带配对码下载对端快照到应用私有文件（incoming.snapshot），
   * 再通过 WebViewAssetLoader 映射的 /__sync/incoming.snapshot 同源读取（避免大文件过 JS 桥）。
   */
  async pull(peer) {
    const b = bridge();
    if (!b) throw new Error('局域网互传需要在安卓 App 内使用');
    const res = parseJsonSafe(b.syncPull(peer.ip, peer.port, peer.token || ''));
    if (!res || !res.ok) throw new Error((res && res.error) || '拉取失败');
    const resp = await fetch(`/__sync/incoming.snapshot?t=${Date.now()}`, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`读取同步数据失败（${resp.status}）`);
    const text = await resp.text();
    if (typeof b.syncClearIncoming === 'function') {
      try { b.syncClearIncoming(); } catch (err) { /* ignore */ }
    }
    return text;
  },

  stop() {
    const b = bridge();
    if (b && typeof b.syncStop === 'function') {
      try { b.syncStop(); } catch (err) { /* ignore */ }
    }
    this.shareInfo = null;
  },
};

registerSyncTransport('lan', () => lanTransport);

export { lanTransport };