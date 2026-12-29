// 同步核心单测：快照校验、题库指纹对齐、错题/笔记/记录/会话合并、SyncTransport 注册表
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_VERSION, parseSnapshot, mergeData, summarize, registerSyncTransport, getSyncTransport,
  listSyncTransports,
} from '../assets/js/sync.js';
import '../assets/js/sync-lan.js';

const q = (bankId, seq, stemText, type = 'single') => ({
  id: `${bankId}-${seq}`,
  bankId,
  seq,
  type,
  stemHtml: `<p>${stemText}</p>`,
  stemText,
  options: [{ label: 'A', text: `${stemText}-A` }, { label: 'B', text: `${stemText}-B` }],
  answer: 'A',
  analysisHtml: '',
  analysisText: '',
  chapter: '第一章',
  hash: `h${seq}`,
});

function baseLocal() {
  const bankA = {
    id: 'bankA', name: '第一章', sourceFile: 'a.html', createdAt: 1, count: 2,
    typeCounts: { single: 2 }, chapters: ['第一章'], adapter: 'generic',
  };
  return {
    banks: [bankA],
    questions: [q('bankA', 1, '甲题'), q('bankA', 2, '乙题')],
    wrong: [{
      questionId: 'bankA-2', bankId: 'bankA', wrongCnt: 3, rightStreak: 1, mastered: false,
      firstWrongAt: 100, lastWrongAt: 200, lastRightAt: 250,
    }],
    notes: [{
      id: 'note-q2', questionId: 'bankA-2', bankId: 'bankA', content: '旧笔记', createdAt: 10, updatedAt: 20,
    }, {
      id: 'note-solo', questionId: null, bankId: null, content: '独立笔记', createdAt: 10, updatedAt: 20,
    }],
    attempts: [{ id: 'att-local', createdAt: 50, questionId: 'bankA-1', mode: 'practice', answer: '"A"', correct: true, elapsedMs: 10 }],
    exams: [],
    meta: [{ k: 'x', v: 1 }],
    sessions: {},
  };
}

function incomingSameBank() {
  const bankB = {
    id: 'bankB', name: '第一章', sourceFile: 'a.html', createdAt: 5, count: 2,
    typeCounts: { single: 2 }, chapters: ['第一章'], adapter: 'generic',
  };
  return {
    banks: [bankB],
    questions: [q('bankB', 1, '甲题'), q('bankB', 2, '乙题')],
    wrong: [{
      questionId: 'bankB-2', bankId: 'bankB', wrongCnt: 5, rightStreak: 2, mastered: true,
      firstWrongAt: 50, lastWrongAt: 300, lastRightAt: 400,
    }],
    notes: [
      { id: 'note-r2', questionId: 'bankB-2', bankId: 'bankB', content: '新笔记', createdAt: 15, updatedAt: 30 },
      { id: 'note-r1', questionId: 'bankB-1', bankId: 'bankB', content: '第一题笔记', createdAt: 15, updatedAt: 16 },
      { id: 'note-solo-2', questionId: null, bankId: 'bankB', content: '独立笔记2', createdAt: 1, updatedAt: 99 },
    ],
    attempts: [
      { id: 'att-local', createdAt: 50, questionId: 'bankB-1', mode: 'practice', answer: '"A"', correct: true, elapsedMs: 10 },
      { id: 'att-remote', createdAt: 60, questionId: 'bankB-2', mode: 'practice', answer: '"B"', correct: false, elapsedMs: 20 },
    ],
    exams: [{
      id: 'exam-r1', bankId: 'bankB', title: '模拟卷', durationMin: 30, startedAt: 1, submittedAt: 2,
      durationMs: 1000, total: 2, objective: 2, selfCount: 0, answered: 2, correctCount: 1, score: 50,
      items: [{ qid: 'bankB-1', selected: 'A', correct: true }, { qid: 'bankB-2', selected: 'B', correct: false }],
    }],
    meta: [{ k: 'x', v: 2 }, { k: 'y', v: 3 }],
    sessions: {},
  };
}

test('parseSnapshot 校验数据来源与版本', () => {
  assert.throws(() => parseSnapshot('not json'), /不是有效的 JSON/);
  assert.throws(() => parseSnapshot(JSON.stringify({ app: 'other', data: {} })), /不是题炼的同步数据/);
  assert.throws(() => parseSnapshot({ app: 'tilian', version: SNAPSHOT_VERSION + 1, data: {} }), /版本比本机新/);
  const snap = parseSnapshot({ app: 'tilian', version: 1, data: { banks: [] } });
  assert.equal(snap.app, 'tilian');
});

