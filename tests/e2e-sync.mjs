// 局域网同步端到端测试：模拟两台设备（各自独立 IndexedDB + 模拟 TilianNative 桥）
// 设备 A 导入示例题库并做题 → 分享（分块写入模拟共享文件）→ 取回快照文本
// 设备 B 导入同一份示例题库（独立 bankId）并做错一题 → 查找设备 → 拉取 → 合并
// 运行：先启动本地服务（python -m http.server 5173），再 node tests/e2e-sync.mjs
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/index.html';

function mockNative(deviceName) {
  return `(() => {
    window.__syncMock = { shareB64: '', shareChunks: [], serverInfo: null, peers: [], pulls: [], clears: 0, stops: 0 };
    window.TilianNative = {
      isSystemDark: () => false,
      setTheme: () => {},
      getDeviceName: () => ${JSON.stringify(deviceName)},
      syncBeginShare: () => { window.__syncMock.shareB64 = ''; window.__syncMock.shareChunks = []; return true; },
      syncWriteShareChunk: (b64) => { window.__syncMock.shareChunks.push(b64); window.__syncMock.shareB64 += b64; return true; },
      syncStartServer: () => {
        window.__syncMock.serverInfo = { ok: true, port: 8790, name: ${JSON.stringify(deviceName)}, ips: ['192.168.1.23'], token: 'A1B2C3D4', discoverable: true };
        return JSON.stringify(window.__syncMock.serverInfo);
      },
      syncDiscover: () => JSON.stringify(window.__syncMock.peers),
      syncDiscoverStart: () => { window.__syncMock.discoverStarted = (window.__syncMock.discoverStarted || 0) + 1; return JSON.stringify({ ok: true }); },
      syncDiscoverResult: () => JSON.stringify(window.__syncMock.peers),
      syncPull: (ip, port, token) => { window.__syncMock.pulls.push({ ip, port, token }); return JSON.stringify({ ok: true, bytes: 123 }); },
      syncClearIncoming: () => { window.__syncMock.clears += 1; },
      syncStop: () => { window.__syncMock.stops += 1; },
      cloudRequest: async () => JSON.stringify({ ok: true, status: 200, body: '{}' }),
    };
  })();`;
}

async function importSample(page) {
  await page.click('button[data-act="sample"]');
  await page.waitForSelector('.modal-title:has-text("导入预览")');
  await page.click('.modal [data-act="confirm"]');
  await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 10000 });
  await page.waitForSelector('.hero-stat b:has-text("32")');
}

