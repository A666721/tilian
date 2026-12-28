// 扫描桌面「期末复习题库」HTML 并打印解析统计（本地核对用）
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://appassets.androidplatform.net/' });
globalThis.DOMParser = dom.window.DOMParser;
globalThis.document = dom.window.document;
globalThis.Node = dom.window.Node;

const { parseBankHtml } = await import('../assets/js/parser.js');

const root = process.env.FENMO_DIR || 'C:/Users/ding/Desktop/期末复习题库';
const dirs = readdirSync(root).filter((d) => d.endsWith('_按题型合并'));
const pick = process.argv[2] || '去重版';
for (const d of dirs) {
  const files = readdirSync(join(root, d)).filter((f) => f.endsWith('.html') && f.includes(pick));
  for (const f of files) {
    const p = join(root, d, f);
    const html = readFileSync(p, 'utf8');
    const t0 = Date.now();
    try {
      const res = parseBankHtml(html, f);
      const counts = {};
      const noAns = { total: 0, byType: {} };
      for (const q of res.questions) {
        counts[q.type] = (counts[q.type] || 0) + 1;
        if (!q.answer.length) { noAns.total += 1; noAns.byType[q.type] = (noAns.byType[q.type] || 0) + 1; }
      }
      console.log(`\n== ${d} | ${(statSync(p).size / 1024).toFixed(0)}KB | ${Date.now() - t0}ms`);
      console.log(`   adapter=${res.adapter} title=${res.title}`);
      console.log(`   parsed=${res.questions.length} types=${JSON.stringify(counts)} noAnswer=${JSON.stringify(noAns)} skipped=${res.skipped.length} dup=${res.duplicates}`);
      const reasons = {};
      for (const s of res.skipped) { const k = (s.reason || '').replace(/\d+/g, 'N').slice(0, 24); reasons[k] = (reasons[k] || 0) + 1; }
      console.log('   skipReasons=' + JSON.stringify(reasons));
      if (process.env.SHOW_SKIP) for (const s of res.skipped.slice(0, 12)) console.log('     -', s.reason, '|', s.preview);
      if (process.env.SHOW_Q) {
        const sample = res.questions.filter((q) => q.type === 'term' || !q.answer.length).slice(0, 2);
        for (const q of sample) console.log('     sample:', JSON.stringify({ type: q.type, stem: q.stemText.slice(0, 30), options: q.options.length, answer: q.answer, note: q.answerNote, analysis: q.analysisText.slice(0, 30) }));
      }
    } catch (e) {
      console.log(`\n== ${d} | ${f} FAILED: ${e.message}`);
    }
  }
}
