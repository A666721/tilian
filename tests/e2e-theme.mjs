// 背景设置回归测试：纯白 / 纯黑 / 跟随系统
// 运行：先启动本地服务（python -m http.server 5173），再 node tests/e2e-theme.mjs
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/index.html';

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', colorScheme: 'light' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(BASE);
    await page.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });

    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    const pref = () => page.evaluate(() => document.documentElement.dataset.themePref);
    const bodyBg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

    // 默认：跟随系统；系统浅色 → 纯白
    assert.equal(await pref(), 'system');
    assert.equal(await theme(), 'light');
    assert.equal(await bodyBg(), 'rgb(255, 255, 255)');

    // 跟随系统：系统切深色 → 自动变纯黑
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.equal(await pref(), 'system');
    assert.equal(await bodyBg(), 'rgb(0, 0, 0)');
    console.log('[ok] 跟随系统：系统深色时自动变纯黑');

    // 打开背景设置弹窗：应为三个选项
    await page.click('button[data-act="theme"]');
    await page.waitForSelector('.modal-title:has-text("背景设置")');
    assert.equal(await page.locator('.theme-opt').count(), 3, '应有三个选项');
    const labels = (await page.locator('.theme-opt').allInnerTexts()).map((s) => s.trim());
    assert.deepEqual(labels, ['跟随系统', '纯白', '纯黑']);

    // 选「纯白」：系统仍是深色，也应强制白底
    await page.click('[data-theme-choice="light"]');
    assert.equal(await theme(), 'light');
    assert.equal(await pref(), 'light');
    assert.equal(await bodyBg(), 'rgb(255, 255, 255)');
    assert.equal(await page.locator('[data-theme-choice="light"].active').count(), 1, '纯白应标为选中');
    console.log('[ok] 纯白：系统深色时也保持纯白背景');

    // 选「纯黑」：系统浅色也强制黑底
    await page.emulateMedia({ colorScheme: 'light' });
    await page.click('[data-theme-choice="dark"]');
    assert.equal(await theme(), 'dark');
    assert.equal(await pref(), 'dark');
    assert.equal(await bodyBg(), 'rgb(0, 0, 0)');
    const ink = await page.evaluate(() => getComputedStyle(document.body).color);
    assert.equal(ink, 'rgb(238, 242, 247)');
    assert.equal(await page.locator('[data-theme-choice="dark"].active').count(), 1, '纯黑应标为选中');
    console.log('[ok] 纯黑：系统浅色时也保持纯黑背景');

    // 关闭弹窗后刷新，设置应持久化
    await page.click('.modal [data-close]');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    await page.reload();
    await page.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });
    assert.equal(await theme(), 'dark', '刷新后仍为纯黑');
    assert.equal(await pref(), 'dark');

    // 切回跟随系统：系统浅色 → 纯白
    await page.click('button[data-act="theme"]');
    await page.waitForSelector('.modal-title:has-text("背景设置")');
    await page.click('[data-theme-choice="system"]');
    assert.equal(await theme(), 'light');
    assert.equal(await pref(), 'system');
    console.log('[ok] 跟随系统：系统浅色时为纯白背景');

    // 关闭弹窗，系统再切深色 → 其它页面的卡片也要换深色
    await page.click('.modal [data-close]');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    const cardBg = await page.evaluate(() => {
      const el = document.querySelector('.quick-item');
      return el ? getComputedStyle(el).backgroundColor : '';
    });
    assert.equal(cardBg, 'rgb(17, 19, 22)', '深色卡片底色应为 #111316：' + cardBg);

    assert.equal(errors.length, 0, 'console 错误：' + errors.join(' | '));
    console.log('背景设置回归测试通过');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('测试失败：', err);
  process.exit(1);
});
