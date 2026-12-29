// 刷题进度同步：快照导出 / 合并（传输无关），以及同步通道（SyncTransport）接口。
//
// 传送方式（局域网 / 将来的云同步）与数据本身解耦：
//  1. 发送方：buildSnapshot() 生成快照 → JSON 字符串 → 交给某个 SyncTransport.publish()
//  2. 接收方：某个 SyncTransport.pull() 取回 JSON 字符串 → mergeSnapshot() 合并进本机
//
// 云同步预留接口（WebDAV / 自建 HTTP / 任意云盘均可接入，无需改合并逻辑和同步页）：
//  实现下面 SyncTransport 的 5 个方法，然后调用 registerSyncTransport('cloud', () => myCloudTransport)
//  同步页即可通过 getSyncTransport('cloud') / listSyncTransports() 发现并使用它：
//
//    const cloudTransport = {
//      id: 'cloud',
//      title: '云同步（WebDAV）',
//      isAvailable: () => true,                       // 当前环境是否可用（比如已配置账号）
//      async publish(snapshotText, hooks) { ... },    // 作为发送方：上传快照（hooks.onProgress(n,total) 可选）
//      async discover() { return [{ id, name, detail }]; }, // 作为接收方：列出云端可拉取的快照
//      async pull(peer) { return snapshotText; },     // 作为接收方：下载快照文本（JSON 字符串）
//      stop() { ... },                                // 取消共享/清理资源（切走页面时调用）
//    };
//
//  云通道需要网络权限（AndroidManifest 已随局域网互传一起声明 INTERNET），
//  原生侧建议复用 MainActivity 里现成的「文件分块 → JS 读取」桥（__sync/ 路径）或新增云桥方法。
import { idb } from './db.js';
import {
  initStore, loadPractice, savePractice, loadExam, saveExamSession,
} from './store.js';
import { uid } from './util.js';

export const SNAPSHOT_APP = 'tilian';
export const SNAPSHOT_VERSION = 1;
const STORES = ['banks', 'questions', 'wrong', 'notes', 'attempts', 'exams', 'meta'];

/* ---------------- 同步通道（SyncTransport）注册表 ---------------- */

const transportFactories = new Map();

/**
 * 注册一种同步通道。实现 SyncTransport 接口（见文件顶部注释）后注册即可，
 * 同步页 / 其他调用方只用 getSyncTransport(id) / listSyncTransports()。
 */
export function registerSyncTransport(id, factory) {
  if (!id || typeof factory !== 'function') throw new Error('registerSyncTransport(id, factory) 参数无效');
  transportFactories.set(id, factory);
}

export function getSyncTransport(id) {
  const f = transportFactories.get(id);
  return f ? f() : null;
}

export function listSyncTransports() {
  return Array.from(transportFactories.keys());
}

/* ---------------- 快照：导出 ---------------- */

export function deviceName() {
  try {
    if (typeof window !== 'undefined' && window.TilianNative && typeof window.TilianNative.getDeviceName === 'function') {
      return String(window.TilianNative.getDeviceName() || '');
    }
    if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '')) return 'Android 设备';
    if (typeof navigator !== 'undefined' && navigator.platform) return String(navigator.platform);
  } catch (err) { /* ignore */ }
  return '未知设备';
}

/** 读出本机全部数据（题库、题目、错题本、笔记、作答/考试记录、meta 与当前练习/考试会话） */
export async function buildSnapshot() {
  const lists = await Promise.all(STORES.map((name) => idb.getAll(name)));
  const [banks, questions, wrong, notes, attempts, exams, meta] = lists;
  return {
    app: SNAPSHOT_APP,
    version: SNAPSHOT_VERSION,
    exportedAt: Date.now(),
    device: deviceName(),
    data: {
      banks,
      questions,
      wrong,
      notes,
      attempts,
      exams,
      meta,
      sessions: {
        practice: loadPractice(),
        exam: loadExam(),
      },
    },
  };
}

export async function exportSnapshotText() {
  return JSON.stringify(await buildSnapshot());
}

/* ---------------- 快照：解析与校验 ---------------- */

export function parseSnapshot(input) {
  let snap = input;
  if (typeof input === 'string') {
    try {
      snap = JSON.parse(input);
    } catch (err) {
      throw new Error('同步数据不是有效的 JSON');
    }
  }
  if (!snap || snap.app !== SNAPSHOT_APP || !snap.data) {
    throw new Error('不是题炼的同步数据，无法合并');
  }
  if ((snap.version || 0) > SNAPSHOT_VERSION) {
    throw new Error('同步数据的版本比本机新，请先升级题炼');
  }
  return snap;
}

