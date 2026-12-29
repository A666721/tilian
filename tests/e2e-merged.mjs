// 真实「期末复习题库」的浏览器端到端测试：导入 → 名词解释练习 → 搜索 → 无答案题 → 大文件性能
// 需要桌面存在 C:/Users/ding/Desktop/期末复习题库（可用 FENMO_DIR 覆盖），先启动本地服务
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/index.html';
const ROOT = process.env.FENMO_DIR || 'C:/Users/ding/Desktop/期末复习题库';
const ANAL = join(ROOT, '分析化学_按题型合并', '分析化学题库_按题型合并_去重版.html');
const ORG = join(ROOT, '有机化学_按题型合并', '有机化学题库_按题型合并_去重版.html');
if (!existsSync(ANAL) || !existsSync(ORG)) {
  console.log('未找到期末复习题库，跳过');
  process.exit(0);
}

async function importFile(page, filePath) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.click('[data-act="import"]'),
  ]);
  await chooser.setFiles(filePath);
  await page.waitForSelector('.modal-title:has-text("导入预览")', { timeout: 60000 });
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto(BASE);
  await page.waitForFunction(() => window.__tilianReady === true);

  // 1. 导入 分析化学（去重版）
  await page.click('.tabbar a[href="#/banks"]');
  await page.waitForSelector('.import-card');
  await importFile(page, ANAL);
  let modal = await page.locator('.modal').innerText();
  assert.ok(modal.includes('分析化学 · 去重版'), '应显示清理后的题库名：' + modal.slice(0, 60));
  assert.ok(modal.includes('期末题库格式'), '应识别为期末题库格式');
  assert.ok(modal.includes('639 题'), '应解析出 639 题：' + modal.slice(0, 200));
  assert.ok(modal.includes('跳过 3 条'), '应提示跳过 3 条缺陷题');
  await page.click('.modal [data-act="confirm"]');
  await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 20000 });
  await page.waitForSelector('.bank-row');
  const bankText = await page.locator('.bank-row').first().innerText();
  assert.ok(bankText.includes('分析化学 · 去重版') && bankText.includes('639 题'));
  console.log('[ok] 分析化学导入 639 / 642 题（3 条原卷缺陷跳过）');

  // 2. 题库详情 → 题型练习：只留名词解释
  await page.click('.bank-row .bank-row-name');
  await page.waitForSelector('.action-row[data-act="type"]');
  await page.click('.action-row[data-act="type"]');
  await page.waitForSelector('.modal [data-role="types"]');
  for (let i = 0; i < 10; i++) {
    const other = page.locator('.modal [data-role="types"] input:checked:not([value="term"])').first();
    if ((await other.count()) === 0) break;
    await other.evaluate((el) => el.click());
    await page.waitForTimeout(100);
  }
  await page.fill('.modal [data-role="count"]', '3');
  await page.click('.modal [data-role="start"]');
  await page.waitForURL(/#\/practice\?.*mode=type/);
  await page.waitForSelector('.qcard');
  const badge = await page.locator('.qcard .badge').first().innerText();
  assert.equal(badge.trim(), '名词解释');
  assert.ok(await page.locator('.short-input').count(), '名词解释应显示作答输入框');
  await page.fill('.short-input', '我自己的理解');
  await page.click('[data-act="submit"]');
  await page.waitForSelector('.ans-block');
  const ansText = await page.locator('.ans-block').innerText();
  assert.ok(ansText.length > 30, '应显示参考答案与解析');
  // 自评按钮 → 点“我答对了”
  await page.click('[data-self="yes"]');
  await page.waitForSelector('.res-banner.res-ok');
  // 自评答对后自动进入下一题
  await page.waitForFunction(() => document.querySelector('.focus-title').textContent.includes('2 / 3'), null, { timeout: 5000 });
  await page.click('[data-act="exit"]');
  await page.waitForURL(/#\/bank\//);
  console.log('[ok] 名词解释题型练习：作答 → 参考答案 → 自评');

  // 3. 搜索 + 点题看答案解析
  await page.goto(BASE + '#/search?bank=' + new URLSearchParams(await page.evaluate(() => ({ q: '' }))).toString());
  await page.goto(BASE + '#/search');
  await page.fill('.search-input', '准确度');
  await page.waitForSelector('.result-card');
  const first = await page.locator('.result-card').first().innerText();
  assert.ok(first.includes('题干命中') || first.includes('选项命中'));
  await page.click('.result-card');
  await page.waitForSelector('.ans-block');
  const detailText = await page.locator('.qcard').innerText();
  assert.ok(detailText.includes('正确答案'), '搜索进入详情应自动展开答案');
  console.log('[ok] 搜索「准确度」→ 详情自动展示答案解析');

  // 4. 导入 有机化学 12.3MB（含 289 张图）
  await page.goto(BASE + '#/banks');
  const t0 = Date.now();
  await importFile(page, ORG);
  const orgModal = await page.locator('.modal').innerText();
  assert.ok(orgModal.includes('有机化学 · 去重版'), '应显示有机化学题库');
  assert.ok(orgModal.includes('1297 题'), '应解析 1297 题：' + orgModal.slice(0, 220));
  assert.ok(orgModal.includes('跳过 143 条'), '提示跳过图片缺失选项的题');
  await page.click('.modal [data-act="confirm"]');
  await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 60000 });
  await page.waitForSelector('.bank-row:has-text("有机化学")');
  const importMs = Date.now() - t0;
  assert.ok(importMs < 30000, '12MB 导入耗时应可接受，实际 ' + importMs + 'ms');
  console.log(`[ok] 有机化学 1297 题（12.3MB + 289 张图）导入并写入 IndexedDB，用时 ${(importMs / 1000).toFixed(1)}s`);

  // 5. 无答案题：只展示解析、不判对错
  const noAnsId = await page.evaluate(() => {
    const { state } = window.__tilian;
    const q = state.questions.find((x) => x.type === 'single' && x.answer.length === 0 && x.options.length >= 2);
    return q ? q.id : '';
  });
  assert.ok(noAnsId, '应存在原卷无答案的选择题');
  await page.goto(BASE + '#/q/' + noAnsId);
  await page.waitForSelector('.qcard');
  await page.click('.q-stem');
  await page.waitForSelector('.ans-block');
  const noAnsText = await page.locator('.ans-block').innerText();
  assert.ok(/原卷/.test(noAnsText), '应显示原卷未提供答案说明：' + noAnsText.slice(0, 60));
  console.log('[ok] 原卷无答案题：展开显示说明与解析，不判对错');

  // 6. 图片题：题干/选项里的 base64 图片能正常渲染
  const imgId = await page.evaluate(() => {
    const { state } = window.__tilian;
    const q = state.questions.find((x) => x.options.some((o) => /<img/.test(o.html)));
    return q ? q.id : '';
  });
  if (imgId) {
    await page.goto(BASE + '#/q/' + imgId);
    await page.waitForSelector('.qcard');
    await page.waitForFunction(() => {
      const img = document.querySelector('.qcard img');
      return img && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 10000 });
    console.log('[ok] 含图题目的图片正常渲染');
  } else {
    console.log('[skip] 未找到选项含图的题');
  }

  // 7. 刷新后数据仍在（约 2000 题 + 图片）
  await page.goto(BASE + '#/home');
  await page.reload();
  await page.waitForFunction(() => window.__tilianReady === true);
  await page.waitForSelector('.hero-stats');
  const stats = await page.locator('.hero-stats').innerText();
  assert.ok(stats.includes('1936'), '刷新后总题数应为 639+1297=1936：' + stats.replace(/\n/g, ' '));
  console.log('[ok] 刷新后题库与题数仍在（1936 题）');

  const realErrors = errors.filter((e) => !e.includes('favicon') && !e.includes('ServiceWorker'));
  assert.deepEqual(realErrors, [], '不应有控制台错误：\n' + realErrors.join('\n'));
  console.log('[ok] 无控制台错误');

  await browser.close();
  console.log('\n期末题库适配全部通过');
}

main().catch((err) => {
  console.error('\nE2E(merged) 失败：', err);
  process.exit(1);
});
