// 回归测试：切换题库后不得沿用上一个题库的练习会话（避免串题）
// 运行：先启动本地服务（python -m http.server 5173），再 node tests/e2e-switch.mjs
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/index.html';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sample = fs.readFileSync(path.join(ROOT, 'sample/sample-bank.html'), 'utf8');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tilian-switch-'));
const secondPath = path.join(tmpDir, 'second-bank.html');
fs.writeFileSync(
  secondPath,
  sample
    .replace('data-title="有机化学基础 · 示例题库"', 'data-title="第二题库 · 串题回归"')
    .replace(/<div class="stem">/g, '<div class="stem">【B2】')
);

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(BASE);
    await page.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });

    // 导入示例题库（题库 A）
    await page.click('button[data-act="sample"]');
    await page.waitForSelector('.modal-title:has-text("导入预览")');
    await page.click('.modal [data-act="confirm"]');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    await page.waitForSelector('.hero-stat b:has-text("32")');

    // 再导入改过标题、题干带【B2】标记的第二个题库（题库 B）
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.click('button[data-act="import"]'),
    ]);
    await chooser.setFiles(secondPath);
    await page.waitForSelector('.modal-title:has-text("导入预览")');
    await page.click('.modal [data-act="confirm"]');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    await page.waitForSelector('.hero-stat b:has-text("64")');

    const banks = await page.evaluate(() => window.__tilian.state.banks.map((b) => ({ id: b.id, name: b.name })));
    const bankA = banks.find((b) => b.name.includes('示例题库'));
    const bankB = banks.find((b) => b.name.includes('第二题库'));
    assert.ok(bankA && bankB, '应有两个题库');

    // 题库 A 开始顺序练习，未答完就退出（留下未完成会话）
    await page.evaluate((id) => { location.hash = '#/bank/' + id; }, bankA.id);
    await page.waitForSelector('.action-row[data-act="seq"]');
    await page.click('.action-row[data-act="seq"]');
    await page.waitForSelector('.qcard');
    let title = await page.locator('.focus-title').innerText();
    assert.ok(title.includes('示例题库'), '应在题库 A 的练习：' + title);
    await page.click('[data-act="exit"]');
    await page.waitForURL(/#\/bank\//);

    // 切到题库 B → 顺序练习 → 必须是 B 的题
    await page.evaluate((id) => { location.hash = '#/bank/' + id; }, bankB.id);
    await page.waitForSelector('.action-row[data-act="seq"]');
    await page.click('.action-row[data-act="seq"]');
    await page.waitForSelector('.qcard');
    title = await page.locator('.focus-title').innerText();
    const body = await page.locator('.practice-body').innerText();
    assert.ok(title.includes('第二题库'), '切换题库后应显示 B 题库练习：' + title);
    assert.ok(body.includes('【B2】'), '题目应来自题库 B');
    console.log('[ok] 切换题库后不再串题');

    // 再切回题库 A 也应正确
    await page.click('[data-act="exit"]');
    await page.waitForURL(/#\/bank\//);
    await page.evaluate((id) => { location.hash = '#/bank/' + id; }, bankA.id);
    await page.waitForSelector('.action-row[data-act="seq"]');
    await page.click('.action-row[data-act="seq"]');
    await page.waitForSelector('.qcard');
    title = await page.locator('.focus-title').innerText();
    const bodyA = await page.locator('.practice-body').innerText();
    assert.ok(title.includes('示例题库'), '切回 A 应显示 A 题库：' + title);
    assert.ok(!bodyA.includes('【B2】'), '切回 A 不应出现 B 的题');
    console.log('[ok] 再切回 A 也正确');

    assert.equal(errors.length, 0, 'console 错误：' + errors.join(' | '));
    console.log('切换题库回归测试通过');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('测试失败：', err);
  process.exit(1);
});
