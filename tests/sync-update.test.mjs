// 过期题库升级单测：同家族题库版本比较、原地替换并保留错题/笔记/记录/会话映射、自动同步只更新过期题库
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeData, summarize, bankFamilyKey, isBankNewer } from '../assets/js/sync.js';

const oldQ = (bankId, seq, stemText, extra = {}) => ({
  id: `${bankId}-${seq}`,
  bankId,
  seq,
  type: 'single',
  stemHtml: `<p>${stemText}</p>`,
  stemText,
  options: [{ label: 'A', text: `${stemText}-A` }, { label: 'B', text: `${stemText}-B` }],
  answer: ['A'],
  analysisHtml: '',
  analysisText: '',
  chapter: '',
  hash: `h${seq}`,
  ...extra,
});

function localOld() {
  const bank = {
    id: 'bankOld', name: '药理学 · 去重版', sourceFile: '药理.html', createdAt: 100, count: 2,
    typeCounts: { single: 2 }, chapters: [], adapter: 'merged-v1',
  };
  return {
    banks: [bank],
    questions: [oldQ('bankOld', 1, '甲题'), oldQ('bankOld', 2, '乙题')],
    wrong: [{ questionId: 'bankOld-2', bankId: 'bankOld', wrongCnt: 2, rightStreak: 1, mastered: false, firstWrongAt: 1, lastWrongAt: 2 }],
    notes: [{ id: 'note-1', questionId: 'bankOld-2', bankId: 'bankOld', content: '我的笔记', createdAt: 1, updatedAt: 2 }],
    attempts: [{ id: 'att-1', questionId: 'bankOld-1', mode: 'practice', answer: ['A'], correct: true, createdAt: 1 }],
    exams: [{ id: 'exam-1', bankId: 'bankOld', items: [{ qid: 'bankOld-1', selected: 'A', correct: true }] }],
    meta: [],
    sessions: {
      practice: { bankId: 'bankOld', queue: ['bankOld-1', 'bankOld-2'], idx: 1, answers: { 'bankOld-1': { submitted: true, correct: true } }, done: false },
    },
  };
}

function incomingNew(createdAt = 200) {
  const bank = {
    id: 'bankNew', name: '药理学题库（去重版）', sourceFile: '药理学.html', createdAt, count: 2,
    typeCounts: { single: 2 }, chapters: [], knowledgeCount: 2, adapter: 'merged-v1',
  };
  return {
    banks: [bank],
    questions: [
      oldQ('bankNew', 1, '甲题', { knowledge: '药效学 · 激动药与拮抗药' }),
      oldQ('bankNew', 2, '乙题', { knowledge: '药动学 · 吸收' }),
    ],
    wrong: [{ questionId: 'bankNew-2', bankId: 'bankNew', wrongCnt: 9, mastered: true, firstWrongAt: 9, lastWrongAt: 9 }],
    notes: [],
    attempts: [],
    exams: [],
    meta: [],
    sessions: {},
  };
}

test('题库家族键：旧标题「药理学 · 去重版」与新标题「药理学题库（去重版）」视为同一份题库', () => {
  assert.equal(bankFamilyKey({ name: '药理学 · 去重版' }), bankFamilyKey({ name: '药理学题库（去重版）' }));
  assert.equal(bankFamilyKey({ name: '有机化学题库（去重版·题目与答案分离）' }), bankFamilyKey({ name: '有机化学 · 去重版' }));
  assert.notEqual(bankFamilyKey({ name: '药理学 · 去重版' }), bankFamilyKey({ name: '药理学 · 完整版' }));
});

