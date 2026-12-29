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
    feed(q.knowledge || ''); // 加了知识点标签的新版题库视为不同内容，触发过期题库升级
  }
  return `${h.toString(16)}:${qs.length}`;
}

/** 题库“同一份题库”的家族键：学科名 + 版本（去重版/完整版），忽略标题里的题库后缀与标点 */
export function bankFamilyKey(bank) {
  if (!bank) return '';
  const raw = String(bank.name || bank.title || '').replace(/\s+/g, '');
  if (!raw) return '';
  const cleaned = raw.replace(/题库/g, '').replace(/[·・]/g, '|').replace(/[（(]/g, '(').replace(/[）)]/g, ')');
  const subject = cleaned.split(/[|(（]/)[0] || '';
  const ver = /去重/.test(cleaned) ? '去重版' : (/完整/.test(cleaned) ? '完整版' : '');
  return ver && subject ? `${subject}|${ver}` : `name:${cleaned}`;
}

function bankUpdatedTime(b) {
  return Number((b && (b.updatedAt || b.createdAt)) || 0);
}

/** 判断同家族题库哪边更新：知识点更多/题量更多优先，其次看导入时间 */
export function isBankNewer(incomingBank, incomingCount, localBank, localCount) {
  const iKp = Number((incomingBank && incomingBank.knowledgeCount) || 0);
  const lKp = Number((localBank && localBank.knowledgeCount) || 0);
  const iTime = bankUpdatedTime(incomingBank);
  const lTime = bankUpdatedTime(localBank);
  if (iKp !== lKp) {
    if (iKp > lKp && incomingCount >= localCount) return true;
    if (iKp < lKp && incomingCount <= localCount) return false;
  }
  if (iTime !== lTime) return iTime > lTime;
  if (iKp !== lKp) return iKp > lKp;
  return incomingCount > localCount;
}

/**
 * 把对端快照的数据合并进本机数据（不写库，返回合并结果与需要写入的记录）。
 * 规则：
 *  - 两台设备各自导入的同一份题库（id 不同）按题目内容指纹自动对齐，不会重复；
 *  - 对端独有的题库原样加入；错题本按题目对齐后取错误次数较大者并保留已掌握标记；
 *  - 笔记按题目对齐，内容以更新时间较新的为准；作答记录 / 考试记录按 id 去重后并入；
 *  - 进行中的练习 / 考试会话：本机没有或已结束、或对端进度更靠后时采用对端的。
 */
export function mergeData(local, incoming, options = {}) {
  const onlyOutdatedBanks = !!(options && options.onlyOutdatedBanks);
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
  const writes = { banks: [], questions: [], wrong: [], notes: [], attempts: [], exams: [], meta: [], questionsDeleted: [], wrongDeleted: [] };
  const summary = {
    banksMatched: 0, banksAdded: 0, banksUpdated: 0, questionsAdded: 0, questionsUpdated: 0,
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
  const localBankByFamily = new Map();
  for (const b of out.banks) {
    const fk = bankFamilyKey(b);
    if (fk && !localBankByFamily.has(fk)) localBankByFamily.set(fk, b);
  }

  // 1) 题库匹配 / 新增 / 过期题库升级，并建立 旧题目 id → 本机题目 id 映射
  const bankIdMap = new Map();
  const qidMap = new Map();
  const localQidRemap = new Map(); // 升级题库时：本机旧题目 id → 本机新题目 id
  for (const ib of inc.banks || []) {
    const inFpKey = questionFingerprint(ib.id, incQsByBank);
    let lb = localBankById.get(ib.id) || null;
    if (lb) {
      // 同一个 bankId 但内容已变化（例如同一台设备重新导入后用另一台设备的快照覆盖）：交给下方按家族版本比较
      if (questionFingerprint(lb.id, localQsByBank) !== inFpKey) lb = null;
    }
    if (!lb) lb = localBankFp.get(inFpKey) || null;
    const iqList = incQsByBank.get(ib.id) || [];
    if (lb) {
      bankIdMap.set(ib.id, lb.id);
      summary.banksMatched++;
      for (const iq of iqList) {
        const lq = localQSeq.get(`${lb.id}#${iq.seq}`);
        if (lq) qidMap.set(iq.id, lq.id);
      }
    } else {
      const famKey = bankFamilyKey(ib);
      const famLocal = famKey ? localBankByFamily.get(famKey) : null;
      if (famLocal) {
        const localQs = localQsByBank.get(famLocal.id) || [];
        if (isBankNewer(ib, iqList.length, famLocal, localQs.length)) {
          // 对端是同一份题库的更新版：用新题库替换本机旧题库，保留本机 bankId，按题目指纹/题号重映射本机错题与进度
          const oldQIds = localQs.map((q) => q.id);
          writes.questionsDeleted.push(...oldQIds);
          out.questions = out.questions.filter((q) => q.bankId !== famLocal.id);
          const oldByHash = new Map();
          const oldByStem = new Map();
          const oldBySeq = new Map();
          for (const oq of localQs) {
            if (oq.hash) oldByHash.set(oq.hash, oq);
            const st = String(oq.stemText || '').trim();
            if (st) oldByStem.set(st, oq);
            oldBySeq.set(oq.seq, oq);
          }
          const updatedBank = Object.assign({}, ib, {
            id: famLocal.id,
            name: ib.name || famLocal.name,
            createdAt: famLocal.createdAt || ib.createdAt,
            updatedAt: ib.updatedAt || ib.createdAt || Date.now(),
          });
          const bIdx = out.banks.findIndex((b) => b.id === famLocal.id);
          if (bIdx >= 0) out.banks[bIdx] = updatedBank; else out.banks.push(updatedBank);
          writes.banks.push(updatedBank);
          localBankById.set(famLocal.id, updatedBank);
          bankIdMap.set(ib.id, famLocal.id);
          const newQs = [];
          for (const iq of iqList) {
            const nq = Object.assign({}, iq, { id: uid('q'), bankId: famLocal.id });
            newQs.push(nq);
            out.questions.push(nq);
            writes.questions.push(nq);
            qidMap.set(iq.id, nq.id);
            const oldMatch = (iq.hash && oldByHash.get(iq.hash))
              || (iq.stemText && oldByStem.get(String(iq.stemText).trim()))
              || oldBySeq.get(iq.seq) || null;
            if (oldMatch) localQidRemap.set(oldMatch.id, nq.id);
          }
          localQsByBank.set(famLocal.id, newQs);
          summary.banksUpdated++;
          summary.questionsUpdated += newQs.length;
        } else {
          // 本机题库更新或相同：不重复导入，仅映射对端旧题目 id 供进度合并
          bankIdMap.set(ib.id, famLocal.id);
          summary.banksMatched++;
          const curLocalQs = localQsByBank.get(famLocal.id) || localQs;
          for (const iq of iqList) {
            const match = curLocalQs.find((lq) => (iq.hash && lq.hash === iq.hash))
              || curLocalQs.find((lq) => lq.seq === iq.seq) || null;
            if (match) qidMap.set(iq.id, match.id);
          }
        }
        continue;
      }
      if (onlyOutdatedBanks) continue; // 自动同步只更新过期题库，不自动新增题库
      bankIdMap.set(ib.id, ib.id);
      summary.banksAdded++;
      out.banks.push(ib);
      writes.banks.push(ib);
      localBankById.set(ib.id, ib);
      for (const iq of iqList) {
        out.questions.push(iq);
        writes.questions.push(iq);
        qidMap.set(iq.id, iq.id);
      }
      summary.questionsAdded += iqList.length;
    }
  }

  // 题库升级后：把本机错题 / 笔记 / 作答记录 / 考试 / 进行中会话里的旧题目 id 改指向新题目 id
  if (localQidRemap.size) {
    out.wrong = out.wrong.map((w) => {
      const nid = localQidRemap.get(w.questionId);
      if (!nid) return w;
      writes.wrongDeleted.push(w.questionId);
      const rec = Object.assign({}, w, { questionId: nid });
      writes.wrong.push(rec);
      return rec;
    });
    out.notes = out.notes.map((n) => {
      const nid = localQidRemap.get(n.questionId);
      if (!nid) return n;
      const rec = Object.assign({}, n, { questionId: nid });
      writes.notes.push(rec);
      return rec;
    });
    out.attempts = out.attempts.map((a) => {
      const nid = localQidRemap.get(a.questionId);
      if (!nid) return a;
      const rec = Object.assign({}, a, { questionId: nid });
      writes.attempts.push(rec);
      return rec;
    });
    out.exams = out.exams.map((e) => {
      if (!Array.isArray(e.items)) return e;
      let changed = false;
      const items = e.items.map((it) => {
        const nid = localQidRemap.get(it.qid);
        if (!nid) return it;
        changed = true;
        return Object.assign({}, it, { qid: nid });
      });
      if (!changed) return e;
      const rec = Object.assign({}, e, { items });
      writes.exams.push(rec);
      return rec;
    });
    const remapSession = (s) => {
      if (!s || !Array.isArray(s.queue)) return s;
      let changed = false;
      const queue = s.queue.map((qid) => {
        const nid = localQidRemap.get(qid);
        if (!nid) return qid;
        changed = true;
        return nid;
      });
      const answers = {};
      for (const [qid, ans] of Object.entries(s.answers || {})) {
        const nid = localQidRemap.get(qid) || qid;
        if (nid !== qid) changed = true;
        answers[nid] = ans;
      }
      return changed ? Object.assign({}, s, { queue, answers }) : s;
    };
    if (out.sessions) {
      if (out.sessions.practice) out.sessions.practice = remapSession(out.sessions.practice);
      if (out.sessions.exam) out.sessions.exam = remapSession(out.sessions.exam);
    }
  }
  if (onlyOutdatedBanks) return { data: out, writes, summary };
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
      const lastWrongAt = Math.max(lw.lastWrongAt || 0, rw.lastWrongAt || 0);
      const lastRightAt = Math.max(lw.lastRightAt || 0, rw.lastRightAt || 0);
      // 「已掌握」取两台设备上最新一次操作：谁先标记掌握、另一台之后又答错，则按答错处理。
      // 新记录用 masteredAt 精确表示标记时间；老记录没有 masteredAt 时用当时最后一次作答时间兜底。
      const masteryTimeOf = (w) => {
        if (!w || !w.mastered) return -1;
        const t = w.masteredAt || Math.max(w.lastRightAt || 0, w.lastWrongAt || 0);
        return Math.max(t, 1); // 老数据 mastered=true 但没有任何时间戳时也视为已掌握
      };
      const masteredTime = Math.max(masteryTimeOf(lw), masteryTimeOf(rw));
      const mastered = masteredTime >= 0 && masteredTime >= lastWrongAt;
      const merged = Object.assign({}, lw, {
        questionId: qid,
        bankId: fq.bankId,
        wrongCnt: Math.max(lw.wrongCnt || 0, rw.wrongCnt || 0),
        rightStreak: (rw.lastRightAt || 0) > (lw.lastRightAt || 0) ? (rw.rightStreak || 0) : (lw.rightStreak || 0),
        mastered,
        firstWrongAt: Math.min(lw.firstWrongAt || Infinity, rw.firstWrongAt || Infinity),
        lastWrongAt,
      });
      if (lastRightAt) merged.lastRightAt = lastRightAt;
      if (mastered) merged.masteredAt = masteredTime; else delete merged.masteredAt;
      if (!isFinite(merged.firstWrongAt)) delete merged.firstWrongAt;
      // 重复合并同一份快照时结果不变，不写库也不计入「合并错题」数量
      const changed = merged.wrongCnt !== lw.wrongCnt
        || merged.rightStreak !== lw.rightStreak
        || merged.mastered !== !!lw.mastered
        || merged.masteredAt !== lw.masteredAt
        || merged.firstWrongAt !== lw.firstWrongAt
        || merged.lastWrongAt !== lw.lastWrongAt
        || merged.lastRightAt !== lw.lastRightAt
        || merged.bankId !== lw.bankId;
      if (!changed) continue;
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

  const answeredCount = (s) => {
    if (!s || !s.answers) return 0;
    let n = 0;
    for (const a of Object.values(s.answers)) {
      if (!a) continue;
      if (a.submitted) n++;
      else if (Array.isArray(a.selected) ? a.selected.length > 0 : !!a.selected) n++;
    }
    return n;
  };
  // 对端会话是否更值得采用：没有本机会话 / 本机已结束 / 对端答得更多（再比当前题号）
  const shouldAdopt = (localS, remoteS, localDone, remoteDone) => {
    if (!remoteS) return false;
    if (!localS) return true;
    if (localDone) return !remoteDone;
    if (remoteDone) return false;
    const la = answeredCount(localS);
    const ra = answeredCount(remoteS);
    if (ra !== la) return ra > la;
    if ((remoteS.idx || 0) !== (localS.idx || 0)) return (remoteS.idx || 0) > (localS.idx || 0);
    return localS.bankId !== remoteS.bankId;
  };

  const remotePs = inc.sessions && inc.sessions.practice ? remapSession(inc.sessions.practice) : null;
  if (remotePs) {
    const localPs = out.sessions.practice;
    if (shouldAdopt(localPs, remotePs, !!(localPs && localPs.done), !!remotePs.done)) {
      out.sessions.practice = remotePs;
      summary.sessionPractice = true;
    }
  }
  const remoteEs = inc.sessions && inc.sessions.exam ? remapSession(inc.sessions.exam) : null;
  if (remoteEs) {
    const localEs = out.sessions.exam;
    if (shouldAdopt(localEs, remoteEs, !!(localEs && localEs.submitted), !!remoteEs.submitted)) {
      out.sessions.exam = remoteEs;
      summary.sessionExam = true;
    }
  }

  return { data: out, writes, summary };
}

let mergeQueue = Promise.resolve();

/** 把对端快照文本（或解析后的对象）合并进本机 IndexedDB，并刷新内存状态（多次合并串行执行，避免云同步与局域网自动同步并发写库互相覆盖） */
export function mergeSnapshot(input, options = {}) {
  const run = mergeQueue.then(() => mergeSnapshotInner(input, options));
  mergeQueue = run.catch(() => {});
  return run;
}

async function mergeSnapshotInner(input, options = {}) {
  const snap = parseSnapshot(input);
  const lists = await Promise.all(STORES.map((name) => idb.getAll(name)));
  const [banks, questions, wrong, notes, attempts, exams, meta] = lists;
  const local = {
    banks, questions, wrong, notes, attempts, exams, meta,
    sessions: { practice: loadPractice(), exam: loadExam() },
  };
  const { data, writes, summary } = mergeData(local, snap.data || {}, options);
  if (writes.questionsDeleted && writes.questionsDeleted.length) await idb.delMany('questions', writes.questionsDeleted);
  if (writes.wrongDeleted && writes.wrongDeleted.length) await idb.delMany('wrong', writes.wrongDeleted);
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
  const changed = s.banksAdded || s.banksUpdated || s.questionsAdded || s.questionsUpdated
    || s.wrongAdded || s.wrongUpdated
    || s.notesAdded || s.notesUpdated || s.attemptsAdded || s.examsAdded
    || s.sessionPractice || s.sessionExam;
  if (!changed) {
    return s.banksMatched ? `已匹配题库 ${s.banksMatched} 个，本机已是最新，无需合并` : '没有需要合并的新内容';
  }
  const parts = [];
  if (s.banksMatched) parts.push(`匹配题库 ${s.banksMatched} 个`);
  if (s.banksUpdated) parts.push(`更新过期题库 ${s.banksUpdated} 个（${s.questionsUpdated} 题）`);
  if (s.banksAdded) parts.push(`新增题库 ${s.banksAdded} 个（${s.questionsAdded} 题）`);
  if (s.wrongAdded) parts.push(`新增错题 ${s.wrongAdded} 条`);
  if (s.wrongUpdated) parts.push(`合并错题 ${s.wrongUpdated} 条`);
  if (s.notesAdded || s.notesUpdated) parts.push(`笔记 +${s.notesAdded} / 更新 ${s.notesUpdated}`);
  if (s.attemptsAdded) parts.push(`作答记录 +${s.attemptsAdded}`);
  if (s.examsAdded) parts.push(`考试记录 +${s.examsAdded}`);
  if (s.sessionPractice || s.sessionExam) parts.push('进行中的进度已同步');
  return parts.join('；');
}