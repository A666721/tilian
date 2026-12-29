// 云端同步端到端测试：本地模拟 WebDAV + 真实页面走通
// 旧设备（旧题库 + 错题）→ 云端已有更新版题库（含知识点）→ 云同步拉取合并更新题库且保留错题 → 上传最新快照 → 新设备云同步拿到新版题库与错题
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import http from 'node:http';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/index.html';
const CLOUD_USER = '3433183030@qq.com';
const CLOUD_PASS = 'app-pass-123';
const AUTH = 'Basic ' + Buffer.from(`${CLOUD_USER}:${CLOUD_PASS}`).toString('base64');

function startWebDav() {
  const files = new Map();
  const dirs = new Set(['/dav/']);
  const requests = [];
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Depth, Accept, Cache-Control');
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, PROPFIND, MKCOL, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    if ((req.headers.authorization || '') !== AUTH) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="tilian-test"' });
      res.end('Unauthorized');
      return;
    }
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const p = req.url || '/';
      requests.push({ method: req.method, path: p });
      if (req.method === 'PROPFIND') {
        if (dirs.has(p)) { res.writeHead(207, { 'Content-Type': 'application/xml' }); res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>'); }
        else { res.writeHead(404); res.end('Not Found'); }
      } else if (req.method === 'MKCOL') {
        if (dirs.has(p)) { res.writeHead(405); res.end('Already Exists'); }
        else { dirs.add(p); res.writeHead(201); res.end(); }
      } else if (req.method === 'PUT') {
        const dir = p.slice(0, p.lastIndexOf('/') + 1);
        if (!dirs.has(dir)) { res.writeHead(409); res.end('Conflict'); }
        else { files.set(p, body); res.writeHead(201); res.end(); }
      } else if (req.method === 'GET') {
        if (files.has(p)) { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(files.get(p)); }
        else { res.writeHead(404); res.end('Not Found'); }
      } else {
        res.writeHead(405); res.end('Method Not Allowed');
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        url: `http://127.0.0.1:${port}/dav/tilian/`,
        filePath: '/dav/tilian/tilian-sync.json',
        files,
        requests,
        seed(path, text, dir = '/dav/tilian/') {
          dirs.add(dir);
          if (path === undefined) files.set(this.filePath, text); else files.set(path, text);
        },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function mockNative(deviceName) {
  return `(() => {
    window.__cloudMock = { calls: [] };
    window.TilianNative = {
      isSystemDark: () => false,
      setTheme: () => {},
      getDeviceName: () => ${JSON.stringify(deviceName)},
      cloudRequest: async (method, url, headersJson, body) => {
        window.__cloudMock.calls.push({ method, url });
        let headers = {};
        try { headers = JSON.parse(headersJson || '{}'); } catch (e) {}
        try {
          const init = { method, headers };
          if (!['GET', 'HEAD', 'PROPFIND', 'MKCOL'].includes(method)) init.body = body == null ? '' : body;
          const resp = await fetch(url, init);
          return JSON.stringify({ ok: true, status: resp.status, body: await resp.text() });
        } catch (err) {
          return JSON.stringify({ ok: false, error: '网络请求失败：' + (err && err.message ? err.message : String(err)) });
        }
      },
    };
  })();`;
}

async function newPage(browser, deviceName) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  await ctx.addInitScript(mockNative(deviceName));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/Failed to load resource: the server responded with a status of (401|404)/.test(m.text())) return;
    errors.push('console: ' + m.text());
  });
  await page.goto(BASE);
  await page.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });
  return { ctx, page, errors };
}

async function fillCloud(page, url, username, password) {
  await page.fill('[data-role="cloud-url"]', url);
  await page.fill('[data-role="cloud-username"]', username);
  await page.fill('[data-role="cloud-password"]', password);
}

