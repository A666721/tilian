// 期末题库界面截图（人工核对用，输出 .shots/）
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BASE = 'http://127.0.0.1:5173/index.html';
const ROOT = process.env.FENMO_DIR || 'C:/Users/ding/Desktop/期末复习题库';
const OUT = '.shots';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'zh-CN' });
const page = await context.newPage();
const shot = async (n) => { await page.waitForTimeout(300); await page.screenshot({ path: join(OUT, n + '.png') }); };

await page.goto(BASE);
await page.waitForFunction(() => window.__tilianReady === true);
await page.goto(BASE + '#/banks');
await page.click('.import-card [data-act="import"]').catch(() => {});
await page.waitForSelector('.import-card');
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.import-card [data-act="import"]')]);
await chooser.setFiles(join(ROOT, '分析化学_按题型合并', '分析化学题库_按题型合并_去重版.html'));
await page.waitForSelector('.modal');
await shot('m1-import-preview');
await page.click('.modal [data-act="confirm"]');
await page.waitForSelector('.modal-backdrop', { state: 'detached' });
await page.waitForSelector('.bank-row');
await shot('m2-banks');

await page.click('.bank-row .bank-row-name');
await page.waitForSelector('.action-row');
await shot('m3-bank-detail');

// 名词解释练习
await page.click('.action-row[data-act="type"]');
await page.waitForSelector('.modal [data-role="types"]');
await shot('m4-type-picker');
for (let i = 0; i < 10; i++) {
  const other = page.locator('.modal [data-role="types"] input:checked:not([value="term"])').first();
  if ((await other.count()) === 0) break;
  await other.evaluate((el) => el.click());
  await page.waitForTimeout(100);
}
await page.click('.modal [data-role="start"]');
await page.waitForSelector('.qcard');
await shot('m5-term-card');
await page.fill('.short-input', '测定结果与真实值接近的程度');
await page.click('[data-act="submit"]');
await page.waitForSelector('.ans-block');
await shot('m6-term-answered');

// 搜索 + 详情
await page.goto(BASE + '#/search');
await page.fill('.search-input', '准确度');
await page.waitForSelector('.result-card');
await shot('m7-search');
await page.click('.result-card');
await page.waitForSelector('.ans-block');
await shot('m8-detail');

// 无答案题
const noAnsId = await page.evaluate(() => {
  const { state } = window.__tilian;
  return state.questions.find((x) => x.answer.length === 0) ? '' : '';
});
console.log('done', noAnsId);
await browser.close();