test('同内容不同 bankId 的题库按指纹对齐，错题/笔记/作答/考试全部映射到本机题目', () => {
  const { data, writes, summary } = mergeData(baseLocal(), incomingSameBank());
  assert.equal(summary.banksMatched, 1);
  assert.equal(summary.banksAdded, 0);
  assert.equal(summary.questionsAdded, 0);
  assert.equal(data.banks.length, 1);
  assert.equal(data.questions.length, 2);
  assert.equal(writes.banks.length, 0);
  assert.equal(writes.questions.length, 0);

  // 错题：按本机 qid 合并且取较大错误次数、已掌握标记，id 不重复
  assert.equal(data.wrong.length, 1);
  const w = data.wrong[0];
  assert.equal(w.questionId, 'bankA-2');
  assert.equal(w.bankId, 'bankA');
  assert.equal(w.wrongCnt, 5);
  assert.equal(w.mastered, true);
  assert.equal(w.firstWrongAt, 50);
  assert.equal(w.lastWrongAt, 300);
  assert.equal(w.rightStreak, 2);
  assert.equal(summary.wrongUpdated, 1);
  assert.equal(writes.wrong.length, 1);

  // 笔记：q2 以更新时间较新的对端为准；q1 新增；独立笔记新增且 id 不冲突
  const nq2 = data.notes.find((n) => n.questionId === 'bankA-2');
  assert.equal(nq2.content, '新笔记');
  const nq1 = data.notes.find((n) => n.questionId === 'bankA-1');
  assert.equal(nq1.id, 'note-r1');
  assert.equal(nq1.bankId, 'bankA');
  assert.ok(data.notes.some((n) => n.id === 'note-solo' && n.content === '独立笔记'));
  assert.ok(data.notes.some((n) => n.id === 'note-solo-2'));
  assert.equal(summary.notesUpdated, 1);
  assert.equal(summary.notesAdded, 2);

  // 作答：本机已有的 att-local 去重；对端 att-remote 题目映射到 bankA-2
  assert.equal(data.attempts.length, 2);
  const att = data.attempts.find((a) => a.id === 'att-remote');
  assert.equal(att.questionId, 'bankA-2');

  // 考试：题库映射到 bankA，items 的 qid 映射到本机题目
  assert.equal(data.exams.length, 1);
  assert.equal(data.exams[0].bankId, 'bankA');
  assert.deepEqual(data.exams[0].items.map((it) => it.qid), ['bankA-1', 'bankA-2']);

  // meta：已有 k 保留本机，新 k 并入
  assert.deepEqual(data.meta.find((m) => m.k === 'x'), { k: 'x', v: 1 });
  assert.deepEqual(data.meta.find((m) => m.k === 'y'), { k: 'y', v: 3 });
  assert.match(summarize(summary), /匹配题库 1 个/);
});

test('对端独有的题库整库新增，其错题/考试随题库一起并入', () => {
  const local = baseLocal();
  const extraBank = { id: 'bankX', name: '新题库', sourceFile: 'x.html', createdAt: 9, count: 2, typeCounts: { single: 2 }, chapters: ['一'], adapter: 'generic' };
  const incoming = {
    banks: [extraBank],
    questions: [q('bankX', 1, 'C题'), q('bankX', 2, 'D题')],
    wrong: [{ questionId: 'bankX-1', bankId: 'bankX', wrongCnt: 1, mastered: false, firstWrongAt: 1, lastWrongAt: 2, lastRightAt: 0 }],
    notes: [{ id: 'n-x', questionId: 'bankX-2', bankId: 'bankX', content: 'X笔记', createdAt: 1, updatedAt: 2 }],
    attempts: [{ id: 'a-x', createdAt: 1, questionId: 'bankX-1', mode: 'practice', answer: '"A"', correct: true, elapsedMs: 3 }],
    exams: [{ id: 'e-x', bankId: 'bankX', title: 'X卷', items: [{ qid: 'bankX-1', selected: 'A', correct: true }] }],
    meta: [{ k: 'z', v: 1 }],
    sessions: {},
  };
  const { data, writes, summary } = mergeData(local, incoming);
  assert.equal(summary.banksAdded, 1);
  assert.equal(summary.questionsAdded, 2);
  assert.equal(data.banks.length, 2);
  assert.equal(data.questions.length, 4);
  assert.equal(writes.banks.length, 1);
  assert.equal(writes.questions.length, 2);
  assert.equal(data.wrong.find((w) => w.questionId === 'bankX-1').bankId, 'bankX');
  assert.equal(data.notes.find((n) => n.id === 'n-x').questionId, 'bankX-2');
  assert.equal(data.attempts.length, 2);
  assert.equal(data.exams[0].id, 'e-x');
  assert.equal(data.exams[0].bankId, 'bankX');
  assert.deepEqual(data.exams[0].items.map((it) => it.qid), ['bankX-1']);
});