async function main() {
  const dav = await startWebDav();
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (err) { browser = await chromium.launch({ headless: true, channel: 'chrome' }); }

  try {
    // 设备 B：旧版示例题库 + 本机错题
    const B = await newPage(browser, '旧平板 B');
    const page = B.page;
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
    const wrongOpt = await page.locator('.opt').nth(1).getAttribute('data-opt');
    await page.click(`.opt[data-opt="${wrongOpt}"]`);
    await page.click('[data-act="submit"]');
    await page.waitForSelector('.res-banner.res-bad');
    await page.click('[data-act="exit"]');
    await page.waitForURL(/#\/bank\//);
    const oldQid = await page.evaluate(() => window.__tilian.state.questions[0].id);
    assert.equal(await page.evaluate(() => window.__tilian.state.wrong.size), 1);

    // 云端已有一份“新设备 A 上传的更新版题库”快照（无错题/进度，但 32 个知识点）
    const updatedSnapshotText = await page.evaluate(async () => {
      const { buildSnapshot } = await import('/assets/js/sync.js');
      const s = await buildSnapshot();
      s.device = '新手机 A';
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
        knowledge: `知识点模块 · 云同步知识点${i + 1}`,
      }));
      s.data.wrong = [];
      s.data.notes = [];
      s.data.attempts = [];
      s.data.exams = [];
      s.data.sessions = { practice: null, exam: null };
      return JSON.stringify(s);
    });
    dav.seed(undefined, updatedSnapshotText, '/dav/');

    await page.goto(BASE + '#/sync');
    await page.waitForSelector('[data-role="cloud-card"]');
    // 错误密码应提示认证失败
    await fillCloud(page, dav.url, CLOUD_USER, 'wrong-password');
    await page.click('[data-act="cloudTest"]');
    await page.waitForSelector('[data-role="cloud-error"]');
    assert.match(await page.locator('[data-role="cloud-error"]').innerText(), /认证失败/);

    // 正确配置 → 测试连接 → 立即云同步
    await fillCloud(page, dav.url, CLOUD_USER, CLOUD_PASS);
    await page.click('[data-act="cloudTest"]');
    await page.waitForFunction(() => {
      const n = document.querySelector('[data-role="cloud-card"] [data-role="cloud-status"]');
      return n && n.textContent.includes('连接成功');
    }, null, { timeout: 10000 });

    await page.click('[data-act="cloudSync"]');
    await page.waitForSelector('[data-role="cloud-result"]', { timeout: 20000 });
    const resultText = await page.locator('[data-role="cloud-result"]').innerText();
    assert.match(resultText, /更新过期题库 1 个/);
    assert.match(resultText, /32 题/);

    const afterB = await page.evaluate(async () => {
      const { idb } = await import('/assets/js/db.js');
      return {
        banks: window.__tilian.state.banks.map((b) => ({ id: b.id, knowledgeCount: b.knowledgeCount, count: b.count })),
        questions: window.__tilian.state.questions.map((q) => ({ id: q.id, bankId: q.bankId, knowledge: q.knowledge })),
        wrong: Array.from(window.__tilian.state.wrong.keys()),
        idbQuestions: (await idb.getAll('questions')).length,
      };
    });
    assert.equal(afterB.banks.length, 1, '云端新版题库应原地替换旧题库，不产生重复题库');
    assert.equal(afterB.banks[0].knowledgeCount, 32);
    assert.equal(afterB.questions.length, 32);
    assert.equal(afterB.idbQuestions, 32);
    assert.ok(afterB.questions.every((q) => q.knowledge && q.id.startsWith('q-')));
    assert.equal(afterB.wrong.length, 1, '本机错题应保留');
    assert.ok(afterB.questions.some((q) => q.id === afterB.wrong[0]), '错题应指向更新后的新题');
    assert.notEqual(afterB.wrong[0], oldQid);

    // 云端快照应已被上传为合并后的最新版：题库带知识点，且包含 B 的错题
    const cloudAfterB = JSON.parse(dav.files.get(dav.filePath));
    assert.equal(cloudAfterB.data.banks.length, 1);
    assert.equal(cloudAfterB.data.banks[0].knowledgeCount, 32);
    assert.ok(cloudAfterB.data.questions.every((q) => q.knowledge));
    assert.equal(cloudAfterB.data.wrong.length, 1, '云端应上传本机错题');
    assert.ok(cloudAfterB.data.questions.some((q) => q.id === cloudAfterB.data.wrong[0].questionId));
    assert.ok(dav.requests.some((r) => r.method === 'PROPFIND'));
    assert.ok(dav.requests.some((r) => r.method === 'MKCOL'));
    assert.ok(dav.requests.some((r) => r.method === 'GET'));
    assert.ok(dav.requests.some((r) => r.method === 'PUT'));
    assert.deepEqual(B.errors, []);

    // 新设备 C：云端同步应拿到最新版题库和错题
    const C = await newPage(browser, '新手机 C');
    await C.page.goto(BASE + '#/sync');
    await C.page.waitForSelector('[data-role="cloud-card"]');
    await fillCloud(C.page, dav.url, CLOUD_USER, CLOUD_PASS);
    await C.page.click('[data-act="cloudSync"]');
    await C.page.waitForSelector('[data-role="cloud-result"]', { timeout: 20000 });
    const resultC = await C.page.locator('[data-role="cloud-result"]').innerText();
    assert.match(resultC, /新增题库 1 个/);
    assert.match(resultC, /新增错题 1 条/);
    const afterC = await C.page.evaluate(() => ({
      banks: window.__tilian.state.banks.map((b) => ({ knowledgeCount: b.knowledgeCount, count: b.count })),
      questions: window.__tilian.state.questions.length,
      wrong: window.__tilian.state.wrong.size,
    }));
    assert.equal(afterC.banks.length, 1);
    assert.equal(afterC.banks[0].knowledgeCount, 32);
    assert.equal(afterC.questions, 32);
    assert.equal(afterC.wrong, 1);
    assert.deepEqual(C.errors, []);

    await B.ctx.close();
    await C.ctx.close();
    console.log('[ok] 云端同步端到端通过（拉取更新过期题库 → 上传合并快照 → 新设备拿到新版题库与错题）');
  } finally {
    await browser.close();
    await dav.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
