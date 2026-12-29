// 端到端冒烟测试：真实浏览器走一遍导入 → 搜索 → 练习 → 错题本 → 笔记 → 考试
// 运行：先启动本地服务（python -m http.server 5173），再 node tests/e2e.mjs
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/index.html';

function attachLogs(page, errors) {
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push('console: ' + msg.text());
  });
}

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
  attachLogs(page, errors);

  // 1. 打开首页
  await page.goto(BASE);
  await page.waitForFunction(() => window.__tilianReady === true, null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => location.hash), '#/home');
  await page.waitForSelector('text=先导入一份题库');
  console.log('[ok] 首页加载');

  // 2. 载入示例题库 → 预览 → 确认导入
  await page.click('button[data-act="sample"]');
  await page.waitForSelector('.modal-title:has-text("导入预览")');
  const modalText = await page.locator('.modal').innerText();
  assert.ok(modalText.includes('有机化学基础 · 示例题库'), '预览里应显示题库标题');
  assert.ok(modalText.includes('32 题'), '预览里应显示 32 题');
  assert.ok(modalText.includes('规范 v1'), '应识别为规范 v1');
  await page.click('.modal [data-act="confirm"]');
  await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 10000 });
  await page.waitForSelector('.hero-stat b:has-text("32")');
  const heroText = await page.locator('.hero-stats').innerText();
  assert.ok(heroText.includes('32'), '首页应显示 32 题');
  console.log('[ok] 导入示例题库 32 题');

  // 3. 搜索：选项命中 + 题干命中
  await page.click('.tabbar a[href="#/search"]');
  await page.waitForSelector('.search-input');
  await page.fill('.search-input', '新戊烷');
  await page.waitForSelector('.result-card');
  let cardText = await page.locator('.result-card').first().innerText();
  assert.ok(cardText.includes('选项 C'), '搜「新戊烷」应命中选项 C，实际：' + cardText);
  const hitCount = await page.locator('.result-card').count();
  assert.equal(hitCount, 1, '新戊烷只在 1 题里');
  // 优化后的查询：题干命中
  await page.fill('.search-input', '沸点 最高');
  await page.waitForFunction(() => document.querySelectorAll('.result-card').length === 1);
  console.log('[ok] 搜索命中题干与选项');

  // 4. 点结果 → 详情自动展开答案与解析 + 高亮命中选项
  await page.fill('.search-input', '新戊烷');
  await page.waitForSelector('.result-card');
  await page.click('.result-card');
  await page.waitForSelector('.qcard');
  assert.ok(page.url().includes('#/q/'), '应跳到题目详情');
  await page.waitForSelector('.ans-block');
  const ansText = await page.locator('.ans-block').innerText();
  assert.ok(ansText.includes('正戊烷'), '答案应包含正确选项 正戊烷');
  assert.ok(ansText.includes('色散力'), '解析应包含关键词');
  assert.ok((await page.locator('.opt.search-hit').count()) === 1, '命中的选项 C 应有高亮环');
  assert.ok((await page.locator('.opt.correct').count()) === 1, '正确选项应为绿色样式');
  // 点题干收起 → 再点展开
  await page.click('.q-stem');
  await page.waitForFunction(() => !document.querySelector('.ans-block'));
  await page.click('.q-stem');
  await page.waitForSelector('.ans-block');
  console.log('[ok] 点题展开/收起答案与解析');

  // 5. 写题目笔记
  await page.fill('[data-note-input]', '碳数相同看支链，支链越多沸点越低');
  await page.locator('[data-note-input]').blur();
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-note-status]');
    return s && s.textContent.includes('已保存');
  });
  console.log('[ok] 题目笔记自动保存');

  // 6. 顺序练习：答对第一题
  await page.goto(BASE + '#/home');
  await page.waitForSelector('.quick-item[data-act="seq"]');
  await page.click('.quick-item[data-act="seq"]');
  await page.waitForURL(/#\/practice/);
  await page.waitForSelector('.qcard');
  let headText = await page.locator('.focus-title').innerText();
  assert.ok(headText.includes('1 / 32'), '应从第 1 题开始：' + headText);
  await page.click('.opt[data-opt="A"]');
  await page.click('[data-act="submit"]');
  await page.waitForSelector('.res-banner.res-ok');
  assert.ok((await page.locator('.ans-block').innerText()).includes('色散力'));
  console.log('[ok] 顺序练习答对第 1 题');

  // 答对后自动进入下一题（不用点“下一题”）
  await page.waitForFunction(
    () => (document.querySelector('.focus-title')?.innerText || '').includes('2 / 32'),
    null, { timeout: 5000 });
  headText = await page.locator('.focus-title').innerText();
  assert.ok(headText.includes('2 / 32'), '应自动到第 2 题：' + headText);
  console.log('[ok] 答对后自动进入下一题');

  // 第 2 题：甲烷氯代，正确 A，故意答 B → 答错不自动跳题
  await page.waitForSelector('.qcard');
  await page.click('.opt[data-opt="B"]');
  await page.click('[data-act="submit"]');
  await page.waitForSelector('.res-banner.res-bad');
  await page.waitForSelector('.toast:has-text("已加入错题本")');
  await page.waitForTimeout(1100);
  headText = await page.locator('.focus-title').innerText();
  assert.ok(headText.includes('2 / 32'), '答错后不应自动跳题：' + headText);
  // 退出练习 → 回到题库详情
  await page.click('[data-act="exit"]');
  await page.waitForURL(/#\/bank\//);
  await page.waitForSelector('.action-row');
  const seqSub = await page.locator('.action-row[data-act="seq"] .action-row-sub').innerText();
  assert.ok(seqSub.includes('继续上次进度'), '应显示继续进度：' + seqSub);
  console.log('[ok] 答错自动进错题本 + 断点续答');

  // 7. 错题本
  await page.goto(BASE + '#/wrong');
  await page.waitForSelector('.list-item');
  assert.equal(await page.locator('.list-item').count(), 1, '错题本应有 1 题');
  const wrongText = await page.locator('.list-item').innerText();
  assert.ok(wrongText.includes('错 1 次'));
  // 错题重做 → 答对（选 A）
  await page.click('a[href="#/practice?mode=wrong&fresh=1"]');
  await page.waitForURL(/#\/practice\?mode=wrong/);
  await page.waitForSelector('.qcard');
  await page.click('.opt[data-opt="A"]');
  await page.click('[data-act="submit"]');
  await page.waitForSelector('.res-banner.res-ok');
  // 唯一一题答对 → 自动完成，进入结算页
  await page.waitForSelector('.finish-card', { timeout: 5000 });
  const finishText = await page.locator('.finish-card').innerText();
  assert.ok(finishText.includes('这一轮练完了'));
  assert.ok(finishText.includes('100%'));
  console.log('[ok] 错题重做完成并出现结算页');

  // 8. 笔记页
  await page.goto(BASE + '#/notes');
  await page.waitForSelector('button[data-act="add"]');
  await page.click('button[data-act="add"]');
  await page.waitForSelector('.modal [data-role="content"]');
  await page.fill('.modal [data-role="content"]', '苯酚与碳酸酸性比较\n苯酚 Ka≈1.0×10⁻¹⁰，碳酸 Ka1≈4.3×10⁻⁷。');
  await page.click('.modal [data-role="save"]');
  await page.waitForSelector('.modal-backdrop', { state: 'detached' });
  await page.waitForSelector('.note-card');
  const notesText = await page.locator('.note-card').first().innerText();
  assert.ok(notesText.includes('苯酚与碳酸酸性比较'));
  // 搜索笔记
  await page.fill('[data-role="kw"]', '碳酸');
  await page.waitForSelector('.note-card:has-text("苯酚与碳酸酸性比较")');
  console.log('[ok] 笔记新建、展示与搜索');

  // 9. 模拟考试：设置 → 作答 → 答题卡 → 交卷 → 报告
  await page.goto(BASE + '#/exam/setup');
  await page.waitForSelector('[data-act="start"]');
  // 只保留单选题，保证后面的选项点击稳定
  for (let guard = 0; guard < 10; guard++) {
    const other = page.locator('.type-check input:checked:not([value="single"])').first();
    if ((await other.count()) === 0) break;
    await other.evaluate((el) => el.click());
    await page.waitForTimeout(120);
  }
  // 题量改成 5，时长选 20 分钟
  await page.fill('[data-role="count"]', '5');
  await page.locator('[data-role="count"]').blur();
  await page.waitForTimeout(150);
  await page.click('[data-duration="20"]');
  await page.waitForTimeout(100);
  await page.click('[data-act="start"]');
  await page.waitForURL(/#\/exam\/run/);
  await page.waitForSelector('.qcard');
  assert.ok((await page.locator('.focus-title').innerText()).includes('1 / 5'));
  assert.ok((await page.locator('[data-role="timer"]').innerText()).includes(':'));

  // 答题卡初始为 5 个格子
  await page.click('[data-act="sheet"]');
  await page.waitForSelector('.sheet-grid');
  assert.equal(await page.locator('.sheet-cell').count(), 5);
  await page.click('.modal [data-close]');
  await page.waitForSelector('.modal-backdrop', { state: 'detached' });

  // 第 1 题选 A，下一题，第 2 题选 B，标记
  await page.click('.opt[data-opt="A"]');
  await page.click('[data-act="next"]');
  await page.waitForFunction(() => document.querySelector('.focus-title').textContent.includes('2 / 5'));
  await page.click('.opt[data-opt="B"]');
  await page.click('[data-act="flag"]');
  await page.waitForSelector('[data-act="flag"].active');
  // 答题卡：2 个已答、1 个已标记
  await page.click('[data-act="sheet"]');
  await page.waitForSelector('.sheet-grid');
  assert.equal(await page.locator('.sheet-cell.answered').count(), 2);
  assert.equal(await page.locator('.sheet-cell.flagged').count(), 1);
  // 从答题卡跳到第 5 题
  await page.click('.sheet-cell[data-jump="4"]');
  await page.waitForFunction(() => document.querySelector('.focus-title').textContent.includes('5 / 5'));
  // 交卷
  await page.click('.bottom-bar [data-act="submit"]');
  await page.waitForSelector('.modal-center');
  const confirmText = await page.locator('.modal-center').innerText();
  assert.ok(confirmText.includes('未作答'), '应提示未作答题数：' + confirmText);
  await page.click('.modal-center [data-act="ok"]');
  await page.waitForURL(/#\/exam\/result/);
  await page.waitForSelector('.score-big');
  const resultText = await page.locator('.result-hero').innerText();
  assert.ok(/客观题/.test(resultText));
  assert.equal(await page.locator('.res-item').count(), 5, '应逐题回顾 5 题');
  console.log('[ok] 模拟考试全流程：' + (await page.locator('.score-big').innerText()).replace(/\s+/g, ''));

  // 10. 交卷后：错题本增加（未答对 4 题 + 之前 1 题）
  await page.goto(BASE + '#/wrong');
  await page.waitForSelector('.list-item');
  const wrongCount = await page.locator('.list-item').count();
  assert.ok(wrongCount >= 4, '错题本应包含考试错题，当前 ' + wrongCount);
  console.log('[ok] 错题本累计 ' + wrongCount + ' 题');

  // 11. 刷新持久化
  await page.goto(BASE + '#/home');
  await page.reload();
  await page.waitForFunction(() => window.__tilianReady === true);
  await page.waitForSelector('.hero-stats');
  const heroAfter = await page.locator('.hero-stats').innerText();
  assert.ok(heroAfter.includes('32'), '刷新后题库仍在：' + heroAfter.replace(/\n/g, ' '));
  const hasContinue = await page.locator('.continue-card').count();
  assert.ok(hasContinue >= 1, '首页应显示继续练习/考试入口');
  console.log('[ok] 刷新后数据与进度仍在');

  // 12. 无脚本错误
  const realErrors = errors.filter((e) => !e.includes('favicon') && !e.includes('ServiceWorker'));
  assert.deepEqual(realErrors, [], '不应有控制台错误：\n' + realErrors.join('\n'));
  console.log('[ok] 无控制台错误');

  await browser.close();
  console.log('\n全部端到端检查通过');
}

main().catch((err) => {
  console.error('\nE2E 失败：', err);
  process.exit(1);
});