test('过期题库升级：原地替换本机同家族旧题库，保留 bankId 并把错题/笔记/作答/考试/会话改指向新题', () => {
  const { data, writes, summary } = mergeData(localOld(), incomingNew(200));
  assert.equal(summary.banksUpdated, 1);
  assert.equal(summary.banksAdded, 0);
  assert.equal(data.banks.length, 1);
  assert.equal(data.banks[0].id, 'bankOld');
  assert.equal(data.banks[0].name, '药理学题库（去重版）');
  assert.equal(data.banks[0].knowledgeCount, 2);
  assert.equal(data.questions.length, 2);
  assert.ok(data.questions.every((q) => q.knowledge && q.bankId === 'bankOld'));
  assert.deepEqual(writes.questionsDeleted, ['bankOld-1', 'bankOld-2'], '应删除本机旧题目记录');
  assert.equal(writes.questions.length, 2);
  const newId1 = data.questions.find((q) => q.stemText === '甲题').id;
  const newId2 = data.questions.find((q) => q.stemText === '乙题').id;
  assert.notEqual(newId1, 'bankOld-1', '新题目 id 不应复用旧 id，避免错题串题');
  assert.deepEqual(writes.wrongDeleted, ['bankOld-2']);
  assert.equal(data.wrong[0].questionId, newId2);
  assert.equal(data.wrong[0].wrongCnt, 9, '错题已改指向新题，并与对端错题正常合并');
  assert.equal(data.notes[0].questionId, newId2);
  assert.equal(data.attempts[0].questionId, newId1);
  assert.equal(data.exams[0].items[0].qid, newId1);
  assert.deepEqual(data.sessions.practice.queue, [newId1, newId2]);
  assert.deepEqual(Object.keys(data.sessions.practice.answers), [newId1]);
  assert.match(summarize(summary), /更新过期题库 1 个/);
});

test('本机题库较新（已有知识点）时不被对端旧题库覆盖，也不重复新增题库', () => {
  const local = localOld();
  local.banks[0].knowledgeCount = 2;
  local.questions[0].knowledge = '药效学 · 激动药与拮抗药';
  local.questions[1].knowledge = '药动学 · 吸收';
  const oldIncoming = incomingNew(300);
  delete oldIncoming.banks[0].knowledgeCount;
  oldIncoming.questions.forEach((q) => { delete q.knowledge; });
  const { data, summary } = mergeData(local, oldIncoming);
  assert.equal(summary.banksUpdated, 0);
  assert.equal(summary.banksAdded, 0);
  assert.equal(summary.banksMatched, 1);
  assert.equal(data.banks.length, 1);
  assert.equal(data.questions.length, 2);
  assert.ok(data.questions.every((q) => q.knowledge), '本地知识点标签不应被旧版覆盖丢失');
});

test('自动同步 onlyOutdatedBanks：只更新过期题库，不自动新增题库，也不自动合并对端错题', () => {
  const incoming = incomingNew(200);
  incoming.banks.push({ id: 'bankExtra', name: '全新题库', createdAt: 300, count: 1, knowledgeCount: 1 });
  incoming.questions.push(oldQ('bankExtra', 1, '全新题', { id: 'bankExtra-1', knowledge: '新知识点' }));
  const { data, summary } = mergeData(localOld(), incoming, { onlyOutdatedBanks: true });
  assert.equal(summary.banksUpdated, 1);
  assert.equal(summary.banksAdded, 0);
  assert.equal(data.banks.length, 1, '不应自动新增题库');
  assert.equal(data.wrong.length, 1, '不应合并对端错题');
  assert.equal(data.wrong[0].wrongCnt, 2);
  assert.ok(data.questions.every((q) => q.knowledge));
});

test('同 bankId 内容变化且对端更新时也会升级', () => {
  const local = localOld();
  const incoming = incomingNew(200);
  incoming.banks[0].id = 'bankOld';
  incoming.questions.forEach((q) => { q.bankId = 'bankOld'; });
  const { data, summary } = mergeData(local, incoming);
  assert.equal(summary.banksUpdated, 1);
  assert.equal(data.banks.length, 1);
  assert.equal(data.questions.length, 2);
  assert.ok(data.questions.every((q) => q.knowledge));
});

test('isBankNewer：知识点更多且题量不减时优先，其次看导入时间', () => {
  assert.equal(isBankNewer({ knowledgeCount: 69, createdAt: 10 }, 115, { knowledgeCount: 0, createdAt: 200 }, 115), true);
  assert.equal(isBankNewer({ knowledgeCount: 0, createdAt: 300 }, 115, { knowledgeCount: 69, createdAt: 100 }, 115), false);
  assert.equal(isBankNewer({ knowledgeCount: 69, createdAt: 200 }, 115, { knowledgeCount: 69, createdAt: 100 }, 115), true);
  assert.equal(isBankNewer({ knowledgeCount: 69, createdAt: 100 }, 115, { knowledgeCount: 69, createdAt: 200 }, 115), false);
});
