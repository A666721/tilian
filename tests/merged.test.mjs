// 「按题型合并」格式（期末复习题库）解析测试：样本来自桌面目录，缺失时自动跳过
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import './helpers.mjs';
import { parseBankHtml } from '../assets/js/parser.js';

const ROOT = process.env.FENMO_DIR || 'C:/Users/ding/Desktop/期末复习题库';
const has = existsSync(ROOT);

function load(file) {
  return parseBankHtml(readFileSync(join(ROOT, file), 'utf8'), file.split('/').pop());
}
const countTypes = (qs) => qs.reduce((m, q) => { m[q.type] = (m[q.type] || 0) + 1; return m; }, {});

test('五科去重版：识别为 merged-v1，题量与题型符合预期', { skip: !has && '未找到期末复习题库目录' }, () => {
  const cases = [
    ['分析化学_按题型合并/分析化学题库_按题型合并_去重版.html', '分析化学 · 去重版', 639, 3,
      { single: 330, multiple: 62, judge: 48, fill: 13, short: 4, term: 182 }],
    ['医药数理统计_按题型合并/医药数理统计题库_按题型合并_去重版.html', '医药数理统计 · 去重版', 147, 0,
      { single: 126, multiple: 1, judge: 20 }],
    ['有机化学_按题型合并/有机化学题库_按题型合并_去重版.html', '有机化学 · 去重版', 1297, 143,
      { single: 892, multiple: 17, judge: 233, short: 155 }],
    ['药事管理学_按题型合并/药事管理学题库_按题型合并_去重版.html', '药事管理学 · 去重版', 657, 0,
      { single: 276, multiple: 63, judge: 73, short: 89, term: 156 }],
    ['药理学_按题型合并/药理学题库_按题型合并_去重版.html', '药理学 · 去重版', 1890, 18,
      { single: 1348, multiple: 156, short: 194, term: 192 }],
  ];
  for (const [file, title, parsed, skipped, types] of cases) {
    const res = load(file);
    assert.equal(res.adapter, 'merged-v1', file);
    assert.equal(res.title, title, file);
    assert.equal(res.questions.length, parsed, file + ' 解析题量');
    assert.equal(res.skipped.length, skipped, file + ' 跳过题量');
    assert.deepEqual(countTypes(res.questions), types, file + ' 题型分布');
    for (const q of res.questions) {
      assert.ok(q.stemText, file + ' 题干为空');
      assert.ok(q.hash, file + ' 缺少 hash');
      assert.ok(['single', 'multiple', 'judge', 'fill', 'short', 'term'].includes(q.type));
    }
  }
});

