// 同步刷题进度：同一 Wi-Fi 局域网互传（云同步接口已在 sync.js 预留，后续接入只需注册通道）
import { getSyncTransport, exportSnapshotText, mergeSnapshot, summarize } from '../sync.js';
import '../sync-lan.js'; // 注册局域网通道（SyncTransport id='lan'）
import { icon, toast } from '../ui.js';
import { escapeHtml } from '../util.js';

function errMsg(err) {
  return (err && err.message) ? err.message : String(err);
}

export function mount(el, ctx) {
  const lan = getSyncTransport('lan');
  const available = !!(lan && lan.isAvailable());

  let busy = false;
  let sharing = false;
  let shareInfo = null;
  let shareStatus = '';
  let findStatus = '';
  let peers = [];
  let resultHtml = '';

  function summaryHtml(s) {
    return `
      <div class="sync-result" data-role="sync-result">
        <div class="sync-result-title">${icon('check')} 同步完成</div>
        <div class="sync-result-text">${escapeHtml(summarize(s))}</div>
        <ul class="sync-result-list">
          <li>题库：匹配 ${s.banksMatched} 个，新增 ${s.banksAdded} 个（题目 +${s.questionsAdded}）</li>
          <li>错题本：新增 ${s.wrongAdded} 条，合并更新 ${s.wrongUpdated} 条</li>
          <li>笔记：新增 ${s.notesAdded} 条，更新 ${s.notesUpdated} 条</li>
          <li>作答记录：新增 ${s.attemptsAdded} 条</li>
          <li>考试记录：新增 ${s.examsAdded} 份</li>
          <li>进行中的练习 / 考试：${(s.sessionPractice || s.sessionExam) ? '已同步' : '无变化（保留本机进度）'}</li>
        </ul>
        <div class="sync-hint">本机数据已更新，返回首页即可看到最新统计。</div>
      </div>`;
  }

  function render() {
    const shareBox = sharing && shareInfo
      ? `<div class="sync-share-box">
          <div class="sync-status">${icon('wifi')} 正在分享（保持本页打开，等待另一台设备来拉取）</div>
          <div class="sync-addr">${(shareInfo.ips && shareInfo.ips.length ? shareInfo.ips : ['未知 IP']).map((ip) => `<code>http://${escapeHtml(ip)}:${shareInfo.port}</code>`).join('')}</div>
          <div class="sync-hint">设备：${escapeHtml(shareInfo.name || '本机')} · 另一台设备在下面点「查找局域网设备」即可自动发现。</div>
          <button class="btn btn-outline btn-block" type="button" data-act="stopShare">停止分享</button>
        </div>`
      : `<button class="btn btn-primary btn-block" type="button" data-act="share" ${(!available || busy) ? 'disabled' : ''}>${icon('wifi')}分享本机进度</button>`;

    const peersHtml = peers.length
      ? `<div class="peer-list">${peers.map((p, i) => `
          <button class="peer-item" type="button" data-act="pull" data-idx="${i}" ${busy ? 'disabled' : ''}>
            <span class="peer-ic">${icon('device')}</span>
            <span class="peer-main"><b>${escapeHtml(p.name)}</b><small>${escapeHtml(p.ip)}:${p.port}</small></span>
            ${icon('right')}
          </button>`).join('')}</div>`
      : '';

    el.innerHTML = `
      <div class="focus-head">
        <div class="focus-row">
          <button class="icon-btn" type="button" data-back="#/home" aria-label="返回">${icon('back')}</button>
          <div class="focus-title">同步刷题进度</div>
        </div>
      </div>
      <div class="sync-wrap">
        <div class="card sync-intro">
          <p>两台设备连在<b>同一个 Wi-Fi</b> 下，都打开题炼：先在旧设备点<b>「分享本机进度」</b>，再在新设备点<b>「查找局域网设备」</b>并点一下设备名，就能把题库、错题本、笔记和练习 / 考试进度合并过来（不会删除本机已有数据）。数据只在两台设备间直传，不上传外网。</p>
          ${!available ? `<p class="sync-warn">${icon('info')} 当前不在安卓 App 内（浏览器版暂不支持局域网互传），请在手机 / 平板的题炼 App 里使用。</p>` : ''}
        </div>

        <div class="card sync-card">
          <h3>① 分享本机进度</h3>
          <div class="sync-desc">把这台设备的全部题库与刷题进度共享到局域网，等待另一台设备来拉取。</div>
          ${shareBox}
          ${shareStatus ? `<div class="sync-hint" data-role="share-progress">${escapeHtml(shareStatus)}</div>` : ''}
        </div>

        <div class="card sync-card">
          <h3>② 接收另一台设备的进度并合并</h3>
          <div class="sync-desc">查找同一 Wi-Fi 下正在分享的设备，点一下即可拉取并合并。</div>
          <button class="btn btn-outline btn-block" type="button" data-act="find" ${(!available || busy) ? 'disabled' : ''}>${icon('search')}查找局域网设备</button>
          ${findStatus ? `<div class="sync-hint">${escapeHtml(findStatus)}</div>` : ''}
          ${peersHtml}
          ${resultHtml}
        </div>

        <div class="sync-cloud-note">${icon('cloud')} 云同步（WebDAV 等）接口已预留，后续版本可接入。</div>
      </div>`;

    if (!resultHtml && !sharing) resultHtml = '';
  }

  async function doShare() {
    if (!lan || busy) return;
    busy = true;
    sharing = false;
    shareInfo = null;
    shareStatus = '正在整理本机数据…';
    render();
    try {
      const text = await exportSnapshotText();
      shareStatus = '正在准备共享数据…';
      render();
      const info = await lan.publish(text, {
        onProgress: (loaded, total) => {
          const pct = Math.min(99, Math.round((loaded / total) * 100));
          const node = el.querySelector('[data-role="share-progress"]');
          if (node) node.textContent = `正在准备共享数据… ${pct}%`;
        },
      });
      shareInfo = info;
      sharing = true;
      shareStatus = '';
      busy = false;
      render();
      toast('已开始分享，等待另一台设备来拉取', 'ok');
    } catch (err) {
      busy = false;
      shareStatus = '';
      render();
      toast('分享失败：' + errMsg(err), 'bad');
    }
  }

  async function doFind() {
    if (!lan || busy) return;
    busy = true;
    peers = [];
    resultHtml = '';
    findStatus = '正在查找同一 Wi-Fi 下的设备…';
    render();
    try {
      peers = await lan.discover();
      findStatus = peers.length
        ? `找到 ${peers.length} 台设备，点一下开始接收并合并：`
        : '没有找到设备：请确认两台设备连的是同一个 Wi-Fi，且另一台已经点了「分享本机进度」并停留在同步页（有些校园网 / 公共 Wi-Fi 开了「AP 隔离」，会互相看不到）。';
      busy = false;
      render();
    } catch (err) {
      busy = false;
      findStatus = '';
      render();
      toast('查找失败：' + errMsg(err), 'bad');
    }
  }

  async function doPull(idx) {
    const peer = peers[idx];
    if (!lan || !peer || busy) return;
    busy = true;
    resultHtml = '';
    findStatus = `正在从「${peer.name}」接收数据并合并…`;
    render();
    try {
      const text = await lan.pull(peer);
      const summary = await mergeSnapshot(text);
      resultHtml = summaryHtml(summary);
      findStatus = '';
      busy = false;
      render();
      toast('同步完成', 'ok');
    } catch (err) {
      busy = false;
      findStatus = '';
      render();
      toast('接收失败：' + errMsg(err), 'bad');
    }
  }

  const onClick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    if (act === 'share') {
      await doShare();
    } else if (act === 'stopShare') {
      if (lan) lan.stop();
      sharing = false;
      shareInfo = null;
      shareStatus = '';
      render();
    } else if (act === 'find') {
      await doFind();
    } else if (act === 'pull') {
      await doPull(Number(btn.getAttribute('data-idx')));
    }
  };

  el.addEventListener('click', onClick);
  render();

  return () => {
    el.removeEventListener('click', onClick);
    if (lan) lan.stop();
  };
}