async function main() {
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
  }
  const errors = [];
  try {
    // ---------- 设备 A：导入题库 + 做题，然后分享 ----------
    const ctxA = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
    await ctxA.addInitScript(mockNative('旧平板 A'));
    const pageA = await ctxA.newPage();
    pageA.on('pageerror', (e) => errors.push('A pageerror: ' + e.message));
    pageA.on('console', (m) => { if (m.type() === 'error') errors.push('A console: ' + m.text()); });

    await pageA.goto(BASE);
    await pageA.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });
    await importSample(pageA);

    // 第 1 题答对 → 自动到第 2 题；第 2 题答错 → 进错题本
    await pageA.click('.quick-item[data-act="seq"]');
    await pageA.waitForURL(/#\/practice/);
    await pageA.waitForSelector('.qcard');
    await pageA.click('.opt[data-opt="A"]');
    await pageA.click('[data-act="submit"]');
    await pageA.waitForFunction(
      () => (document.querySelector('.focus-title')?.innerText || '').includes('2 / 32'),
      null, { timeout: 5000 });
    await pageA.click('.opt[data-opt="B"]');
    await pageA.click('[data-act="submit"]');
    await pageA.waitForSelector('.res-banner.res-bad');
    await pageA.click('[data-act="exit"]');
    await pageA.waitForURL(/#\/bank\//);
    console.log('[ok] 设备 A：导入 32 题并产生 1 条错题');

    // 首页页脚「同步」入口 → 同步页
    await pageA.goto(BASE + '#/home');
    await pageA.waitForSelector('.home-foot a[href="#/sync"]');
    await pageA.click('.home-foot a[href="#/sync"]');
    await pageA.waitForURL(/#\/sync/);
    await pageA.waitForSelector('.sync-card');
    const pageTextA = await pageA.locator('.sync-wrap').innerText();
    assert.ok(pageTextA.includes('云同步'), '同步页应提示云同步接口已预留');
    assert.ok((await pageA.locator('.sync-warn').count()) === 0, '模拟原生桥存在时不应提示不可用');

    await pageA.click('[data-act="share"]');
    await pageA.waitForSelector('.sync-share-box');
    const addrText = await pageA.locator('.sync-addr').innerText();
    assert.ok(addrText.includes('http://192.168.1.23:8790'), '应显示局域网地址：' + addrText);
    const tokenText = await pageA.locator('.sync-token').innerText();
    assert.ok(tokenText.includes('A1B2C3D4'), '应显示本次分享的配对码：' + tokenText);

    const b64Chunks = await pageA.evaluate(() => window.__syncMock.shareChunks);
    assert.ok(b64Chunks.length >= 1, '应将快照分块写入模拟共享文件');
    const snapshotText = Buffer.from(b64Chunks.join(''), 'base64').toString('utf8');
    const snapshot = JSON.parse(snapshotText);
    assert.equal(snapshot.app, 'tilian');
    assert.equal(snapshot.version, 1);
    assert.equal(snapshot.device, '旧平板 A');
    assert.equal(snapshot.data.questions.length, 32);
    assert.equal(snapshot.data.wrong.length, 1);
    assert.ok(snapshot.data.attempts.length >= 2);
    const bankIdA = snapshot.data.banks[0].id;
    console.log('[ok] 设备 A：分享快照（' + Buffer.byteLength(snapshotText, 'utf8') + ' 字节，' + b64Chunks.length + ' 块）');

    // ---------- 设备 B：独立导入同一份题库并做错一题，然后查找并接收 ----------
    const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
    await ctxB.addInitScript(mockNative('新平板 B'));
    const pageB = await ctxB.newPage();
    pageB.on('pageerror', (e) => errors.push('B pageerror: ' + e.message));
    pageB.on('console', (m) => { if (m.type() === 'error') errors.push('B console: ' + m.text()); });

    await pageB.goto(BASE);
    await pageB.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });
    await importSample(pageB);
    const bankIdB = await pageB.evaluate(() => window.__tilian.state.banks[0].id);
    assert.notEqual(bankIdB, bankIdA, '两台设备各自导入应有不同 bankId');

    await pageB.click('.quick-item[data-act="seq"]');
    await pageB.waitForURL(/#\/practice/);
    await pageB.waitForSelector('.qcard');
    await pageB.click('.opt[data-opt="B"]');
    await pageB.click('[data-act="submit"]');
    await pageB.waitForSelector('.res-banner.res-bad');
    await pageB.click('[data-act="exit"]');
    await pageB.waitForURL(/#\/bank\//);
    console.log('[ok] 设备 B：独立导入同一份题库并产生 1 条错题');

    // 模拟原生桥返回设备 A；/__sync/incoming.snapshot 由拦截返回 A 的快照
    await pageB.evaluate(() => {
      window.__syncMock.peers = [{ name: '旧平板 A', ip: '192.168.1.23', port: 8790, token: 'A1B2C3D4' }];
    });
    let pulled = 0;
    await pageB.route('**/__sync/incoming.snapshot*', (route) => {
      pulled++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: snapshotText });
    });

    await pageB.goto(BASE + '#/home');
    await pageB.click('.home-foot a[href="#/sync"]');
    await pageB.waitForURL(/#\/sync/);
    await pageB.waitForSelector('.sync-card');
    await pageB.click('[data-act="find"]');
    await pageB.waitForSelector('.peer-item');
    const peerText = await pageB.locator('.peer-item').innerText();
    assert.ok(peerText.includes('旧平板 A'), '应列出发现的设备：' + peerText);
    assert.ok(peerText.includes('192.168.1.23:8790'));

    await pageB.click('.peer-item');
    await pageB.waitForSelector('[data-role="sync-result"]', { timeout: 10000 });
    assert.equal(pulled, 1, '应只拉取一次');
    const pullMock = await pageB.evaluate(() => window.__syncMock);
    assert.deepEqual(pullMock.pulls, [{ ip: '192.168.1.23', port: 8790, token: 'A1B2C3D4' }], '拉取时应把配对码传给原生接口');
    assert.equal(pullMock.clears, 1, '读取合并后应清理接收临时文件');
    const resultText = await pageB.locator('[data-role="sync-result"]').innerText();
    assert.ok(resultText.includes('同步完成'));
    assert.ok(resultText.includes('匹配题库 1 个'), '同内容题库应匹配而不是重复：' + resultText);
    assert.ok(resultText.includes('错题本：新增 1 条'), '应新增设备 A 的错题：' + resultText);

    // 合并结果：题库不重复、题目数仍是 32、错题 1+1=2、本机已有错题与 A 的错题都在
    const after = await pageB.evaluate(() => ({
      bankIds: window.__tilian.state.banks.map((b) => b.id),
      questions: window.__tilian.state.questions.length,
      wrong: Array.from(window.__tilian.state.wrong.keys()),
      wrongRecords: Array.from(window.__tilian.state.wrong.values()),
      attempts: window.__tilian.state.questions.length ? undefined : undefined,
      transports: null,
    }));
    assert.deepEqual(after.bankIds, [bankIdB], '应保留本机 bankId，不新增重复题库');
    assert.equal(after.questions, 32);
    assert.equal(after.wrong.length, 2, '两台设备各错一题，合并后应有 2 条错题');
    for (const qid of after.wrong) {
      assert.ok(qid.startsWith(bankIdB + '-'), '合并后的错题应指向本机题目：' + qid);
    }
    const attemptCount = await pageB.evaluate(async () => {
      const { idb } = await import('/assets/js/db.js');
      const all = await idb.getAll('attempts');
      const qids = new Set(window.__tilian.state.qById.keys());
      return { total: all.length, bad: all.filter((a) => !qids.has(a.questionId)).length };
    });
    assert.ok(attemptCount.total >= 3, '两台设备的作答记录应合并：' + JSON.stringify(attemptCount));
    assert.equal(attemptCount.bad, 0, '作答记录的题目都应映射到本机题目');

    // 手动连接：搜不到设备时输入「地址 + 配对码」也能拉取（配对码会自动转大写）
    await pageB.fill('[data-role="manual-addr"]', '192.168.1.23:8790');
    await pageB.fill('[data-role="manual-code"]', 'a1b2c3d4');
    await pageB.click('[data-act="manualPull"]');
    await pageB.waitForFunction(() => window.__syncMock.pulls.length === 2, null, { timeout: 10000 });
    const manualPull = await pageB.evaluate(() => window.__syncMock.pulls[1]);
    assert.deepEqual(manualPull, { ip: '192.168.1.23', port: 8790, token: 'A1B2C3D4' }, '手动连接应解析地址并把配对码转大写后传给原生');
    await pageB.waitForFunction(
      () => (document.querySelector('[data-role="sync-result"]')?.innerText || '').includes('错题本：新增 0 条，更新 0 条'),
      null, { timeout: 5000 });
    const secondResult = await pageB.locator('[data-role="sync-result"]').innerText();
    assert.ok(secondResult.includes('错题本：新增 0 条，更新 0 条'), '重复合并不应再计入错题更新：' + secondResult);
    assert.equal(pulled, 2, '手动连接应再拉取一次');
    console.log('[ok] 设备 B：手动输入地址 + 配对码连接成功，重复合并无新增');

    // 云同步接口预留：SyncTransport 注册表含 lan，可按同一接口注册 cloud
    const transports = await pageB.evaluate(async () => {
      const m = await import('/assets/js/sync.js');
      return { ids: m.listSyncTransports(), hasLanApi: !!(m.getSyncTransport('lan') && m.getSyncTransport('lan').publish) };
    });
    assert.ok(transports.ids.includes('lan'));
    assert.equal(transports.hasLanApi, true);
    const syncTextB = await pageB.locator('.sync-wrap').innerText();
    assert.ok(syncTextB.includes('云同步'), '同步页应提示云同步接口预留');

    // 返回首页后统计已刷新
    await pageB.click('.focus-head [data-back]');
    await pageB.waitForURL(/#\/home/);
    await pageB.waitForSelector('.hero-stats');
    const homeText = await pageB.locator('.hero-stats').innerText();
    assert.ok(homeText.includes('32'), '首页题数仍为 32：' + homeText);

    // 新设备的练习断点：A 答了 2 题（到第 2 题），B 只答了 1 题 → 合并后应采用 A 的进度
    const psB = await pageB.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('tilian-practice-session') || 'null');
      return s && { idx: s.idx, done: s.done, answers: Object.keys(s.answers || {}).length };
    });
    assert.ok(psB && psB.done === false, '合并后应有进行中的练习会话');
    assert.equal(psB.idx, 1, '应采用设备 A 的进度（停在第 2 题）');
    assert.ok(psB.answers >= 2, '设备 A 的作答应保留在会话里');
    const continueCard = await pageB.locator('.continue-card').innerText();
    assert.ok(continueCard.includes('进度 2 / 32 题'), '首页应显示继续卡片：' + continueCard);

    // 点首页快捷「顺序练习」也要接着断点继续，而不是从第 1 题重来
    await pageB.click('.quick-item[data-act="seq"]');
    await pageB.waitForURL(/#\/practice/);
    await pageB.waitForSelector('.qcard');
    const headB = await pageB.locator('.focus-title').innerText();
    assert.ok(headB.includes('2 / 32'), '首页「顺序练习」应续做同步来的进度：' + headB);
    console.log('[ok] 设备 B：拉取并合并成功（题库不重复、错题/作答合并、练习断点续做、云同步接口已预留）');

    assert.deepEqual(errors, [], '页面不应有控制台错误：' + errors.join('\n'));
    console.log('e2e-sync 全部通过');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});