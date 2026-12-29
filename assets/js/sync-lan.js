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
    if (b.syncBeginShare() === false) throw new Error('无法写入共享数据');
    const bytes = new TextEncoder().encode(snapshotText);
    const CHUNK = 192 * 1024; // 原始字节：base64 后约 256KB，避免 JS 桥单次传输过大
    for (let off = 0; off < bytes.length; off += CHUNK) {
      const b64 = bytesToBase64(bytes.subarray(off, off + CHUNK));
      const ok = b.syncWriteShareChunk(b64);
      if (ok === false) throw new Error('写入共享数据失败（存储空间不足？）');
      if (typeof hooks.onProgress === 'function') {
        hooks.onProgress(Math.min(off + CHUNK, bytes.length), bytes.length);
      }
      // 让出主线程，避免大题库时界面卡住
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const res = parseJsonSafe(b.syncStartServer());
    if (!res || !res.ok) throw new Error((res && res.error) || '启动局域网服务失败');
    this.shareInfo = res;
    return res;
  },

  /** 作为接收方：UDP 广播发现同一 Wi-Fi 下正在分享的设备 */
  async discover() {
    const b = bridge();
    if (!b) throw new Error('局域网互传需要在安卓 App 内使用');
    const list = parseJsonSafe(b.syncDiscover());
    if (!Array.isArray(list)) throw new Error((list && list.error) || '查找设备失败');
    return list.map((p) => ({
      id: `${p.ip}:${p.port}`,
      name: p.name || p.ip,
      ip: p.ip,
      port: p.port,
    }));
  },

  /**
   * 作为接收方：让原生侧下载对端快照到应用私有文件（incoming.snapshot），
   * 再通过 WebViewAssetLoader 映射的 /__sync/incoming.snapshot 同源读取（避免大文件过 JS 桥）。
   */
  async pull(peer) {
    const b = bridge();
    if (!b) throw new Error('局域网互传需要在安卓 App 内使用');
    const res = parseJsonSafe(b.syncPull(peer.ip, peer.port));
    if (!res || !res.ok) throw new Error((res && res.error) || '拉取失败');
    const resp = await fetch(`/__sync/incoming.snapshot?t=${Date.now()}`, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`读取同步数据失败（${resp.status}）`);
    return await resp.text();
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