test('进行中的练习会话：无则采用、本机结束则采用、对端进度更靠后则采用，否则保留', () => {
  const local = baseLocal();
  const remotePractice = (bankId, idx) => ({
    mode: 'order', bankId, types: [], chapter: '', count: 2, title: '练习',
    queue: [`${bankId}-1`, `${bankId}-2`],
    idx, answers: { [`${bankId}-1`]: { selected: 'A', submitted: true, correct: true } },
    done: false, startedAt: 5,
  });
  const incoming = (sessions) => Object.assign(incomingSameBank(), { sessions });

  // 本机无会话 → 采用，且题目映射到本机 qid
  let r = mergeData(local, incoming({ practice: remotePractice('bankB', 1), exam: null }));
  assert.equal(r.summary.sessionPractice, true);
  assert.equal(r.data.sessions.practice.bankId, 'bankA');
  assert.deepEqual(r.data.sessions.practice.queue, ['bankA-1', 'bankA-2']);
  assert.ok(r.data.sessions.practice.answers['bankA-1']);

  // 本机同题库进度更靠后 → 保留本机
  const localAhead = { ...local, sessions: { practice: remotePractice('bankA', 2) } };
  r = mergeData(localAhead, incoming({ practice: remotePractice('bankB', 1) }));
  assert.equal(r.summary.sessionPractice, false);
  assert.equal(r.data.sessions.practice.idx, 2);

  // 对端进度更靠后 → 采用对端
  r = mergeData(localAhead, incoming({ practice: remotePractice('bankB', 1) }));
  assert.equal(r.summary.sessionPractice, false);
  const localMid = { ...local, sessions: { practice: remotePractice('bankA', 0) } };
  r = mergeData(localMid, incoming({ practice: remotePractice('bankB', 1) }));
  assert.equal(r.summary.sessionPractice, true);
  assert.equal(r.data.sessions.practice.idx, 1);

  // 本机已结束（done）→ 采用对端进行中的
  const localDone = { ...local, sessions: { practice: { ...remotePractice('bankA', 2), done: true } } };
  r = mergeData(localDone, incoming({ practice: remotePractice('bankB', 1) }));
  assert.equal(r.summary.sessionPractice, true);

  // 对端题目映射不全 → 整段不采用
  const broken = Object.assign(incoming({}), {
    sessions: { practice: { mode: 'order', bankId: 'bankB', queue: ['bankB-1', 'bankZ-9'], idx: 1, answers: {} } },
  });
  r = mergeData(local, broken);
  assert.equal(r.summary.sessionPractice, false);
});

test('SyncTransport 注册表：局域网通道已注册，云同步可按同一接口接入', () => {
  const ids = listSyncTransports();
  assert.ok(ids.includes('lan'));
  const lan = getSyncTransport('lan');
  assert.equal(lan.id, 'lan');
  assert.equal(lan.title, '同一 Wi-Fi 局域网互传');
  assert.equal(typeof lan.publish, 'function');
  assert.equal(typeof lan.discover, 'function');
  assert.equal(typeof lan.pull, 'function');
  assert.equal(typeof lan.stop, 'function');
  assert.equal(lan.isAvailable(), false); // Node 环境没有 TilianNative 桥

  const cloudStub = { id: 'cloud', title: '云同步（WebDAV）', isAvailable: () => true, publish: async () => ({}), discover: async () => [], pull: async () => '', stop: () => {} };
  registerSyncTransport('cloud', () => cloudStub);
  assert.ok(listSyncTransports().includes('cloud'));
  assert.equal(getSyncTransport('cloud').title, '云同步（WebDAV）');
  assert.equal(getSyncTransport('nope'), null);
});