/* ---------------- 合并（纯函数，方便单测） ---------------- */

function questionFingerprint(bankId, qsByBank) {
  const qs = (qsByBank.get(bankId) || []).slice().sort((a, b) => (a.seq || 0) - (b.seq || 0));
  let h = 2166136261 >>> 0;
  const feed = (s) => {
    const str = String(s == null ? '' : s);
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= 31;
    h = Math.imul(h, 16777619) >>> 0;
  };
  feed(qs.length);
  for (const q of qs) {
    feed(q.type);
    feed(q.stemText);
    feed((q.options || []).map((o) => `${o.label || ''}:${o.text || ''}`).join('\u0001'));
  }
  return `${h.toString(16)}:${qs.length}`;
}

/**
 * 把对端快照的数据合并进本机数据（不写库，返回合并结果与需要写入的记录）。
 * 规则：
 *  - 两台设备各自导入的同一份题库（id 不同）按题目内容指纹自动对齐，不会重复；
 *  - 对端独有的题库原样加入；错题本按题目对齐后取错误次数较大者并保留已掌握标记；
 *  - 笔记按题目对齐，内容以更新时间较新的为准；作答记录 / 考试记录按 id 去重后并入；
 *  - 进行中的练习 / 考试会话：本机没有或已结束、或对端进度更靠后时采用对端的。
 */
