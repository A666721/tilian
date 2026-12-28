// 截图辅助：用于人工核对界面（输出到 .shots/，不进仓库）
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = 'http://127.0.0.1:5173/index.html';
const OUT = '.shots';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'zh-CN' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

async function shot(name) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
}

await page.goto(BASE);
await page.waitForFunction(() => window.__tilianReady === true);
await shot('01-home-empty');

await page.click('button[data-act="sample"]');
await page.waitForSelector('.modal');
await shot('02-import-preview');
await page.click('.modal [data-act="confirm"]');
await page.waitForSelector('.modal-backdrop', { state: 'detached' });
await page.waitForSelector('.hero-stat b:has-text("32")');
await shot('03-home');

await page.goto(BASE + '#/banks');
await page.waitForSelector('.bank-row');
await shot('04-banks');

await page.click('.bank-row .bank-row-name');
await page.waitForSelector('.action-row');
await shot('05-bank-detail');

await page.goto(BASE + '#/search');
await page.fill('.search-input', '正戊烷');
await page.waitForSelector('.result-card');
await shot('06-search');

await page.click('.result-card');
await page.waitForSelector('.qcard');
await shot('07-detail');

await page.goto(BASE + '#/home');
await page.click('.quick-item[data-act="seq"]');
await page.waitForSelector('.qcard');
await shot('08-practice');
await page.click('.opt[data-opt="A"]');
await page.click('[data-act="submit"]');
await page.waitForSelector('.res-banner');
await shot('09-practice-answered');
await page.click('[data-act="next"]');
await page.waitForSelector('.qcard');
await page.click('.opt[data-opt="B"]');
await page.click('[data-act="submit"]');
await page.waitForSelector('.res-banner.res-bad');
await shot('10-practice-wrong');

await page.goto(BASE + '#/wrong');
await page.waitForSelector('.list-item');
await shot('11-wrong');

await page.goto(BASE + '#/notes');
await page.waitForSelector('[data-act="add"]');
await page.click('button[data-act="add"]');
await page.waitForSelector('.modal');
await page.fill('.modal [data-role="content"]', '苯酚与碳酸酸性比较\n苯酚 Ka≈1.0×10⁻¹⁰，碳酸 Ka1≈4.3×10⁻⁷，所以苯酚酸性弱于碳酸。');
await shot('12-note-modal');
await page.click('.modal [data-role="save"]');
await page.waitForSelector('.note-card');
await shot('13-notes');

await page.goto(BASE + '#/exam/setup');
await page.waitForSelector('[data-act="start"]');
await shot('14-exam-setup');
await page.fill('[data-role="count"]', '20');
await page.locator('[data-role="count"]').blur();
await page.click('[data-act="start"]');
await page.waitForSelector('.qcard');
await page.click('.opt[data-opt="A"]');
await shot('15-exam-run');
await page.click('[data-act="sheet"]');
await page.waitForSelector('.sheet-grid');
await shot('16-exam-sheet');
await page.click('.modal [data-close]');
await page.click('.bottom-bar [data-act="submit"]').catch(() => {});
// 最后一题才显示“交卷”，直接点答题卡里的交卷
await page.click('[data-act="sheet"]');
await page.waitForSelector('.modal [data-act="submit"]');
await page.click('.modal [data-act="submit"]');
await page.waitForSelector('.modal-center');
await page.click('.modal-center [data-act="ok"]');
await page.waitForSelector('.score-big');
await shot('17-exam-result');

console.log('shots done, errors:', errors);
await browser.close();
