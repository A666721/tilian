import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFixture } from './helpers.mjs';
import { parseBankHtml } from '../assets/js/parser.js';
import { tokenize, buildIndex, search, highlight, parseQuery } from '../assets/js/search.js';

function sampleIndex() {
  const res = parseBankHtml(readFixture('sample/sample-bank.html'), 'sample-bank.html');
  const docs = res.questions.map((q, i) => ({
    id: 'q' + (i + 1),
    bankId: 'b1',
    type: q.type,
    stemText: q.stemText,
    options: q.options.map((o) => ({ label: o.label, text: o.text })),
  }));
  return { index: buildIndex(docs), res };
}

test('tokenize：中文 bigram、英文整词、去空白', () => {
  assert.deepEqual(tokenize('乙烯使溴水褪色'), ['乙烯', '烯使', '使溴', '溴水', '水褪', '褪色']);
  assert.deepEqual(tokenize('NaHCO3 溶液'), ['nahco3', '溶液']);
  assert.deepEqual(tokenize('a'), ['a']);
});

test('搜索题干与选项都能命中', () => {
  const { index } = sampleIndex();

  const byStem = search(index, '沸点');
  assert.equal(byStem.length, 1);
  assert.equal(byStem[0].inStem, true);
  assert.equal(byStem[0].options.length, 0);

  // 「正戊烷」只出现在选项 A，不在题干里
  const byOption = search(index, '正戊烷');
  assert.equal(byOption.length, 1);
  assert.equal(byOption[0].inStem, false);
  assert.deepEqual(byOption[0].options, ['A']);

  // 选项命中优先度低于题干命中：搜索「乙醇」至少命中多题
  const ethanol = search(index, '乙醇');
  assert.ok(ethanol.length >= 4);
  // 题干命中排在只有选项命中的前面
  assert.equal(ethanol[0].inStem, true);
});

test('多关键词按空格分词，需同时满足', () => {
  const { index } = sampleIndex();
  const r = search(index, '乙烯 溴水');
  assert.ok(r.length >= 1);
  const top = r[0];
  assert.equal(top.inStem, true);
  assert.ok(top.options.includes('A') || top.options.includes('B'));
});

test('bigram 误命中会被短语校验过滤', () => {
  const index = buildIndex([
    { id: 'x1', stemText: '碳碳双键完全相同', options: [] },
  ]);
  // 「碳双键」的 bigram 全在原文里，但原文并不连续包含「碳双键」
  const idx2 = buildIndex([{ id: 'x2', stemText: '这里有碳双键', options: [] }]);
  assert.equal(search(idx2, '碳双键').length, 1);
  // 构造真正的误命中场景：两个 token 都在，但短语不连续
  const idx3 = buildIndex([{ id: 'x3', stemText: '甲乙丙丁', options: [] }]);
  assert.deepEqual(tokenize('甲乙丁'), ['甲乙', '乙丁']);
  assert.equal(search(idx3, '甲乙丁').length, 0);
  // 正常连续查询可命中
  assert.equal(search(idx3, '乙丙').length, 1);
  assert.equal(index.size, 1);
});

test('搜索范围过滤', () => {
  const { index } = sampleIndex();
  const none = search(index, '乙烯', { filter: () => false });
  assert.equal(none.length, 0);
  const onlyJudge = search(index, '乙烯', { filter: (d) => d.type === 'judge' });
  assert.ok(onlyJudge.length >= 1);
  assert.ok(onlyJudge.every((h) => h.id !== 'q1'));
});

test('高亮：命中包 mark，其余内容转义', () => {
  const out = highlight('乙烯使溴水褪色 <b>', ['溴水']);
  assert.ok(out.includes('<mark>溴水</mark>'));
  assert.ok(out.includes('&lt;b&gt;'));
  assert.ok(!out.includes('<b>'));
  const plain = highlight('<script>', []);
  assert.equal(plain, '&lt;script&gt;');
});

test('parseQuery 限制短语数量', () => {
  assert.deepEqual(parseQuery('  乙烯   溴水 '), ['乙烯', '溴水']);
  assert.equal(parseQuery('a b c d e f g h i').length, 6);
});
