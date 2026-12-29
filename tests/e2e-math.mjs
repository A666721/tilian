// 数学记号端到端测试：导入题目 → 详情/练习中指数、下标、分数、根号、积分、分段函数正确渲染
// 运行：先启动本地服务（python -m http.server 5173），再 node tests/e2e-math.mjs
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/index.html';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(__dirname, 'fixtures', 'math-bank.html');

async function main() {
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
  }
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push('console: ' + msg.text()); });

  await page.goto(BASE);
  await page.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });

  // 导入测试题库
  const chooser = page.waitForEvent('filechooser');
  await page.click('button[data-act="import"]');
  await (await chooser).setFiles(FIXTURE);
  await page.waitForSelector('.modal-title:has-text("导入预览")');
  await page.click('.modal [data-act="confirm"]');
  await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 10000 });
  await page.waitForSelector('text=数学排版测试题库');

  // 搜索进入第一题详情（自动展开答案）
  await page.click('.tabbar a[href="#/search"]');
  await page.waitForSelector('.search-input');
  await page.fill('.search-input', '概率密度');
  await page.waitForSelector('.result-card');
  await page.click('.result-card');
  await page.waitForSelector('.qcard .ans-block');

  const stem = page.locator('.stem-html');
  assert.ok((await stem.locator('sub').filter({ hasText: 'X' }).count()) >= 1, 'f_X 应渲染为下标');
  assert.ok((await stem.locator('sup').filter({ hasText: '−x' }).count()) >= 1, 'e^{-x} 应渲染为上标');

  const opts = page.locator('.opt-html');
  assert.equal(await opts.count(), 4);
  for (let i = 0; i < 4; i++) {
    const html = await opts.nth(i).innerHTML();
    assert.ok(html.includes('math-cases'), `选项 ${i + 1} 应渲染为分段函数`);
    if (i < 2) assert.ok(html.includes('math-frac'), `选项 ${i + 1} 的分数应堆叠显示`);
    assert.ok(html.includes('<sup>') && html.includes('<sub>'), `选项 ${i + 1} 应有上下标`);
    const text = await opts.nth(i).innerText();
    assert.ok(!text.includes('^{-') && !text.includes('_Y'), `选项 ${i + 1} 不应残留原始记号：${text}`);
  }

  const analysis = page.locator('.ans-analysis');
  const ah = await analysis.innerHTML();
  assert.ok(ah.includes('math-frac'), '解析里的 (1/2) 应渲染为分数');
  assert.ok(ah.includes('e<sup>−y/2</sup>'), '解析里的指数应渲染');
  assert.ok(!(await analysis.innerText()).includes('e^{-'), '解析不应残留 e^{-');

  // 第二题：积分上下限、根号、上限为分数的定积分
  await page.goto(BASE + '#/search');
  await page.waitForSelector('.search-input');
  await page.fill('.search-input', '数字特征题');
  await page.waitForSelector('.result-card');
  await page.click('.result-card');
  await page.waitForSelector('.qcard .ans-block');
  const q2 = await page.locator('.qcard').innerHTML();
  assert.ok(q2.includes('math-int-limits'), '积分应渲染上下限');
  assert.ok(q2.includes('<sup>+∞</sup><sub>−∞</sub>'), '广义积分上下限应正确');
  assert.ok(q2.includes('math-sqrt'), '√ 应渲染根号');
  assert.ok(q2.includes('<sup>1/2</sup><sub>0</sub>'), '∫0^{1/2} 应渲染上下限');

  if (errors.length) throw new Error('页面错误：\n' + errors.join('\n'));
  console.log('[ok] 数学排版端到端通过');
  await browser.close();
}

main().catch((err) => { console.error(err); process.exit(1); });