export function mergeData(local, incoming) {
  const out = {
    banks: Array.isArray(local.banks) ? local.banks.slice() : [],
    questions: Array.isArray(local.questions) ? local.questions.slice() : [],
    wrong: Array.isArray(local.wrong) ? local.wrong.slice() : [],
    notes: Array.isArray(local.notes) ? local.notes.slice() : [],
    attempts: Array.isArray(local.attempts) ? local.attempts.slice() : [],
    exams: Array.isArray(local.exams) ? local.exams.slice() : [],
    meta: Array.isArray(local.meta) ? local.meta.slice() : [],
    sessions: Object.assign({}, local.sessions || {}),
  };
  const writes = { banks: [], questions: [], wrong: [], notes: [], attempts: [], exams: [], meta: [] };
  const summary = {
    banksMatched: 0, banksAdded: 0, questionsAdded: 0,
    wrongAdded: 0, wrongUpdated: 0, notesAdded: 0, notesUpdated: 0,
    attemptsAdded: 0, examsAdded: 0, sessionPractice: false, sessionExam: false,
  };
  const inc = incoming || {};

  const localBankById = new Map(out.banks.map((b) => [b.id, b]));
  const localQsByBank = new Map();
  for (const q of out.questions) {
    if (!localQsByBank.has(q.bankId)) localQsByBank.set(q.bankId, []);
    localQsByBank.get(q.bankId).push(q);
  }
  const incQsByBank = new Map();
  for (const q of inc.questions || []) {
    if (!incQsByBank.has(q.bankId)) incQsByBank.set(q.bankId, []);
    incQsByBank.get(q.bankId).push(q);
  }
  const localQSeq = new Map(out.questions.map((q) => [`${q.bankId}#${q.seq}`, q]));
  const localBankFp = new Map();
  for (const b of out.banks) localBankFp.set(questionFingerprint(b.id, localQsByBank), b);

  // 1) 题库匹配 / 新增，并建立 旧题目 id → 本机题目 id 映射
  const bankIdMap = new Map();
  const qidMap = new Map();
  for (const ib of inc.banks || []) {
    let lb = localBankById.get(ib.id) || null;
    if (!lb) {
      const key = questionFingerprint(ib.id, incQsByBank);
      lb = localBankFp.get(key) || null;
    }
    if (lb) {
      bankIdMap.set(ib.id, lb.id);
      summary.banksMatched++;
      for (const iq of incQsByBank.get(ib.id) || []) {
        const lq = localQSeq.get(`${lb.id}#${iq.seq}`);
        if (lq) qidMap.set(iq.id, lq.id);
      }
    } else {
      bankIdMap.set(ib.id, ib.id);
      summary.banksAdded++;
      out.banks.push(ib);
      writes.banks.push(ib);
      localBankById.set(ib.id, ib);
      const list = incQsByBank.get(ib.id) || [];
      for (const iq of list) {
        out.questions.push(iq);
        writes.questions.push(iq);
        qidMap.set(iq.id, iq.id);
      }
      summary.questionsAdded += list.length;
    }
  }
  const mapQid = (qid) => (qid ? (qidMap.get(qid) || null) : null);
  const finalQById = new Map(out.questions.map((q) => [q.id, q]));

  // 2) 错题本
  const wrongByQid = new Map(out.wrong.map((w) => [w.questionId, w]));
  for (const rw of inc.wrong || []) {
    const qid = mapQid(rw.questionId);
    if (!qid || !finalQById.has(qid)) continue;
    const fq = finalQById.get(qid);
    const lw = wrongByQid.get(qid);
    if (!lw) {
      const rec = Object.assign({}, rw, { questionId: qid, bankId: fq.bankId });
      out.wrong.push(rec);
      wrongByQid.set(qid, rec);
      writes.wrong.push(rec);
      summary.wrongAdded++;
    } else {
      const merged = Object.assign({}, lw, {
        questionId: qid,
        bankId: fq.bankId,
        wrongCnt: Math.max(lw.wrongCnt || 0, rw.wrongCnt || 0),
        rightStreak: (rw.lastRightAt || 0) > (lw.lastRightAt || 0) ? (rw.rightStreak || 0) : (lw.rightStreak || 0),
        mastered: !!(lw.mastered || rw.mastered),
        firstWrongAt: Math.min(lw.firstWrongAt || Infinity, rw.firstWrongAt || Infinity),
        lastWrongAt: Math.max(lw.lastWrongAt || 0, rw.lastWrongAt || 0),
      });
      if (rw.lastRightAt || lw.lastRightAt) merged.lastRightAt = Math.max(lw.lastRightAt || 0, rw.lastRightAt || 0);
      if (!isFinite(merged.firstWrongAt)) delete merged.firstWrongAt;
      const idx = out.wrong.indexOf(lw);
      if (idx >= 0) out.wrong[idx] = merged; else out.wrong.push(merged);
      wrongByQid.set(qid, merged);
      writes.wrong.push(merged);
      summary.wrongUpdated++;
    }
  }

  // 3) 笔记（题目笔记按题目对齐；独立笔记按 id）
  const noteByQid = new Map();
  const noteById = new Map();
  for (const n of out.notes) {
    noteById.set(n.id, n);
    if (n.questionId) noteByQid.set(n.questionId, n);
  }
  for (const rn of inc.notes || []) {
    if (rn.questionId) {
      const qid = mapQid(rn.questionId);
      if (!qid || !finalQById.has(qid)) continue;
      const fq = finalQById.get(qid);
      const ln = noteByQid.get(qid);
      if (!ln) {
        const rec = Object.assign({}, rn, { questionId: qid, bankId: fq.bankId });
        if (noteById.has(rec.id)) rec.id = uid('note');
        out.notes.push(rec);
        noteByQid.set(qid, rec);
        noteById.set(rec.id, rec);
        writes.notes.push(rec);
        summary.notesAdded++;
      } else if ((rn.updatedAt || 0) > (ln.updatedAt || 0) && rn.content !== ln.content) {
        const merged = Object.assign({}, ln, { content: rn.content, updatedAt: rn.updatedAt, bankId: fq.bankId });
        const idx = out.notes.indexOf(ln);
        if (idx >= 0) out.notes[idx] = merged; else out.notes.push(merged);
        noteByQid.set(qid, merged);
        noteById.set(merged.id, merged);
        writes.notes.push(merged);
        summary.notesUpdated++;
      }
    } else {
      const ln = noteById.get(rn.id);
      if (!ln) {
        const rec = Object.assign({}, rn);
        if (rec.bankId) rec.bankId = bankIdMap.get(rec.bankId) || null;
        out.notes.push(rec);
        noteById.set(rec.id, rec);
        writes.notes.push(rec);
        summary.notesAdded++;
      } else if ((rn.updatedAt || 0) > (ln.updatedAt || 0) && rn.content !== ln.content) {
        const merged = Object.assign({}, ln, { content: rn.content, updatedAt: rn.updatedAt });
        const idx = out.notes.indexOf(ln);
        if (idx >= 0) out.notes[idx] = merged; else out.notes.push(merged);
        noteById.set(merged.id, merged);
        writes.notes.push(merged);
        summary.notesUpdated++;
      }
    }
  }

  // 4) 作答记录 / 考试记录 / meta
  const attemptIds = new Set(out.attempts.map((a) => a.id));
  for (const ra of inc.attempts || []) {
    const qid = mapQid(ra.questionId);
    if (!qid || !finalQById.has(qid)) continue;
    if (attemptIds.has(ra.id)) continue;
    const rec = Object.assign({}, ra, { questionId: qid });
    out.attempts.push(rec);
    attemptIds.add(rec.id);
    writes.attempts.push(rec);
    summary.attemptsAdded++;
  }

  const examIds = new Set(out.exams.map((e) => e.id));
  for (const re of inc.exams || []) {
    if (examIds.has(re.id)) continue;
    const bankId = bankIdMap.get(re.bankId);
    if (!bankId) continue;
    const items = [];
    for (const it of re.items || []) {
      const qid = mapQid(it.qid);
      if (qid) items.push(Object.assign({}, it, { qid }));
    }
    const rec = Object.assign({}, re, { bankId, items });
    out.exams.push(rec);
    examIds.add(rec.id);
    writes.exams.push(rec);
    summary.examsAdded++;
  }

  const metaKeys = new Set(out.meta.map((m) => m.k));
  for (const rm of inc.meta || []) {
    if (metaKeys.has(rm.k)) continue;
    out.meta.push(rm);
    metaKeys.add(rm.k);
    writes.meta.push(rm);
  }

  // 5) 进行中的练习 / 考试会话
  const remapSession = (rs) => {
    if (!rs || !Array.isArray(rs.queue) || !rs.queue.length) return null;
    const bankId = bankIdMap.get(rs.bankId);
    if (!bankId) return null;
    const queue = [];
    for (const qid of rs.queue) {
      const lq = mapQid(qid);
      if (!lq) return null;
      queue.push(lq);
    }
    const answers = {};
    for (const [qid, a] of Object.entries(rs.answers || {})) {
      const lq = mapQid(qid);
      if (lq) answers[lq] = a;
    }
    return Object.assign({}, rs, { bankId, queue, answers });
  };

  const remotePs = inc.sessions && inc.sessions.practice ? remapSession(inc.sessions.practice) : null;
  if (remotePs) {
    const localPs = out.sessions.practice;
    const adopt = !localPs || localPs.done
      || (localPs.bankId === remotePs.bankId && (remotePs.idx || 0) > (localPs.idx || 0));
    if (adopt) {
      out.sessions.practice = remotePs;
      summary.sessionPractice = true;
    }
  }
  const remoteEs = inc.sessions && inc.sessions.exam ? remapSession(inc.sessions.exam) : null;
  if (remoteEs) {
    const localEs = out.sessions.exam;
    const adopt = !localEs || localEs.submitted
      || (localEs.bankId === remoteEs.bankId && (remoteEs.idx || 0) > (localEs.idx || 0));
    if (adopt) {
      out.sessions.exam = remoteEs;
      summary.sessionExam = true;
    }
  }

  return { data: out, writes, summary };
}

