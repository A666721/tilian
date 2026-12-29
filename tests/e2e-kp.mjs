// 知识点标签端到端测试：导入五科新题库之一 → 题卡显示知识点 → 可按知识点搜索
// 运行：先启动本地服务（python -m http.server 5173），再 node tests/e2e-kp.mjs
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/index.html';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = process.env.KP_FIXTURE || path.join(__dirname, 'fixtures', 'kp-bank.html');

async function main() {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (err) { browser = await chromium.launch({ headless: true, channel: 'chrome' }); }
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push('console: ' + msg.text()); });

  await page.goto(BASE);
  await page.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });
  const chooser = page.waitForEvent('filechooser');
  await page.click('.tabbar a[href="#/banks"]');
  await page.click('button[data-act="import"]');
  await (await chooser).setFiles(FIXTURE);
  await page.waitForSelector('.modal-title:has-text("导入预览")');
  await page.click('.modal [data-act="confirm"]');
  await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 15000 });

  const bankName = process.env.KP_BANK_NAME || '药理学题库（去重版）';
  const bankCount = process.env.KP_COUNT || '115';
  const kpCount = process.env.KP_KP_COUNT || '69';
  const row = page.locator('.bank-row', { hasText: bankName });
  await row.waitFor({ timeout: 10000 });
  const rowText = await row.innerText();
  if (!rowText.includes(`${bankCount} 题`)) throw new Error('题库题量不符：' + rowText);
  if (!rowText.includes(`${kpCount} 个知识点`)) throw new Error('知识点数量未显示：' + rowText);

  // 按知识点搜索
  await page.click('.tabbar a[href="#/search"]');
  await page.waitForSelector('.search-input');
  await page.fill('.search-input', '激动药与拮抗药');
  await page.waitForSelector('.result-card');
  const cardText = await page.locator('.result-card').first().innerText();
  if (!cardText.includes('药效学 · 激动药与拮抗药')) throw new Error('搜索结果未显示知识点：' + cardText);
  if (!cardText.includes('知识点命中')) throw new Error('搜索结果未标注知识点命中：' + cardText);

  // 进入题目详情，题卡头部应带知识点标签
  await page.locator('.result-card').first().click();
  await page.waitForSelector('.qcard');
  const kp = await page.locator('.qcard .q-kp').first().innerText();
  if (kp !== '药效学 · 激动药与拮抗药') throw new Error('题卡知识点标签不符：' + kp);

  if (errors.length) throw new Error('页面错误：\n' + errors.join('\n'));
  console.log('[ok] 知识点识别端到端通过');
  await browser.close();
}

main().catch((err) => { console.error(err); process.exit(1); });
