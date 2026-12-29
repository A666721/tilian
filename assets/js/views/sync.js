// 同步刷题进度：云端同步（WebDAV / 坚果云）+ 同一 Wi-Fi 局域网互传
import { getSyncTransport, exportSnapshotText, mergeSnapshot, summarize } from '../sync.js';
import '../sync-lan.js'; // 注册局域网通道（SyncTransport id='lan'）
import {
  loadCloudConfig, saveCloudConfig, normalizeCloudConfig, cloudSync, testCloudConnection,
  isCloudAvailable, DEFAULT_CLOUD_URL,
} from '../sync-cloud.js';
import {
  startAutoSync, stopAutoSync, isAutoSyncEnabled, setAutoSyncEnabled,
  getAutoSyncState, onAutoSyncChange,
} from '../sync-auto.js';
import { icon, toast } from '../ui.js';
import { escapeHtml } from '../util.js';

function errMsg(err) {
  return (err && err.message) ? err.message : String(err);
}

/** 解析手动输入的地址：192.168.1.23:8790（兼容带 http:// 前缀，只接受 IPv4） */
function parseManualAddress(raw) {
  const text = String(raw || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const m = text.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
  if (!m) return null;
  if (m[1].split('.').some((part) => Number(part) > 255)) return null;
  const port = Number(m[2]);
  if (!(port >= 1 && port <= 65535)) return null;
  return { ip: m[1], port };
}

export function mount(el, ctx) {
  const lan = getSyncTransport('lan');
  const available = !!(lan && lan.isAvailable());
  const cloudAvailable = isCloudAvailable();

  let busy = false;
  let sharing = false;
  let shareInfo = null;
  let shareStatus = '';
  let findStatus = '';
  let peers = [];
  let resultHtml = '';
  let auto = getAutoSyncState();
  let autoError = '';
  let lastAutoSummary = null;
  let cloudDraft = loadCloudConfig();
  let cloudBusy = false;
  let cloudAction = '';
  let cloudStatus = '';
  let cloudError = '';
  let cloudResultHtml = '';
  let unmounted = false;

  function summaryHtml(s) {
    return `
      <div class="sync-result" data-role="sync-result">
        <div class="sync-result-title">${icon('check')} 同步完成</div>
        <div class="sync-result-text">${escapeHtml(summarize(s))}</div>
        <ul class="sync-result-list">
          <li>题库：匹配 ${s.banksMatched} 个，新增 ${s.banksAdded} 个（题目 +${s.questionsAdded}）${s.banksUpdated ? `，更新过期题库 ${s.banksUpdated} 个（${s.questionsUpdated} 题）` : ''}</li>
          <li>错题本：新增 ${s.wrongAdded} 条，更新 ${s.wrongUpdated} 条</li>
          <li>笔记：新增 ${s.notesAdded} 条，更新 ${s.notesUpdated} 条</li>
          <li>作答记录：新增 ${s.attemptsAdded} 条</li>
          <li>考试记录：新增 ${s.examsAdded} 份</li>
          <li>练习进度：${s.sessionPractice ? '已同步' : '无变化（保留本机）'}</li>
          <li>考试进度：${s.sessionExam ? '已同步' : '无变化（保留本机）'}</li>
        </ul>
        <div class="sync-hint">本机数据已更新，返回首页即可看到最新统计。</div>
      </div>`;
  }

  function render() {
    const ips = (shareInfo && shareInfo.ips && shareInfo.ips.length) ? shareInfo.ips : [];
    const tokenHtml = shareInfo && shareInfo.token
      ? `<div class="sync-token">配对码 <code>${escapeHtml(shareInfo.token)}</code></div>`
      : '';
    const noIpWarn = shareInfo && !ips.length
      ? `<div class="sync-warn">${icon('info')} 没有检测到局域网 IP，请先连接 Wi-Fi 再重新分享。</div>`
      : '';
    const discoverWarn = shareInfo && shareInfo.discoverable === false
      ? `<div class="sync-warn">${icon('info')} 自动发现端口（UDP 8799）不可用，另一台设备搜不到时请在接收页手动输入地址和配对码。</div>`
      : '';
    const shareBox = sharing && shareInfo
      ? `<div class="sync-share-box">
          <div class="sync-status">${icon('wifi')} 正在分享（保持本页打开，等待另一台设备来拉取）</div>
          <div class="sync-addr">${(ips.length ? ips : ['未知 IP']).map((ip) => `<code>http://${escapeHtml(ip)}:${shareInfo.port}</code>`).join('')}</div>
          ${tokenHtml}
          ${noIpWarn}${discoverWarn}
          <div class="sync-hint">设备：${escapeHtml(shareInfo.name || '本机')} · 另一台设备点「查找局域网设备」会自动发现；若搜不到（如校园网开了 AP 隔离），请把手动地址 <code>${escapeHtml((ips[0] || '本机IP') + ':' + shareInfo.port)}</code> 和配对码填到另一台设备的手动连接里。</div>
          <button class="btn btn-outline btn-block" type="button" data-act="stopShare">停止分享</button>
        </div>`
      : `<button class="btn btn-primary btn-block" type="button" data-act="share" ${(!available || busy || cloudBusy) ? 'disabled' : ''}>${icon('wifi')}分享本机进度</button>`;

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
          <p>两台设备连在<b>同一个 Wi-Fi</b> 下，都打开题炼：先在旧设备点<b>「分享本机进度」</b>，再在新设备点<b>「查找局域网设备」</b>并点一下设备名，就能把题库、错题本、笔记和练习 / 考试进度合并过来（不会删除本机已有数据）。局域网互传的数据只在两台设备间直传、不上传外网；需要跨网络同步时用下面的云端同步。</p>
          <p>合并只增不删：本机删掉的题目或记录，如果对端还留着，同步后会重新出现。两台设备都需要 1.2.5 或更新版本。</p>
          ${!available ? `<p class="sync-warn">${icon('info')} 当前不在安卓 App 内（浏览器版暂不支持局域网互传），请在手机 / 平板的题炼 App 里使用。</p>` : ''}
        </div>

        <div class="card sync-card" data-role="cloud-card">
          <h3>${icon('cloud')} 云端同步（WebDAV / 坚果云）</h3>
          <div class="sync-desc">手机和平板配置同一个 WebDAV 目录后，点「立即云同步」：先下载云端快照并合并到本机（同家族的旧题库自动更新、云端新增题库加入，保留本机错题/笔记/进度），再把合并后的最新题库和进度上传回云端。账号和应用密码只保存在本机。</div>
          <input class="sync-input" type="url" inputmode="url" autocomplete="off" data-role="cloud-url" value="${escapeHtml(cloudDraft.url || '')}" placeholder="${escapeHtml(DEFAULT_CLOUD_URL)}" ${cloudBusy ? 'disabled' : ''}>
          <input class="sync-input" type="email" inputmode="email" autocomplete="username" data-role="cloud-username" value="${escapeHtml(cloudDraft.username || '')}" placeholder="WebDAV 账号（坚果云为注册邮箱）" ${cloudBusy ? 'disabled' : ''}>
          <input class="sync-input" type="password" autocomplete="current-password" data-role="cloud-password" value="${escapeHtml(cloudDraft.password || '')}" placeholder="应用密码（不是登录密码）" ${cloudBusy ? 'disabled' : ''}>
          <div class="sync-hint">坚果云目录默认 <code>https://dav.jianguoyun.com/dav/tilian/</code>；密码填坚果云「账户信息 → 安全选项 → 添加应用密码」生成的应用密码。首次使用会自动创建目录。</div>
          ${!cloudAvailable ? `<div class="sync-warn">${icon('info')} 云同步需要在题炼安卓 App 内使用（浏览器版不支持原生 HTTPS 请求）。</div>` : ''}
          <button class="btn btn-outline btn-block" type="button" data-act="cloudTest" ${(!cloudAvailable || cloudBusy || busy) ? 'disabled' : ''}>${cloudAction === 'test' ? '正在测试连接…' : '保存并测试连接'}</button>
          <button class="btn btn-primary btn-block" type="button" data-act="cloudSync" ${(!cloudAvailable || cloudBusy || busy) ? 'disabled' : ''}>${cloudAction === 'sync' ? '正在云同步…' : '立即云同步（拉取 + 合并 + 上传）'}</button>
          ${cloudBusy && cloudStatus ? `<div class="sync-hint" data-role="cloud-status">${escapeHtml(cloudStatus)}</div>` : ''}
          ${(!cloudBusy && cloudStatus) ? `<div class="sync-hint" data-role="cloud-status">${icon('check')} ${escapeHtml(cloudStatus)}</div>` : ''}
          ${cloudError ? `<div class="sync-warn" data-role="cloud-error">${icon('info')} ${escapeHtml(cloudError)}</div>` : ''}
          ${cloudResultHtml}
        </div>

        <div class="card sync-card" data-role="auto-card">
          <h3>同 Wi-Fi 自动同步过期题库</h3>
          <div class="sync-desc">开启后本机会自动共享快照，并每 3 秒查找同一 Wi-Fi 下同样开启自动同步的设备：发现对方有更新版本的同一题库时，自动替换本机旧题库并保留错题、笔记和刷题进度；不会自动新增题库，也不会自动合并进度。离开本页后自动同步停止。</div>
          <button class="btn ${auto.enabled ? 'btn-outline' : 'btn-primary'} btn-block" type="button" data-act="toggleAuto" ${(!available || busy || cloudBusy) ? 'disabled' : ''}>${icon('sync')}${auto.enabled ? '关闭自动同步' : '开启自动同步'}</button>
          ${auto.running ? `<div class="sync-hint" data-role="auto-status">${icon('wifi')} 自动同步运行中：本机正在共享，每 3 秒查找同一 Wi-Fi 下的设备…</div>` : `<div class="sync-hint" data-role="auto-status">${auto.enabled ? '已开启自动同步，进入本页后会自动运行；需要两台设备都打开本页。' : '默认关闭；开启后两台设备都打开本页即可自动同步过期题库。'}</div>`}
          ${auto.lastSummary && auto.lastSummary.banksUpdated ? `<div class="sync-hint">${icon('check')} 上次自动更新：${escapeHtml(summarize(auto.lastSummary))}</div>` : ''}
          ${(auto.lastError || autoError) ? `<div class="sync-warn">${icon('info')} ${escapeHtml(autoError || auto.lastError)}</div>` : ''}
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
          <button class="btn btn-outline btn-block" type="button" data-act="find" ${(!available || busy || cloudBusy) ? 'disabled' : ''}>${icon('search')}查找局域网设备</button>
          ${findStatus ? `<div class="sync-hint">${escapeHtml(findStatus)}</div>` : ''}
          ${peersHtml}
          <div class="sync-manual">
            <div class="sync-hint">搜不到设备？让另一台设备停留在分享页，把地址和配对码填到这里：</div>
            <input class="sync-input" type="text" inputmode="decimal" autocomplete="off" data-role="manual-addr" placeholder="地址，如 192.168.1.23:8790" ${busy ? 'disabled' : ''}>
            <input class="sync-input sync-code" type="text" autocomplete="off" autocapitalize="characters" maxlength="16" data-role="manual-code" placeholder="8 位配对码" ${busy ? 'disabled' : ''}>
            <button class="btn btn-outline btn-block" type="button" data-act="manualPull" ${(!available || busy || cloudBusy) ? 'disabled' : ''}>手动连接并合并</button>
          </div>
          ${resultHtml}
        </div>

      </div>`;
  }

  async function doShare() {
    if (!lan || busy || auto.running) return;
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
        : '没有找到设备：请确认两台设备连的是同一个 Wi-Fi、都装了 1.2.5 或更新版本，且另一台已经点了「分享本机进度」并停留在同步页。也可以让另一台设备把地址和配对码告诉你，在下面手动连接。';
      busy = false;
      render();
    } catch (err) {
      busy = false;
      findStatus = '';
      render();
      toast('查找失败：' + errMsg(err), 'bad');
    }
  }

  async function pullPeer(peer) {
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

  async function doPull(idx) {
    await pullPeer(peers[idx]);
  }

  async function doManualPull() {
    if (!lan || busy) return;
    const addrInput = el.querySelector('[data-role="manual-addr"]');
    const codeInput = el.querySelector('[data-role="manual-code"]');
    const addr = parseManualAddress(addrInput ? addrInput.value : '');
    const token = String(codeInput ? codeInput.value : '').trim().toUpperCase().replace(/[^0-9A-F]/g, '');
    if (!addr) {
      toast('地址格式不对，请填写「IP:端口」，例如 192.168.1.23:8790', 'bad');
      return;
    }
    if (!/^[0-9A-F]{8}$/.test(token)) {
      toast('配对码是分享页上的 8 位字母数字，请核对后重填', 'bad');
      return;
    }
    await pullPeer({
      id: `${addr.ip}:${addr.port}`,
      name: `${addr.ip}:${addr.port}`,
      ip: addr.ip,
      port: addr.port,
      token,
    });
  }

  function readCloudDraft() {
    return { url: cloudDraft.url || '', username: cloudDraft.username || '', password: cloudDraft.password || '' };
  }

  function updateCloudStatus(text) {
    cloudStatus = text;
    const node = el.querySelector('[data-role="cloud-status"]');
    if (node) node.textContent = text;
  }

  async function doCloudTest() {
    if (cloudBusy || busy) return;
    cloudError = '';
    cloudStatus = '';
    cloudResultHtml = '';
    let cfg;
    try {
      cfg = normalizeCloudConfig(readCloudDraft());
    } catch (err) {
      cloudDraft = readCloudDraft();
      cloudError = errMsg(err);
      render();
      toast('云配置不正确：' + errMsg(err), 'bad');
      return;
    }
    cloudDraft = cfg;
    cloudBusy = true;
    cloudAction = 'test';
    cloudStatus = '正在连接云端目录…';
    render();
    try {
      await testCloudConnection(cfg);
      saveCloudConfig(cfg);
      cloudBusy = false;
      cloudAction = '';
      cloudStatus = '连接成功，云端目录可用';
      if (unmounted) return;
      render();
      toast('云端连接成功', 'ok');
    } catch (err) {
      cloudBusy = false;
      cloudAction = '';
      cloudStatus = '';
      cloudError = errMsg(err);
      if (unmounted) return;
      render();
      toast('云端连接失败：' + errMsg(err), 'bad');
    }
  }

  async function doCloudSync() {
    if (cloudBusy || busy) return;
    cloudError = '';
    cloudStatus = '正在准备云同步…';
    cloudResultHtml = '';
    let cfg;
    try {
      cfg = normalizeCloudConfig(readCloudDraft());
    } catch (err) {
      cloudDraft = readCloudDraft();
      cloudStatus = '';
      cloudError = errMsg(err);
      render();
      toast('云配置不正确：' + errMsg(err), 'bad');
      return;
    }
    cloudDraft = cfg;
    cloudBusy = true;
    cloudAction = 'sync';
    render();
    try {
      const res = await cloudSync(cfg, {
        onStatus: (msg) => {
          if (!unmounted && cloudBusy) updateCloudStatus(msg);
        },
      });
      try { saveCloudConfig(cfg); } catch (saveErr) { /* 上传成功但本机配置保存失败时仍展示同步结果 */ }
      cloudBusy = false;
      cloudAction = '';
      cloudStatus = '';
      let text;
      if (!res.remoteExisted) text = '云端原本没有数据，已首次上传本机全部题库和进度';
      else if (res.summary) text = summarize(res.summary);
      else text = '已从云端合并完成';
      cloudResultHtml = `<div class="sync-result" data-role="cloud-result">
        <div class="sync-result-title">${icon('check')} 云同步完成</div>
        <div class="sync-result-text">${escapeHtml(text)}</div>
        <div class="sync-hint">云端已保存最新快照（${Math.max(1, Math.round(res.uploadedBytes / 1024))} KB），另一台设备点「立即云同步」即可拿到最新版题库和进度。</div>
      </div>`;
      if (unmounted) return;
      render();
      toast('云同步完成', 'ok');
    } catch (err) {
      cloudBusy = false;
      cloudAction = '';
      cloudStatus = '';
      cloudError = errMsg(err);
      if (err && err.summary) {
        cloudResultHtml = `<div class="sync-result" data-role="cloud-result">
          <div class="sync-result-title">${icon('check')} 云端数据已合并到本机</div>
          <div class="sync-result-text">${escapeHtml(summarize(err.summary))}</div>
          <div class="sync-hint">但上传云端失败：${escapeHtml(errMsg(err))}</div>
        </div>`;
      }
      if (unmounted) return;
      render();
      toast('云同步失败：' + errMsg(err), 'bad');
    }
  }

  const onInput = (e) => {
    const t = e.target;
    if (!t || !t.closest('[data-role="cloud-card"]')) return;
    const role = t.getAttribute('data-role');
    if (role === 'cloud-url') cloudDraft.url = t.value;
    else if (role === 'cloud-username') cloudDraft.username = t.value;
    else if (role === 'cloud-password') cloudDraft.password = t.value;
  };
  el.addEventListener('input', onInput);
  el.addEventListener('change', onInput);

  const onClick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    if (act === 'cloudTest') {
      await doCloudTest();
    } else if (act === 'cloudSync') {
      await doCloudSync();
    } else if (act === 'share') {
      await doShare();
    } else if (act === 'stopShare') {
      if (auto.running || isAutoSyncEnabled()) {
        setAutoSyncEnabled(false);
        stopAutoSync();
      } else if (lan) lan.stop();
      sharing = false;
      shareInfo = null;
      shareStatus = '';
      auto = getAutoSyncState();
      render();
    } else if (act === 'toggleAuto') {
      autoError = '';
      if (auto.running || isAutoSyncEnabled()) {
        setAutoSyncEnabled(false);
        stopAutoSync();
        sharing = false;
        shareInfo = null;
        auto = getAutoSyncState();
        render();
        toast('已关闭自动同步', 'ok');
      } else {
        if (busy || cloudBusy) return;
        setAutoSyncEnabled(true);
        busy = true;
        render();
        try {
          const st = await startAutoSync();
          busy = false;
          auto = st;
          sharing = !!st.running;
          shareInfo = st.shareInfo || null;
          if (unmounted) return;
          render();
          toast('已开启同 Wi-Fi 自动同步', 'ok');
        } catch (err) {
          busy = false;
          setAutoSyncEnabled(false);
          stopAutoSync();
          autoError = errMsg(err);
          auto = getAutoSyncState();
          if (unmounted) return;
          render();
          toast('开启自动同步失败：' + errMsg(err), 'bad');
        }
      }
    } else if (act === 'find') {
      await doFind();
    } else if (act === 'pull') {
      await doPull(Number(btn.getAttribute('data-idx')));
    } else if (act === 'manualPull') {
      await doManualPull();
    }
  };

  el.addEventListener('click', onClick);
  const unsubscribeAuto = onAutoSyncChange((st) => {
    auto = st;
    if (st.running && st.shareInfo) {
      sharing = true;
      shareInfo = st.shareInfo;
    } else if (!st.running) {
      sharing = false;
      shareInfo = null;
    }
    if (st.lastSummary && st.lastSummary !== lastAutoSummary && st.lastSummary.banksUpdated) {
      lastAutoSummary = st.lastSummary;
      resultHtml = summaryHtml(st.lastSummary);
    }
    render();
  });
  render();

  if (isAutoSyncEnabled() && available) {
    startAutoSync().then((st) => {
      auto = st;
      sharing = !!st.running;
      shareInfo = st.shareInfo || null;
      render();
    }).catch((err) => {
      autoError = errMsg(err);
      auto = getAutoSyncState();
      render();
    });
  }

  return () => {
    unmounted = true;
    el.removeEventListener('click', onClick);
    el.removeEventListener('input', onInput);
    el.removeEventListener('change', onInput);
    unsubscribeAuto();
    if (auto.running || isAutoSyncEnabled()) {
      stopAutoSync();
    } else if (lan) {
      lan.stop();
    }
  };
}