test('字段还原：题干/选项/答案/解析/名词解释/判断题', { skip: !has && '未找到期末复习题库目录' }, () => {
  const res = load('分析化学_按题型合并/分析化学题库_按题型合并_去重版.html');
  const qs = res.questions;

  const q1 = qs.find((q) => q.stemText.includes('固体试样用量为0.1-10mg'));
  assert.equal(q1.type, 'single');
  assert.deepEqual(q1.answer, ['C']);
  assert.equal(q1.options.length, 4);
  assert.equal(q1.options[0].text, '常量分析');
  assert.equal(q1.options[2].text, '微量分析');
  assert.equal(q1.options[2].correct, true);
  assert.equal(q1.options[0].correct, false);
  assert.ok(q1.analysisText.includes('0.1-10mg') || q1.analysisText.includes('微量'));
  assert.ok(!q1.stemText.startsWith('题干：'), '题干前缀要剥掉');

  // 题干内联选项（无标点）："A 滴定完成后B 开始前 C 都可以 D 滴定近终点时"
  const inline = qs.find((q) => q.stemText.includes('间接碘量法中指示剂的加入时间为?'));
  assert.ok(inline, '内联选项题应被恢复');
  assert.deepEqual(inline.options.map((o) => o.label), ['A', 'B', 'C', 'D']);
  assert.deepEqual(inline.options.map((o) => o.text), ['滴定完成后', '开始前', '都可以', '滴定近终点时']);
  assert.deepEqual(inline.answer, ['D']);
  // 另一道内联选项（答案嵌在题干里）："…分类可以分为。 A化学分析和仪器分析B定性分析…"
  const inline2 = qs.find((q) => q.stemText.includes('分析化学按照测定原理来分类可以分为') && q.options.length === 4 && q.options[0].text === '化学分析和仪器分析');
  assert.ok(inline2, '含无标点内联选项的题应被恢复');
  assert.deepEqual(inline2.options.map((o) => o.text), ['化学分析和仪器分析', '定性分析和定量分析', '常量分析和微量分析', '无机分析和有机分析']);
  assert.ok(inline2.answer.length === 1 && inline2.options.some((o) => o.label === inline2.answer[0] && o.correct));

  // 多选 5 个答案字母
  const five = qs.find((q) => q.type === 'multiple' && q.answer.length === 5);
  assert.ok(five, '存在 5 个字母的多选题');
  assert.ok(five.answer.every((l) => five.options.some((o) => o.label === l && o.correct)));

  // 判断：答案 正确/错误 → 对/错，不带选项
  const judge = qs.find((q) => q.type === 'judge');
  assert.ok(['对', '错'].includes(judge.answer[0]));
  assert.equal(judge.options.length, 0);

  // 填空与简答
  const fill = qs.find((q) => q.type === 'fill');
  assert.ok(fill.answer.length >= 1);
  const short = qs.find((q) => q.type === 'short');
  assert.ok(short.answer[0].length > 10);

  // 名词解释：题干来自「名词：xxx」，前缀剥掉
  const term = qs.find((q) => q.type === 'term');
  assert.ok(!term.stemText.startsWith('名词：'));
  assert.ok(term.answer[0].length > 4);
  assert.ok(term.analysisText.length > 4);
});

test('药理「E；B」双问答案归为多选', { skip: !has && '未找到期末复习题库目录' }, () => {
  const res = load('药理学_按题型合并/药理学题库_按题型合并_去重版.html');
  const two = res.questions.filter((q) => q.type === 'multiple' && q.answer.length === 2);
  assert.ok(two.length >= 3, '两问两答的题应转为多选，实际两答案多选数 ' + two.length);
  assert.ok(two.every((q) => q.options.length >= 4 && q.answer.every((l) => q.options.some((o) => o.label === l))));
  // 单选题总量 1369 = 1348 单选 + 3 道双问转多选 + 18 道缺陷跳过
  const single = res.questions.filter((q) => q.type === 'single').length;
  assert.equal(single + 3 + res.skipped.length, 1369);
});

test('有机化学：图片保留、无答案题标记 answerNote、判断题转换', { skip: !has && '未找到期末复习题库目录' }, () => {
  const res = load('有机化学_按题型合并/有机化学题库_按题型合并_去重版.html');
  const qs = res.questions;
  const withImg = qs.filter((q) => /<img\b/i.test(q.stemHtml + q.options.map((o) => o.html).join('') + q.analysisHtml));
  assert.ok(withImg.length > 100, '应保留含图题目，实际 ' + withImg.length);
  const imgCount = qs.reduce((n, q) => n + ((q.stemHtml + q.options.map((o) => o.html).join('') + q.analysisHtml).match(/<img\b/gi) || []).length, 0);
  // 原卷 434 张图：解析成功的题保留 289 张，其余在跳过题（选项为纯图片/无文字选项）里
  assert.ok(imgCount > 250, '图片总数应接近解析成功题所带图片，实际 ' + imgCount);

  const noAns = qs.filter((q) => q.answer.length === 0);
  assert.equal(noAns.length, 55);
  for (const q of noAns) {
    assert.ok(q.answerNote && q.answerNote.length >= 4, '无答案题要有 answerNote：' + q.stemText.slice(0, 20));
    assert.ok(['single', 'judge', 'short'].includes(q.type));
  }
  // 干扰项：脚本被清洗
  assert.ok(!qs.some((q) => /<script/i.test(q.stemHtml + q.analysisHtml)));
});
