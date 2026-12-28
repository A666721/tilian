import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFixture } from './helpers.mjs';
import { parseBankHtml, extractLines, splitInlineOptions } from '../assets/js/parser.js';

test('规范 v1 示例题库：标题、题型数量与字段', () => {
  const res = parseBankHtml(readFixture('sample/sample-bank.html'), 'sample-bank.html');
  assert.equal(res.adapter, 'native-v1');
  assert.equal(res.title, '有机化学基础 · 示例题库');
  assert.equal(res.questions.length, 32);
  const count = (t) => res.questions.filter((q) => q.type === t).length;
  assert.equal(count('single'), 12);
  assert.equal(count('multiple'), 5);
  assert.equal(count('judge'), 7);
  assert.equal(count('fill'), 5);
  assert.equal(count('short'), 3);

  const boiling = res.questions[0];
  assert.equal(boiling.type, 'single');
  assert.deepEqual(boiling.answer, ['A']);
  assert.equal(boiling.options.length, 4);
  assert.equal(boiling.options[0].correct, true);
  assert.equal(boiling.options[1].correct, false);
  assert.match(boiling.analysisText, /色散力/);
  assert.equal(boiling.chapter, '烷烃与烯烃');

  const multi = res.questions.find((q) => q.type === 'multiple');
  assert.deepEqual(multi.answer, ['A', 'C', 'D']);
  assert.equal(multi.options.find((o) => o.label === 'B').correct, false);

  const judge = res.questions.find((q) => q.type === 'judge');
  assert.deepEqual(judge.answer, ['对']);
  assert.equal(judge.options.length, 0);

  const fillAlt = res.questions.find((q) => q.type === 'fill' && q.answer.length === 2);
  assert.deepEqual(fillAlt.answer, ['独特', '特殊']);

  const short = res.questions.find((q) => q.type === 'short');
  assert.ok(short.answer[0].length > 20);
  assert.ok(short.analysisText.length > 10);
});

test('同一文件内重复题会被去重', () => {
  const html = `<section class="quiz-pack" data-title="重复测试">
    <article class="quiz-item" data-type="single"><div class="stem">1+1=?</div>
      <ul class="options"><li data-label="A">1</li><li data-label="B">2</li></ul>
      <div class="answer" data-answer="B">B</div></article>
    <article class="quiz-item" data-type="single"><div class="stem">1+1=?</div>
      <ul class="options"><li data-label="A">1</li><li data-label="B">2</li></ul>
      <div class="answer" data-answer="B">B</div></article>
  </section>`;
  const res = parseBankHtml(html, 'dup.html');
  assert.equal(res.questions.length, 1);
  assert.equal(res.duplicates, 1);
  assert.equal(res.title, '重复测试');
});

test('规范 v1：data-correct 标在选项上、缺 data-answer 也能识别', () => {
  const html = `<div class="quiz-pack" data-title="标记答案">
    <article class="quiz-item" data-type="multiple"><div class="stem">选偶数</div>
      <ul class="options"><li data-label="A">1</li><li data-label="B" data-correct="true">2</li><li data-label="C" data-correct="true">4</li></ul>
    </article></div>`;
  const res = parseBankHtml(html, 'x.html');
  assert.equal(res.questions[0].type, 'multiple');
  assert.deepEqual(res.questions[0].answer, ['B', 'C']);
});

test('规范 v1：脚本与事件属性被清洗', () => {
  const html = `<div class="quiz-pack" data-title="安全">
    <article class="quiz-item" data-type="single"><div class="stem">题干<script>alert(1)</script><span onclick="hack()">正文</span></div>
      <ul class="options"><li data-label="A">甲</li><li data-label="B">乙</li></ul>
      <div class="answer" data-answer="A">A</div>
      <div class="analysis"><img src="https://evil.example/x.png">解析<img src="data:image/png;base64,AAAA"></div>
    </article></div>`;
  const res = parseBankHtml(html, 'x.html');
  const q = res.questions[0];
  assert.ok(!/script/i.test(q.stemHtml));
  assert.ok(!/onclick/i.test(q.stemHtml));
  assert.ok(!/evil\.example/.test(q.analysisHtml));
  assert.ok(/data:image\/png/.test(q.analysisHtml));
  assert.equal(q.stemText, '题干正文');
});

test('启发式：选择题 / 内联选项 / 判断 / 填空', () => {
  const html = `<html><head><title>物理小测</title></head><body>
    <h1>物理小测</h1>
    <div>一、单选题</div>
    <p>1. 光在真空中的传播速度约为（ ）</p>
    <p>A. 3×10^5 km/s</p><p>B. 340 m/s</p><p>C. 1500 m/s</p><p>D. 3×10^8 m/s</p>
    <p>答案：A</p><p>解析：光在真空中的速度约为 3×10^8 m/s。</p>
    <p>2. 下列属于导体的是（ ） A. 橡胶 B. 玻璃 C. 铜 D. 塑料</p>
    <p>【答案】C</p>
    <p>【解析】铜是金属，容易导电。</p>
    <p>3. 声音可以在真空中传播。</p>
    <p>答案：错</p>
    <p>4. 水的化学式是______。</p>
    <p>答案：H2O</p>
  </body></html>`;
  const res = parseBankHtml(html, 'physics.html');
  assert.equal(res.adapter, 'heuristic');
  assert.equal(res.title, '物理小测');
  assert.equal(res.questions.length, 4);
  const [q1, q2, q3, q4] = res.questions;
  assert.equal(q1.type, 'single');
  assert.deepEqual(q1.answer, ['A']);
  assert.equal(q1.options.length, 4);
  assert.match(q1.analysisText, /3×10\^8/);
  assert.equal(q2.options.length, 4);
  assert.deepEqual(q2.answer, ['C']);
  assert.equal(q2.options[2].text, '铜');
  assert.equal(q3.type, 'judge');
  assert.deepEqual(q3.answer, ['错']);
  assert.equal(q4.type, 'fill');
  assert.deepEqual(q4.answer, ['H2O']);
});

test('没有可识别题目时抛出带说明的错误', () => {
  assert.throws(() => parseBankHtml('<html><body><p>只是一段普通文字</p></body></html>', 'a.html'), /没有解析出任何题目|未能稳定识别/);
  assert.throws(() => parseBankHtml('   ', 'a.html'), /文件内容为空/);
});

test('extractLines 与 splitInlineOptions', () => {
  const doc = new DOMParser().parseFromString('<div><p>第一行<br>第二行</p><ul><li>甲</li><li>乙</li></ul></div>', 'text/html');
  assert.deepEqual(extractLines(doc.body), ['第一行', '第二行', '甲', '乙']);

  const sp = splitInlineOptions('下列说法正确的是（ ） A. 甲 B. 乙 C. 丙 D. 丁');
  assert.equal(sp.stem, '下列说法正确的是（ ）');
  assert.equal(sp.options.length, 4);
  assert.equal(sp.options[2].text, '丙');
  assert.equal(splitInlineOptions('没有选项的一句话'), null);
});
