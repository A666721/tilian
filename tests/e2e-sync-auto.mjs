// 同 Wi-Fi 自动同步过期题库端到端测试（模拟设备 B 打开同步页开启自动同步 → 自动发现 A → 自动替换过期题库并保留本机错题）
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
        window.__syncMock.serverInfo = { ok: true, port: 8790, name: ${JSON.stringify(deviceName)}, ips: ['192.168.1.23'], token: 'B1B2C3D4', discoverable: true };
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

async function main() {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (err) { browser = await chromium.launch({ headless: true, channel: 'chrome' }); }
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  await ctx.addInitScript(mockNative('旧平板 B'));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto(BASE);
  await page.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });

  // B 导入旧版示例题库并做错第 1 题（产生本机错题）
  await page.click('.tabbar a[href="#/banks"]');
  await page.waitForSelector('button[data-act="sample"]');
  await page.click('button[data-act="sample"]');
  await page.waitForSelector('.modal-title:has-text("导入预览")');
  await page.click('.modal [data-act="confirm"]');
  await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 10000 });
  await page.goto(BASE + '#/home');
  await page.waitForSelector('.quick-item[data-act="seq"]');
  await page.click('.quick-item[data-act="seq"]');
  await page.waitForSelector('.qcard');
  const wrongOpt = await page.locator('.opt').nth(1).getAttribute('data-opt'); // 示例第 1 题正确答案是 A
  await page.click(`.opt[data-opt="${wrongOpt}"]`);
  await page.click('[data-act="submit"]');
  await page.waitForSelector('.res-banner.res-bad');
  await page.click('[data-act="exit"]');
  await page.waitForURL(/#\/bank\//);

  const oldQid = await page.evaluate(() => window.__tilian.state.questions[0].id);
  assert.ok(await page.evaluate(() => window.__tilian.state.wrong.size) === 1, '应产生 1 条本机错题');

  // 构造对端 A 的“新版题库快照”：同一家族题库、32 个知识点标签
  const updatedSnapshotText = await page.evaluate(async () => {
    const { buildSnapshot } = await import('/assets/js/sync.js');
    const s = await buildSnapshot();
    s.device = '新平板 A';
    const bank = s.data.banks[0];
    bank.id = 'bankA';
    bank.name = '有机化学基础 · 示例题库';
    bank.knowledgeCount = 32;
    bank.createdAt = Date.now() + 10000;
    bank.updatedAt = Date.now() + 10000;
    s.data.questions = s.data.questions.map((q, i) => ({
      ...q,
      id: `bankA-${i + 1}`,
      bankId: 'bankA',
      knowledge: `知识点模块 · 自动同步知识点${i + 1}`,
    }));
    s.data.wrong = [];
    s.data.notes = [];
    s.data.attempts = [];
    s.data.exams = [];
    s.data.sessions = { practice: null, exam: null };
    return JSON.stringify(s);
  });

  await page.evaluate(() => {
    window.__syncMock.peers = [{ name: '新平板 A', ip: '192.168.1.24', port: 8790, token: 'D4C3B2A1' }];
  });
  let pulled = 0;
  await page.route('**/__sync/incoming.snapshot*', (route) => {
    pulled++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: updatedSnapshotText });
  });

  await page.goto(BASE + '#/sync');
  await page.waitForSelector('[data-act="toggleAuto"]');
  assert.ok((await page.locator('[data-role="auto-card"]').innerText()).includes('同 Wi-Fi 自动同步过期题库'));
  await page.click('[data-act="toggleAuto"]');
  await page.waitForSelector('[data-role="sync-result"]', { timeout: 15000 });
  const resultText = await page.locator('[data-role="sync-result"]').innerText();
  assert.ok(resultText.includes('更新过期题库 1 个'), '应提示自动更新过期题库：' + resultText);
  assert.ok(pulled >= 1, '应自动拉取对端快照');
  const mock = await page.evaluate(() => ({ pulls: window.__syncMock.pulls, clears: window.__syncMock.clears, shareChunks: window.__syncMock.shareChunks.length }));
  assert.deepEqual(mock.pulls[0], { ip: '192.168.1.24', port: 8790, token: 'D4C3B2A1' });
  assert.ok(mock.clears >= 1, '读取后应清理接收临时文件');
  assert.ok(mock.shareChunks >= 1, '开启自动同步应自动共享本机快照');

  const after = await page.evaluate(async () => {
    const { idb } = await import('/assets/js/db.js');
    return {
      banks: window.__tilian.state.banks.map((b) => ({ id: b.id, name: b.name, count: b.count, knowledgeCount: b.knowledgeCount })),
      questions: window.__tilian.state.questions.map((q) => ({ id: q.id, bankId: q.bankId, knowledge: q.knowledge })),
      wrong: Array.from(window.__tilian.state.wrong.keys()),
      idbQuestions: (await idb.getAll('questions')).length,
    };
  });
  assert.equal(after.banks.length, 1, '应原地替换旧题库，不新增重复题库');
  assert.equal(after.banks[0].knowledgeCount, 32);
  assert.equal(after.questions.length, 32);
  assert.equal(after.idbQuestions, 32, '旧题目记录应从 IndexedDB 删除');
  assert.ok(after.questions.every((q) => q.knowledge && q.id.startsWith('q-')), '题目应换成带知识点的新版，且不复用旧 id');
  assert.equal(after.wrong.length, 1, '本机错题应保留');
  assert.ok(after.questions.some((q) => q.id === after.wrong[0]), '错题应指向新版题目 id');
  assert.ok(after.wrong[0] !== oldQid, '旧题目 id 不应继续被引用');

  // 离开同步页应停止自动同步服务
  await page.goto(BASE + '#/home');
  await page.waitForSelector('.quick-item');
  const stops = await page.evaluate(() => window.__syncMock.stops);
  assert.ok(stops >= 1, '离开同步页应停止自动同步共享');

  if (errors.length) throw new Error('页面错误：\n' + errors.join('\n'));
  console.log('[ok] 同 Wi-Fi 自动同步过期题库端到端通过');
  await browser.close();
}

main().catch((err) => { console.error(err); process.exit(1); });