/** 把对端快照文本（或解析后的对象）合并进本机 IndexedDB，并刷新内存状态 */
export async function mergeSnapshot(input) {
  const snap = parseSnapshot(input);
  const lists = await Promise.all(STORES.map((name) => idb.getAll(name)));
  const [banks, questions, wrong, notes, attempts, exams, meta] = lists;
  const local = {
    banks, questions, wrong, notes, attempts, exams, meta,
    sessions: { practice: loadPractice(), exam: loadExam() },
  };
  const { data, writes, summary } = mergeData(local, snap.data || {});
  if (writes.banks.length) await idb.putMany('banks', writes.banks);
  if (writes.questions.length) await idb.putMany('questions', writes.questions);
  if (writes.wrong.length) await idb.putMany('wrong', writes.wrong);
  if (writes.notes.length) await idb.putMany('notes', writes.notes);
  if (writes.attempts.length) await idb.putMany('attempts', writes.attempts);
  if (writes.exams.length) await idb.putMany('exams', writes.exams);
  if (writes.meta.length) await idb.putMany('meta', writes.meta);
  if (summary.sessionPractice && data.sessions.practice) savePractice(data.sessions.practice);
  if (summary.sessionExam && data.sessions.exam) saveExamSession(data.sessions.exam);
  await initStore();
  return summary;
}

/** 同步结果文字摘要（给同步页 / 将来的云同步共用） */
export function summarize(s) {
  const parts = [];
  if (s.banksMatched) parts.push(`匹配题库 ${s.banksMatched} 个`);
  if (s.banksAdded) parts.push(`新增题库 ${s.banksAdded} 个（${s.questionsAdded} 题）`);
  if (s.wrongAdded) parts.push(`新增错题 ${s.wrongAdded} 条`);
  if (s.wrongUpdated) parts.push(`合并错题 ${s.wrongUpdated} 条`);
  if (s.notesAdded || s.notesUpdated) parts.push(`笔记 +${s.notesAdded} / 更新 ${s.notesUpdated}`);
  if (s.attemptsAdded) parts.push(`作答记录 +${s.attemptsAdded}`);
  if (s.examsAdded) parts.push(`考试记录 +${s.examsAdded}`);
  if (s.sessionPractice || s.sessionExam) parts.push('进行中的进度已同步');
  return parts.length ? parts.join('；') : '没有需要合并的新内容';
}