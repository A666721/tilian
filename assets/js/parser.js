// HTML 题库解析：规范 v1 适配器 + 启发式兜底
// 依赖全局 DOMParser（浏览器 / jsdom）
import { escapeHtml, hashStr, normText, TYPE_LABEL } from './util.js';

const ALLOWED_TAGS = new Set([
  'B', 'STRONG', 'I', 'EM', 'U', 'S', 'SUP', 'SUB', 'BR', 'P', 'DIV', 'SPAN',
  'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'CODE', 'PRE',
  'BLOCKQUOTE', 'MARK', 'HR', 'IMG',
]);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'LINK', 'META', 'BASE', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT']);

/** 白名单清洗：只保留安全标签与 data: 图片，去掉全部属性与脚本 */
export function sanitizeHtml(root) {
  if (typeof document === 'undefined') return '';
  const out = document.createElement('div');
  function walk(src, dst) {
    for (const child of Array.from(src.childNodes)) {
      if (child.nodeType === 3) {
        dst.appendChild(document.createTextNode(child.nodeValue));
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toUpperCase();
      if (DROP_TAGS.has(tag)) continue;
      if (tag === 'BR') {
        dst.appendChild(document.createElement('br'));
        continue;
      }
      if (tag === 'IMG') {
        const src2 = (child.getAttribute('src') || '').trim();
        if (/^data:image\//i.test(src2)) {
          const img = document.createElement('img');
          img.setAttribute('src', src2);
          img.setAttribute('alt', child.getAttribute('alt') || '');
          dst.appendChild(img);
        }
        continue;
      }
      if (ALLOWED_TAGS.has(tag)) {
        const el = document.createElement(tag.toLowerCase());
        walk(child, el);
        dst.appendChild(el);
      } else {
        walk(child, dst); // 不认识的标签去壳留内容
      }
    }
  }
  walk(root, out);
  return out.innerHTML;
}

/** 纯文本转 HTML（用于启发式解析） */
function textToHtml(text) {
  return escapeHtml(String(text || '').trim()).replace(/\n/g, '<br>');
}

function htmlToText(html) {
  if (typeof document === 'undefined') return normText(String(html || '').replace(/<[^>]+>/g, ' '));
  const d = document.createElement('div');
  d.innerHTML = html;
  return normText(d.textContent || '');
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const JUDGE_YES = /^(对|正确|是|√|✓|t|true|y|yes|1)$/i;
const JUDGE_NO = /^(错|错误|否|×|✗|✘|x|f|false|n|no|0)$/i;

function judgeValue(raw) {
  const s = String(raw || '').trim().replace(/^[（(【\[]|[)）】\]]$/g, '').trim();
  if (JUDGE_YES.test(s)) return '对';
  if (JUDGE_NO.test(s)) return '错';
  return '';
}

function normType(raw) {
  const t = String(raw || '').toLowerCase().trim();
  if (['single', '单选', '单选题', 'radio', 'choice'].includes(t)) return 'single';
  if (['multiple', 'multi', '多选', '多选题', 'checkbox', 'multi-choice'].includes(t)) return 'multiple';
  if (['judge', 'tf', 'truefalse', '判断', '判断题'].includes(t)) return 'judge';
  if (['fill', 'blank', '填空', '填空题'].includes(t)) return 'fill';
  if (['short', 'essay', 'qa', '简答', '简答题', '问答', '问答/简答', '主观', '主观题'].includes(t)) return 'short';
  return '';
}

function normalizeChoiceAnswer(raw) {
  const s = String(raw || '');
  const lead = s.match(/^[\s（(【\[]*[A-Ha-h](?:[\s,，、;；\/|·]*[A-Ha-h])*/);
  const letters = lead ? (lead[0].match(/[A-Ha-h]/g) || []).map((c) => c.toUpperCase()) : [];
  return Array.from(new Set(letters));
}

function splitAlternatives(raw) {
  return String(raw || '')
    .split(/\s*[|｜]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function stripAnswerPrefix(text) {
  return String(text || '')
    .replace(/^[\s【\[]*\s*(?:参考|正确|标准)?答案\s*[】\]]*\s*[:：]?\s*/i, '')
    .trim();
}

/** 由题干/选项/答案拼装并校验一道题，返回 null 表示不合格（附原因） */
function finalizeQuestion(src, { strictType = '' } = {}) {
  const problems = [];
  let stemHtml = src.stemHtml || '';
  let stemText = normText(src.stemText != null ? src.stemText : htmlToText(stemHtml));
  let options = (src.options || []).map((o) => ({
    label: String(o.label || '').toUpperCase(),
    html: o.html != null ? o.html : textToHtml(o.text),
    text: normText(o.text != null ? o.text : htmlToText(o.html)),
    correct: !!o.correct,
  })).filter((o) => o.label && o.text);

  // 重新编号，保证 A/B/C… 连续
  options.forEach((o, i) => {
    if (!o.label || !/^[A-Z]$/.test(o.label)) o.label = LETTERS[i];
  });
  // 去掉重复标签
  const seenLabel = new Set();
  options = options.filter((o) => (seenLabel.has(o.label) ? false : (seenLabel.add(o.label), true)));

  let type = normType(src.typeRaw) || strictType;
  let answer = [];

  if (type === 'single' || type === 'multiple') {
    if (options.length < 2) return { error: '选择题选项不足 2 个' };
    answer = normalizeChoiceAnswer(src.answerRaw).filter((l) => options.some((o) => o.label === l));
    if (!answer.length) answer = options.filter((o) => o.correct).map((o) => o.label);
    if (!answer.length) return { error: '缺少答案' };
    if (type === 'single' && answer.length > 1) type = 'multiple';
    if (type === 'multiple' && answer.length === 1 && !src.typeRaw) type = 'single';
    options.forEach((o) => { o.correct = answer.includes(o.label); });
  } else if (type === 'judge') {
    let val = judgeValue(src.answerRaw);
    if (!val && options.length === 2) {
      const letters = normalizeChoiceAnswer(src.answerRaw);
      if (letters.length === 1) {
        const picked = options.find((o) => o.label === letters[0]);
        if (picked) val = judgeValue(picked.text);
      }
      if (!val) {
        const picked = options.filter((o) => o.correct);
        if (picked.length === 1) val = judgeValue(picked[0].text);
      }
    }
    if (!val) return { error: '判断题答案无法识别' };
    answer = [val];
    options = [];
  } else if (type === 'fill' || type === 'short') {
    answer = splitAlternatives(stripAnswerPrefix(src.answerRaw)).map((s) => htmlToText(s)).filter(Boolean);
    if (!answer.length) return { error: '缺少答案' };
    options = [];
  } else {
    // 推断题型
    const letters = normalizeChoiceAnswer(src.answerRaw);
    if (options.length >= 2) {
      if (!letters.length && src.answerRaw) {
        // 答案可能是「对 / 错」文本且选项只有两项对错
        const jv = judgeValue(src.answerRaw);
        const optTexts = options.map((o) => judgeValue(o.text));
        if (jv && optTexts.every(Boolean) && options.length === 2) {
          type = 'judge';
          answer = [jv];
          options = [];
        }
      }
      if (type !== 'judge') {
        answer = letters.filter((l) => options.some((o) => o.label === l));
        if (!answer.length) answer = options.filter((o) => o.correct).map((o) => o.label);
        if (!answer.length) return { error: '缺少答案' };
        type = answer.length > 1 ? 'multiple' : 'single';
        options.forEach((o) => { o.correct = answer.includes(o.label); });
      }
    } else {
      const jv = judgeValue(src.answerRaw);
      if (jv) {
        type = 'judge';
        answer = [jv];
      } else {
        const texts = splitAlternatives(stripAnswerPrefix(src.answerRaw)).map((s) => htmlToText(s)).filter(Boolean);
        if (!texts.length) return { error: '缺少答案' };
        answer = texts;
        type = (texts[0].length <= 16 && !/[。；;！!？?]/.test(texts[0])) ? 'fill' : 'short';
      }
    }
  }

  if (!stemText) return { error: '题干为空' };
  if (!answer.length) return { error: '缺少答案' };

  // 选项与答案一致性修正：多选标记补齐
  if (type === 'multiple') {
    options.forEach((o) => { o.correct = answer.includes(o.label); });
  }

  const hashSource = [
    type,
    stemText,
    options.map((o) => `${o.label}:${o.text}`).join('\n'),
    answer.join('|'),
  ].join('\n');

  const q = {
    type,
    stemHtml: stemHtml || textToHtml(stemText),
    stemText,
    options,
    answer,
    analysisHtml: src.analysisHtml || '',
    analysisText: normText(src.analysisHtml ? htmlToText(src.analysisHtml) : (src.analysisText || '')),
    chapter: normText(src.chapter || '').slice(0, 40),
    hash: hashStr(hashSource),
  };
  if (problems.length) return { error: problems.join('，') };
  return { question: q };
}

/* ============================== 规范 v1 ============================== */

function readNativeItem(el, packTitle) {
  let stemEl = el.querySelector('.stem, [data-role="stem"]');
  let stemHtml = '';
  if (stemEl) {
    stemHtml = sanitizeHtml(stemEl);
  } else {
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.options, .answer, .analysis, [data-role="answer"], [data-role="analysis"]').forEach((n) => n.remove());
    stemHtml = sanitizeHtml(clone);
  }

  const optionEls = Array.from(el.querySelectorAll('.options > li, ol.options > li, [data-role="option"], li[data-label]'));
  const options = optionEls.map((li, i) => {
    const label = (li.getAttribute('data-label') || li.getAttribute('data-key') || LETTERS[i] || '').toUpperCase();
    const correctAttr = (li.getAttribute('data-correct') || '').toLowerCase();
    return {
      label,
      html: sanitizeHtml(li),
      text: normText(li.textContent || ''),
      correct: correctAttr === 'true' || correctAttr === '1' || correctAttr === 'yes',
    };
  });

  const answerEl = el.querySelector('.answer, [data-role="answer"]');
  let answerRaw = answerEl ? (answerEl.getAttribute('data-answer') || answerEl.textContent || '') : (el.getAttribute('data-answer') || '');
  answerRaw = stripAnswerPrefix(answerRaw);
  if (!answerRaw) {
    const flags = options.filter((o) => o.correct).map((o) => o.label);
    if (flags.length) answerRaw = flags.join('');
  }

  const analysisEl = el.querySelector('.analysis, [data-role="analysis"]');
  const analysisHtml = analysisEl ? sanitizeHtml(analysisEl) : '';

  const chapterAttr = el.getAttribute('data-chapter')
    || (el.closest('[data-chapter]') && el.closest('[data-chapter]').getAttribute('data-chapter'))
    || '';

  return finalizeQuestion({
    typeRaw: el.getAttribute('data-type') || el.getAttribute('data-qtype') || '',
    stemHtml,
    stemText: stemEl ? stemEl.textContent : htmlToText(stemHtml),
    options,
    answerRaw,
    analysisHtml,
    analysisText: analysisEl ? analysisEl.textContent : '',
    chapter: chapterAttr,
  });
}

function parseNative(doc) {
  const items = Array.from(doc.querySelectorAll('.quiz-item'));
  if (!items.length) return null;
  const questions = [];
  const skipped = [];
  for (const el of items) {
    const r = readNativeItem(el);
    if (r.question) questions.push(r.question);
    else skipped.push({ reason: r.error, preview: normText(el.textContent || '').slice(0, 40) });
  }
  if (!questions.length) return null;
  return { adapter: 'native-v1', confidence: 1, questions, skipped };
}

/* ============================== 启发式 ============================== */

const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'PRE', 'TABLE', 'TD', 'TH', 'UL', 'OL', 'DT', 'DD', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE']);
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'HEAD', 'IFRAME', 'OBJECT']);

const RE_ANSWER = /^(?:【\s*(?:参考|正确|标准)?\s*答\s*案\s*】|(?:参考|正确|标准)?\s*答\s*案)\s*[:：]?\s*(.*)$/;
const RE_ANALYSIS = /^(?:【\s*(?:试题)?\s*(?:解\s*析|分\s*析|详\s*解|解\s*答)\s*】|(?:试题)?(?:解\s*析|分\s*析|详\s*解|解\s*答|答案解析))\s*[:：]?\s*(.*)$/;
const RE_OPTION = /^[（(]?\s*([A-Ha-h])\s*[)）.．、:：]\s*(.+)$/;
const RE_QSTART = /^(?:第\s*)?(\d{1,4})\s*[.．、)）]\s*(.+)$|^[（(]\s*(\d{1,4})\s*[)）]\s*(.+)$/;
// 章节标题行（如「一、选择题」「二、多选题」）：切断当前题，不并入解析
const RE_SECTION = /^[一二三四五六七八九十百]+\s*[、.．]\s*\S/;

/** 从 DOM 里抽纯文本行（块级元素断行） */
export function extractLines(root) {
  const lines = [];
  let buf = '';
  const flush = () => {
    const t = normText(buf);
    if (t) lines.push(t);
    buf = '';
  };
  function walk(node) {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        buf += child.nodeValue;
      } else if (child.nodeType === 1) {
        const tag = child.tagName.toUpperCase();
        if (SKIP_TAGS.has(tag)) continue;
        if (tag === 'BR') {
          flush();
        } else if (BLOCK_TAGS.has(tag)) {
          flush();
          walk(child);
          flush();
        } else {
          walk(child);
        }
      }
    }
  }
  walk(root);
  flush();
  return lines;
}

/** 在同一行里拆出 "题干 A.甲 B.乙 C.丙 D.丁" 这种内联选项 */
export function splitInlineOptions(text) {
  const src = String(text || '');
  const re = /([A-H])\s*[.．、:：)）]\s*/g;
  const markers = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    const prev = m.index > 0 ? src[m.index - 1] : '';
    if (prev && /[A-Za-z0-9]/.test(prev)) continue;
    markers.push({ label: m[1], start: m.index, end: re.lastIndex });
  }
  if (markers.length < 2) return null;
  const firstIdx = markers.findIndex((x) => x.label === 'A');
  if (firstIdx < 0) return null;
  const seq = [markers[firstIdx]];
  for (let i = firstIdx + 1; i < markers.length; i++) {
    const expected = LETTERS[seq.length];
    if (markers[i].label === expected) seq.push(markers[i]);
  }
  if (seq.length < 2) return null;
  const stem = src.slice(0, seq[0].start).trim();
  if (!stem) return null;
  const options = seq.map((mk, i) => ({
    label: mk.label,
    html: textToHtml(src.slice(mk.end, i + 1 < seq.length ? seq[i + 1].start : src.length).trim()),
    text: normText(src.slice(mk.end, i + 1 < seq.length ? seq[i + 1].start : src.length)),
  }));
  return { stem, options };
}

function parseHeuristic(doc) {
  const lines = extractLines(doc.body || doc.documentElement);
  if (!lines.length) return { adapter: 'heuristic', confidence: 0, questions: [], skipped: [] };

  const raw = [];
  let cur = null;
  for (const line of lines) {
    // 去掉行首序号可能带的杂点
    let m;
    if (RE_SECTION.test(line) && line.length <= 30) {
      if (cur) raw.push(cur);
      cur = null;
      continue;
    }
    if ((m = line.match(RE_ANSWER))) {
      if (cur) {
        cur.answerRaw = (cur.answerRaw ? cur.answerRaw + ' ' : '') + m[1];
        cur.state = 'answer';
      }
      continue;
    }
    if ((m = line.match(RE_ANALYSIS))) {
      if (cur) {
        cur.analysis = (cur.analysis ? cur.analysis + '\n' : '') + m[1];
        cur.state = 'analysis';
      }
      continue;
    }
    if ((m = line.match(RE_OPTION)) && cur && cur.answerRaw == null && cur.state !== 'analysis') {
      cur.options.push({ label: m[1].toUpperCase(), html: textToHtml(m[2]), text: normText(m[2]) });
      cur.state = 'options';
      continue;
    }
    if ((m = line.match(RE_QSTART))) {
      const num = m[1] || m[3];
      const rest = (m[2] || m[4] || '').trim();
      if (num && rest) {
        if (cur) raw.push(cur);
        cur = { stem: rest, options: [], answerRaw: null, analysis: '', state: 'stem' };
        continue;
      }
    }
    if (!cur) {
      cur = { stem: line, options: [], answerRaw: null, analysis: '', state: 'stem' };
      continue;
    }
    if (cur.state === 'answer' || cur.state === 'analysis') {
      cur.analysis += (cur.analysis ? '\n' : '') + line;
      cur.state = 'analysis';
    } else if (cur.state === 'options' && cur.options.length) {
      // 选项续行
      const lastOpt = cur.options[cur.options.length - 1];
      lastOpt.text = normText(lastOpt.text + ' ' + line);
      lastOpt.html = textToHtml(lastOpt.text);
    } else {
      cur.stem = normText(cur.stem + ' ' + line);
    }
  }
  if (cur) raw.push(cur);

  const questions = [];
  const skipped = [];
  for (const it of raw) {
    let stem = it.stem;
    let options = it.options;
    if (!options.length) {
      const sp = splitInlineOptions(stem);
      if (sp) {
        stem = sp.stem;
        options = sp.options.map((o) => ({ label: o.label, html: textToHtml(o.text), text: o.text }));
      }
    }
    const r = finalizeQuestion({
      typeRaw: '',
      stemHtml: textToHtml(stem),
      stemText: stem,
      options,
      answerRaw: it.answerRaw,
      analysisHtml: it.analysis ? textToHtml(it.analysis) : '',
      analysisText: it.analysis,
      chapter: '',
    });
    if (r.question) questions.push(r.question);
    else skipped.push({ reason: r.error, preview: normText(stem).slice(0, 40) });
  }

  const candidates = Math.max(raw.length, 1);
  const ratio = questions.length / candidates;
  const confidence = questions.length ? Math.min(0.95, 0.45 + 0.5 * ratio) : 0;
  return { adapter: 'heuristic', confidence, questions, skipped };
}

/* ============================== 按题型合并格式（期末复习题库） ==============================
 * 结构：<h2>第一部分 题目</h2> → <h3>题型（N 题）</h3> → <h4>第 N 题</h4> → <ul><li>题干：… / A. …</li></ul>
 *       <h2>第二部分 参考答案与解析</h2> → 与题目区同序的 h3/h4，内容为 <li><strong>答案：</strong> …</li><li><strong>解析：</strong> …</li>
 * 兼容：选项与题干同行（A. / A / (A) / A中文 等写法）、选项重复字母、名词解释、判断题带对错选项、缺失答案（answer=[]）。
 * ========================================================================== */

const RE_QNUM = /^第\s*(\d+)\s*题$/;
const RE_SEC_COUNT = /[（(]\s*\d+\s*题\s*[）)]\s*$/;

function sectionTypeOf(secName) {
  const s = String(secName || '').replace(RE_SEC_COUNT, '').trim();
  if (/名词/.test(s)) return 'term';
  if (/简答|问答|论述|其他/.test(s)) return 'short';
  if (/填空/.test(s)) return 'fill';
  if (/多项选择|多选/.test(s)) return 'multiple';
  if (/单项选择|单选/.test(s)) return 'single';
  if (/判断/.test(s)) return 'judge';
  if (/主观题|思考|讨论|案例|结构|书写|命名|完成反应|鉴别|合成|设计|反应题|计算题|例题|随堂/.test(s)) return 'short';
  if (/选择/.test(s)) return 'choice';
  return '';
}

function normSecName(name) {
  return String(name || '').replace(RE_SEC_COUNT, '').replace(/[\s\u3000]/g, '');
}

function h5TypeName(title) {
  return normText(String(title || '').replace(/^\d+\s*[.．、]\s*/, ''));
}

function blockKpFromNode(node) {
  if (!node || node.nodeType !== 1) return '';
  if (!(node.classList && node.classList.contains('kp-tag')) && !node.hasAttribute('data-kp')) return '';
  const attr = node.getAttribute('data-kp');
  if (attr) return normText(attr);
  return normText(String(node.textContent || '').replace(/^\s*知识点\s*[:：]\s*/, ''));
}

function collectMergedPart(startH2) {
  const sections = [];
  let cur = null;
  let blk = null;
  let groupTitle = '';
  let curSub = '';
  let pendingH5 = null;
  let pendingKp = '';
  const ensureSection = () => {
    if (!cur) { cur = { name: '', blocks: [] }; sections.push(cur); }
    return cur;
  };
  let node = startH2.nextElementSibling;
  while (node) {
    const tag = node.tagName;
    if (tag === 'H2') break;
    if (tag === 'H3') {
      cur = { name: normText(node.textContent || ''), blocks: [] };
      sections.push(cur);
      blk = null; groupTitle = ''; curSub = ''; pendingH5 = null; pendingKp = '';
    } else if (tag === 'H4') {
      const t = normText(node.textContent || '');
      const m = t.match(RE_QNUM);
      pendingH5 = null; curSub = '';
      if (m) {
        blk = { kind: 'h4', num: parseInt(m[1], 10), title: t, typeName: '', groupTitle: '', sub: '', lis: [], nodes: [], pNode: null, kp: pendingKp };
        pendingKp = '';
        ensureSection().blocks.push(blk);
      } else {
        // 新的层级格式：H4 是测试/试卷分组标题，题目放在 H5 或 <p><strong>N.</strong> 中
        groupTitle = t; blk = null;
      }
    } else if (tag === 'H5') {
      const t = normText(node.textContent || '');
      const m = t.match(/^(\d+)\s*[.．、]/);
      pendingH5 = { num: m ? parseInt(m[1], 10) : null, title: t, typeName: h5TypeName(t), sub: t, groupTitle, kp: pendingKp };
      pendingKp = ''; blk = null; curSub = t;
    } else if (tag === 'UL' || tag === 'OL') {
      if (pendingH5) {
        blk = { kind: 'h5', ...pendingH5, kp: pendingKp || pendingH5.kp || '', lis: [], nodes: [], pNode: null };
        ensureSection().blocks.push(blk);
        pendingH5 = null; pendingKp = '';
      }
      if (blk) for (const c of Array.from(node.children)) if (c.tagName === 'LI') blk.lis.push(c);
    } else if (tag === 'LI') {
      if (pendingH5) {
        blk = { kind: 'h5', ...pendingH5, kp: pendingKp || pendingH5.kp || '', lis: [], nodes: [], pNode: null };
        ensureSection().blocks.push(blk);
        pendingH5 = null; pendingKp = '';
      }
      if (blk) blk.lis.push(node);
    } else if (tag === 'P') {
      // 知识点标签：可能在题目块之前（p 题）或 H5 之后、UL 之前
      const kpHere = blockKpFromNode(node);
      if (kpHere) {
        if (blk && blk.kind !== 'p' && !blk.kp) blk.kp = kpHere;
        else pendingKp = kpHere;
        node = node.nextElementSibling; continue;
      }
      const txt = normText(node.textContent || '');
      const pm = txt.match(/^(\d+)\s*[.．、]\s*\S/);
      if (pm && !pendingH5) {
        // 有机化学自测题这类 <p><strong>N.</strong> ...</p> 题块
        const b = { kind: 'p', num: parseInt(pm[1], 10), title: curSub, typeName: curSub, sub: curSub, groupTitle, lis: [], nodes: [node], pNode: node, kp: pendingKp };
        pendingKp = ''; blk = null;
        ensureSection().blocks.push(b);
      } else if (pendingH5) {
        // H5 是下一组小标题（如“一、单项选择题”），后面跟 p 题
        curSub = pendingH5.title; pendingH5 = null; blk = null;
        if (pm) {
          const b = { kind: 'p', num: parseInt(pm[1], 10), title: curSub, typeName: curSub, sub: curSub, groupTitle, lis: [], nodes: [node], pNode: node, kp: pendingKp };
          pendingKp = '';
          ensureSection().blocks.push(b);
        }
      } else if (blk && blk.kind !== 'p') {
        blk.nodes.push(node);
      }
    } else if (blk && blk.kind !== 'p') {
      blk.nodes.push(node);
    }
    node = node.nextElementSibling;
  }
  for (const s of sections) {
    s.blocks = s.blocks.filter((b) => (b.kind === 'p' ? !!b.pNode : (b.lis.length > 0 || b.kind === 'h4')));
  }
  return sections;
}

/** 去掉选项内容开头重复的字母标签："A .利多卡因" → "利多卡因"（要求字母后有空格或标点） */
function cleanOptText(label, text) {
  const t = normText(String(text || '').replace(/^[\s\u3000]+/, ''));
  const re = new RegExp('^' + label + '(?:\\s*[.．、:：]\\s*|\\s+)');
  return re.test(t) ? t.replace(re, '') : t;
}

/** 在任意文本里尝试按 A/B/C/D 连续标记拆出选项（支持 (A) / A. / A空格 / A中文 四种写法） */
export function splitInlineOptionsAny(text) {
  const raw = String(text || '');
  const tries = [
    /[（(]\s*([A-H])\s*[)）]\s*/g,
    /([A-H])\s*[.．、:：]\s*/g,
    /([A-H])(?=[\s\u3000[（(【\u4e00-\u9fff])/g,
  ];
  for (const re of tries) {
    const ms = [];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(raw)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      const prev = m.index > 0 ? raw[m.index - 1] : '';
      if (prev && /[A-Za-z0-9]/.test(prev)) continue;
      ms.push({ label: m[1], start: m.index, end: re.lastIndex });
    }
    if (ms.length < 2) continue;
    const first = ms.findIndex((x) => x.label === 'A');
    if (first < 0) continue;
    const seq = [ms[first]];
    for (let i = first + 1; i < ms.length; i++) {
      if (ms[i].label === LETTERS[seq.length]) seq.push(ms[i]);
    }
    if (seq.length < 2) continue;
    const stem = raw.slice(0, seq[0].start).trim();
    if (!stem && seq[0].start !== 0) continue; // 允许整行以 A 标记开头（一个 li 塞多个选项）
    const options = seq.map((mk, i) => ({
      label: mk.label,
      text: raw.slice(mk.end, i + 1 < seq.length ? seq[i + 1].start : raw.length).trim(),
    }));
    if (options.some((o) => !o.text || o.text.length > 180)) continue;
    return { stem, options };
  }
  return null;
}

/** 解析一个选项 li：可能是"一个 li 一个选项"，也可能"一个 li 塞了多个选项" */
function parseOptionLi(li, out) {
  const rawText = normText(li.textContent || '');
  const inner = li.innerHTML || '';
  const hasImg = /<img\b/i.test(inner);

  // 先看 standard 形式 "A. xxx"（带图时也走这里，保留 innerHTML）
  const m = rawText.match(/^([A-H])\s*[.．、:：]\s*(.*)$/s);
  if (m) {
    const label = m[1];
    const rest = m[2] || '';
    // 一个 li 里塞了多个选项：A. xxx B. yyy ...
    const multi = splitInlineOptionsAny(rawText);
    if (multi && multi.options.length >= 2 && !multi.stem) {
      for (const o of multi.options) {
        out.push({ label: o.label, html: textToHtml(o.text), text: normText(o.text), correct: false });
      }
      return true;
    }
    const text = cleanOptText(label, rest);
    if (!text && !hasImg) return false;
    let html;
    if (hasImg) {
      html = sanitizeHtml(li).replace(new RegExp('^\\s*' + label + '\\s*[.．、:：]\\s*'), '');
    } else {
      html = escapeHtml(text).replace(/\n/g, '<br>');
    }
    out.push({ label, html, text, correct: false });
    return true;
  }

  // 没有 "A." 前缀：尝试整行内联拆分（A 选项 A ... 或 A. 选项 B. ...）
  if (!hasImg) {
    const multi = splitInlineOptionsAny(rawText);
    if (multi && multi.options.length >= 2 && !multi.stem) {
      for (const o of multi.options) {
        out.push({ label: o.label, html: textToHtml(o.text), text: normText(o.text), correct: false });
      }
      return true;
    }
  }
  return false;
}

function parseStemLi(li) {
  let text = normText(li.textContent || '');
  let html = sanitizeHtml(li);
  const pre = /^(题干|名词|题目|问题)\s*[:：]\s*/;
  text = text.replace(pre, '');
  html = html.replace(/^\s*(?:<[^>]+>\s*)*(题干|名词|题目|问题)\s*[:：]\s*/, '');
  return { text, html };
}

function parsePAnswerBlock(blk) {
  const raw = String(blk.pNode.textContent || '').replace(/\r/g, '').replace(/^\s*\d+\s*[.．、]\s*/, '');
  const lines = raw.split('\n').map((s) => s.trim()).filter(Boolean);
  let answerRaw = null;
  const analysisLines = [];
  for (const line of lines) {
    const t = line.replace(/^[-–•·]\s*/, '');
    let m = t.match(/^(?:参考|正确|标准)?\s*答\s*案\s*(?:[（(][^）)]{0,10}[）)])?\s*[:：]\s*(.*)$/);
    if (m && answerRaw === null) { answerRaw = m[1].trim(); continue; }
    m = t.match(/^(?:解析|分析|详解|解答)\s*[:：]\s*(.*)$/);
    if (m) { analysisLines.push(m[1].trim()); continue; }
    if (answerRaw && !analysisLines.length) answerRaw += '\n' + t;
    else analysisLines.push(t);
  }
  const analysisText = analysisLines.filter(Boolean).join('\n');
  return {
    answerRaw,
    answerHtml: answerRaw ? textToHtml(answerRaw) : '',
    analysisText,
    analysisHtml: analysisText ? textToHtml(analysisText) : '',
  };
}

function parseAnswerBlock(blk) {
  if (blk && blk.kind === 'p' && blk.pNode) return parsePAnswerBlock(blk);
  let answerRaw = null;
  let answerHtml = '';
  const analysis = [];
  const items = blk.lis.length
    ? blk.lis.map((li) => ({ text: normText(li.textContent || ''), html: sanitizeHtml(li) }))
    : blk.nodes.map((n) => ({ text: normText(n.textContent || ''), html: sanitizeHtml(n) }));
  for (const it of items) {
    const t = it.text;
    if (!t) continue;
    const am = t.match(/^(?:参考|正确|标准)?\s*答\s*案\s*(?:[（(][^）)]{0,10}[）)])?\s*[:：]\s*(.*)$/s);
    if (am && answerRaw === null) {
      answerRaw = am[1].trim();
      answerHtml = it.html.replace(/^\s*(?:<[^>]+>\s*)*(?:参考|正确|标准)?\s*答\s*案\s*(?:[（(][^）)]{0,10}[）)])?\s*[:：]\s*(?:<\/[^>]+>\s*)*/, '');
      // 有的 li 里“答案：”后面还带着换行内容
      if (answerRaw && /(?:解析|分析)\s*[:：]/.test(answerRaw)) {
        const idx = answerRaw.search(/(?:解析|分析)\s*[:：]/);
        analysis.push({ text: answerRaw.slice(idx).replace(/^(?:解析|分析)\s*[:：]\s*/, ''), html: textToHtml(answerRaw.slice(idx).replace(/^(?:解析|分析)\s*[:：]\s*/, '')) });
        answerRaw = answerRaw.slice(0, idx).trim();
        answerHtml = textToHtml(answerRaw);
      }
      continue;
    }
    const jm = t.match(/^解答\s*(?:[（(][^）)]{0,30}[）)])?\s*[:：]\s*(.*)$/s);
    if (jm && answerRaw === null) {
      answerRaw = (jm[1] || '').trim();
      answerHtml = textToHtml(answerRaw);
      continue;
    }
    const pm = t.match(/^(?:解析|分析|详解|解答)\s*[:：]\s*(.*)$/s);
    if (pm) {
      const h = it.html.replace(/^\s*(?:<[^>]+>\s*)*(?:解析|分析|详解|解答)\s*[:：]\s*(?:<\/[^>]+>\s*)*/, '');
      analysis.push({ text: pm[1], html: h });
      continue;
    }
    if (answerRaw === null) {
      answerRaw = t;
      answerHtml = it.html;
    } else {
      analysis.push({ text: t, html: it.html });
    }
  }
  return {
    answerRaw,
    answerHtml,
    analysisText: analysis.map((a) => a.text).filter(Boolean).join('\n'),
    analysisHtml: analysis.map((a) => a.html).filter(Boolean).join('<br>'),
  };
}

function isMissingAnswerText(raw) {
  const t = String(raw || '').trim();
  if (!t) return true;
  if (t.length > 30) return false;
  return /未标注|未附|未提供|无固定标准答案|无标准答案|答案见解析|未给出/.test(t);
}

function parseAnswerLetters(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/[（(][^）)]{0,20}[）)]\s*$/, '').trim();
  if (!s) return [];
  if (!/^[A-Ha-h][A-Ha-h\s,，、;；\/|·]*$/.test(s)) return [];
  return Array.from(new Set(s.match(/[A-Ha-h]/g).map((c) => c.toUpperCase())));
}

function parsePQuestionBlock(qb) {
  const raw = String(qb.pNode.textContent || '').replace(/\r/g, '');
  const lines = raw.split('\n').map((s) => s.trim()).filter(Boolean);
  let first = lines.shift() || '';
  first = first.replace(/^\s*\d+\s*[.．、]\s*/, '');
  const stemText = normText(first);
  const stem = { text: stemText, html: textToHtml(stemText) };
  const opts = [];
  const other = [];
  for (const line of lines) {
    const t = normText(line.replace(/^[-–•·]\s*/, ''));
    const m = t.match(/^([A-H])\s*[.．、:：]\s*(.*)$/);
    if (m) {
      const text = cleanOptText(m[1], m[2] || '');
      if (text) opts.push({ label: m[1], html: textToHtml(text), text, correct: false });
      continue;
    }
    if (/^注\s*[:：]/.test(t)) { other.push(t); continue; }
    if (t) other.push(t);
  }
  if (opts.length >= 2) {
    return { stem, opts, notes: other.map((x) => x.replace(/^注\s*[:：]\s*/, '')) };
  }
  // 非选择题题干里的分问说明不能塞进解析，拼回题干
  const extra = other.length ? '<br>' + other.map((x) => escapeHtml(x)).join('<br>') : '';
  return { stem: { text: stemText + (other.length ? ' ' + other.join(' ') : ''), html: stem.html + extra }, opts, notes: [] };
}

/** 把一道"按题型合并"格式的题目与对应答案块组装成标准题目对象 */
function buildMergedQuestion(qb, ab, secName) {
  let stem;
  let opts = [];
  let notes = [];
  if (qb.kind === 'p') {
    const p = parsePQuestionBlock(qb);
    stem = p.stem; opts = p.opts; notes = p.notes;
  } else {
    const liEls = qb.lis;
    if (!liEls.length) return { error: '题目为空' };
    stem = parseStemLi(liEls[0]);
    if (!stem.text) return { error: '题干为空' };
    for (let i = 1; i < liEls.length; i++) {
      const li = liEls[i];
      const t = normText(li.textContent || '');
      if (/^注\s*[:：]/.test(t)) {
        notes.push(t.replace(/^注\s*[:：]\s*/, ''));
        continue;
      }
      if (parseOptionLi(li, opts)) continue;
      const bm = t.match(/^(?:备选项|选项)\s*[:：]\s*(.*)$/s);
      if (bm) {
        const inline = splitInlineOptionsAny(bm[1]);
        if (inline && inline.options.length >= 2) {
          for (const o of inline.options) opts.push({ label: o.label, html: textToHtml(o.text), text: normText(o.text), correct: false });
          continue;
        }
      }
      if (t) notes.push(t);
    }
  }
  // 同一标签只保留第一个
  const seen = new Set();
  const options = opts.filter((o) => (seen.has(o.label) ? false : (seen.add(o.label), true)));

  // 题干内联选项恢复（仅纯文本题干，避免丢图）
  let stemText = stem.text;
  let stemHtml = stem.html;
  if (options.length < 2 && !/<img\b/i.test(stemHtml)) {
    const inline = splitInlineOptionsAny(stemText);
    if (inline && inline.stem) {
      stemText = inline.stem;
      stemHtml = textToHtml(inline.stem);
      for (const o of inline.options) {
        if (!seen.has(o.label)) {
          seen.add(o.label);
          options.push({ label: o.label, html: textToHtml(o.text), text: normText(o.text), correct: false });
        }
      }
    }
  }

  const ans = ab ? parseAnswerBlock(ab) : { answerRaw: null, answerHtml: '', analysisText: '', analysisHtml: '' };
  const answerRaw = ans.answerRaw == null ? '' : ans.answerRaw;
  const noAnswer = isMissingAnswerText(answerRaw);
  const answerNote = noAnswer ? (normText(answerRaw) || '原卷未提供标准答案') : '';

  // 答案区图片并入解析
  let ansHtml = ans.analysisHtml || '';
  if (ans.answerHtml && /<img\b/i.test(ans.answerHtml)) {
    ansHtml = (ansHtml ? ansHtml + '<br>' : '') + ans.answerHtml;
  }
  const analysisHtml = [notes.length ? textToHtml(notes.map((n) => '注：' + n).join('\n')) : '', ansHtml].filter(Boolean).join('<br>');
  const analysisText = [notes.map((n) => '注：' + n).join('\n'), ans.analysisText].filter(Boolean).join('\n');

  const secType = sectionTypeOf(qb.typeName) || sectionTypeOf(secName);
  const isPeiWu = /配伍/.test(String(qb.typeName || '') + String(secName || ''));
  let type = secType;
  let finalAnswer = [];
  if (type === '' && !options.length && !noAnswer && !judgeValue(answerRaw) && !parseAnswerLetters(answerRaw).length) {
    type = 'short';
  }

  if (isPeiWu) {
    type = 'short';
    finalAnswer = noAnswer ? [] : answerRaw.split(/\s*[；;]\s*/).map((s) => normText(s)).filter(Boolean);
    if (!finalAnswer.length && !noAnswer) return { error: '缺少答案' };
  } else if (type === 'term' || type === 'short' || type === 'fill') {
    finalAnswer = noAnswer ? [] : splitAlternatives(answerRaw).map((s) => normText(s)).filter(Boolean);
    if (!finalAnswer.length && !noAnswer) return { error: '缺少答案' };
  } else {
    const jv = noAnswer ? '' : judgeValue(answerRaw);
    const letters = noAnswer ? [] : parseAnswerLetters(answerRaw);
    const isJudgePair = options.length === 2 && options.every((o) => judgeValue(o.text));
    const labels = options.map((o) => o.label);

    if (type === 'judge' || (type === '' && !options.length)) {
      if (jv && (!options.length || isJudgePair)) {
        type = 'judge';
        finalAnswer = [jv];
        options.length = 0;
      } else if (letters.length && options.length >= 2) {
        const bad = letters.filter((l) => !labels.includes(l));
        if (bad.length) return { error: '答案字母 ' + bad.join('') + ' 不在选项内' };
        type = letters.length > 1 ? 'multiple' : 'single';
        finalAnswer = letters;
      } else if (noAnswer) {
        type = 'judge';
        finalAnswer = [];
        options.length = 0;
      } else if (jv) {
        type = 'judge';
        finalAnswer = [jv];
        options.length = 0;
      } else {
        return { error: '判断题答案无法识别' };
      }
    } else {
      // 选择类
      if (options.length < 2) {
        if (letters.length) return { error: '选项不足（答案 ' + letters.join('') + '）' };
        if (jv) {
          type = 'judge';
          finalAnswer = [jv];
          options.length = 0;
        } else {
          return { error: '缺少选项' };
        }
      } else if (jv && isJudgePair) {
        type = 'judge';
        finalAnswer = noAnswer ? [] : [jv];
        options.length = 0;
      } else if (letters.length) {
        const bad = letters.filter((l) => !labels.includes(l));
        if (bad.length) return { error: '答案字母 ' + bad.join('') + ' 不在选项内' };
        if (type === 'single' && letters.length > 1) type = 'multiple'; // 如 药理学「E；B」两问两答
        if (type === 'multiple' && letters.length === 1) {
          type = 'single';
        }
        if (type === '' || type === 'choice' || type === 'judge') type = letters.length > 1 ? 'multiple' : 'single';
        finalAnswer = letters;
      } else if (noAnswer) {
        if (type === '' || type === 'choice' || type === 'judge') type = 'single';
        finalAnswer = [];
      } else {
        return { error: '答案无法识别' };
      }
    }
  }

  const choice = type === 'single' || type === 'multiple' || type === 'judge';
  const finalOpts = choice && type !== 'judge'
    ? options.map((o) => ({ label: o.label, html: o.html, text: o.text, correct: finalAnswer.includes(o.label) }))
    : [];
  if (isPeiWu && options.length >= 2) {
    const optLine = '备选项：' + options.map((o) => `${o.label}. ${o.text}`).join(' ');
    stemText += ' ' + optLine;
    stemHtml += '<br>' + escapeHtml(optLine);
  }
  stemText = normText(stemText);
  if (!stemText) return { error: '题干为空' };
  if (!choice && !finalAnswer.length && !noAnswer) return { error: '缺少答案' };

  const hashSource = [type, stemText, finalOpts.map((o) => `${o.label}:${o.text}`).join('\n'), finalAnswer.join('|')].join('\n');
  const q = {
    type,
    stemHtml: stemHtml || textToHtml(stemText),
    stemText,
    options: finalOpts,
    answer: finalAnswer,
    analysisHtml,
    analysisText: normText(analysisText),
    chapter: '',
    hash: hashStr(hashSource),
  };
  const kp = normText(qb.kp || '').slice(0, 80);
  if (kp) q.knowledge = kp;
  if (answerNote) q.answerNote = answerNote;
  return { question: q };
}

function parseMerged(doc) {
  const h2s = Array.from(doc.querySelectorAll('h2'));
  const qPart = h2s.find((h) => /题目/.test(h.textContent || ''));
  const aPart = h2s.find((h) => /答案/.test(h.textContent || ''));
  if (!qPart || !aPart) return null;
  const sec1 = collectMergedPart(qPart);
  const sec2 = collectMergedPart(aPart);
  if (!sec1.length || !sec1.some((s) => s.blocks.length)) return null;

  const questions = [];
  const skipped = [];
  for (let i = 0; i < sec1.length; i++) {
    const s1 = sec1[i];
    const secName = normSecName(s1.name);
    const s2 = sec2.find((x) => normSecName(x.name) === secName) || sec2[i] || null;
    const ansByKey = new Map();
    const keyOf = (b) => `${normSecName(b.groupTitle || '')}|${h5TypeName(b.typeName || b.title || '')}|${b.num}`;
    if (s2) {
      for (const b of s2.blocks) if (b.num != null && !ansByKey.has(keyOf(b))) ansByKey.set(keyOf(b), b);
    }
    const sameCount = !!(s2 && s1.blocks.length === s2.blocks.length);
    s1.blocks.forEach((b, idx) => {
      let ab = null;
      if (s2 && sameCount) ab = s2.blocks[idx] || null;
      if (!ab && b.num != null) {
        ab = ansByKey.get(keyOf(b)) || null;
        if (!ab) ab = s2.blocks.find((x) => x.num === b.num && h5TypeName(x.typeName || x.title || '') === h5TypeName(b.typeName || b.title || '')) || null;
        if (!ab) ab = s2.blocks.find((x) => x.num === b.num) || null;
      }
      const r = buildMergedQuestion(b, ab, s1.name);
      if (r.question) {
        questions.push(r.question);
      } else {
        const first = b.kind === 'p'
          ? normText(b.pNode && b.pNode.textContent || '')
          : b.lis[0] ? normText(b.lis[0].textContent || '') : '';
        skipped.push({ reason: r.error, preview: `${s1.name.replace(RE_SEC_COUNT, '')} 第 ${b.num != null ? b.num : idx + 1} 题：${first.slice(0, 32)}` });
      }
    });
  }
  if (!questions.length) return null;
  return { adapter: 'merged-v1', confidence: 1, questions, skipped };
}

function mergedTitle(rawH1) {
  const m = String(rawH1 || '').match(/^(.+?)题库[（(]按题型合并[·・](.+?)[）)]/);
  if (m) return `${normText(m[1])} · ${normText(m[2])}`;
  return '';
}

/* ============================== 入口 ============================== */

const MAX_BYTES = 20 * 1024 * 1024;

/**
 * 解析一份 HTML 题库
 * @returns {{title:string, adapter:string, confidence:number, questions:Array, skipped:Array, duplicates:number, warnings:string[]}}
 */
export function parseBankHtml(html, filename = '未命名题库') {
  if (typeof html !== 'string' || !html.trim()) throw new Error('文件内容为空');
  if (html.length > MAX_BYTES) throw new Error('文件超过 20MB，请拆分后再导入');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (!doc || !doc.body) throw new Error('无法解析该 HTML 文件');

  const rawTitle = normText(doc.title || '');
  const rawH1 = normText((doc.querySelector('h1') || {}).textContent || '');

  // 去掉脚本、样式，避免启发式误读
  doc.querySelectorAll('script, style, noscript, template, head').forEach((n) => n.remove());

  let result = parseNative(doc);
  if (!result) result = parseMerged(doc);
  if (!result) result = parseHeuristic(doc);

  const warnings = [];
  // 同文件去重（按题型合并格式本身已是去重/标注版本，且同题干不同配图是不同题，不再二次去重）
  const seen = new Set();
  const questions = [];
  let duplicates = 0;
  if (result.adapter !== 'merged-v1') for (const q of result.questions || []) {
    if (seen.has(q.hash)) {
      duplicates++;
      continue;
    }
    seen.add(q.hash);
    questions.push(q);
  }
  if (result.adapter === 'merged-v1') questions.push(...(result.questions || []));
  if (duplicates) warnings.push(`已跳过 ${duplicates} 道重复题`);
  if (result.adapter === 'heuristic' && result.confidence < 0.6) {
    throw new Error('未能稳定识别题库结构：请确认每题都有「题干 + 选项 + 答案」，或按规范 v1 整理（点此查看格式说明）');
  }
  if (!questions.length) {
    const first = (result.skipped && result.skipped[0]) ? `（首条原因：${result.skipped[0].reason}）` : '';
    throw new Error('没有解析出任何题目' + first + '。请确认文件包含题干、选项与答案，或按规范 v1 整理');
  }
  if (result.skipped && result.skipped.length) {
    const firstReason = result.skipped[0] && result.skipped[0].reason ? `，如「${result.skipped[0].reason}」` : '';
    warnings.push(`跳过 ${result.skipped.length} 条无法识别的题目${firstReason}`);
  }

  // 标题：data-title > h1 > title > 文件名
  const packEl = doc.querySelector('.quiz-pack[data-title], [data-bank-title]');
  let title = packEl ? (packEl.getAttribute('data-title') || packEl.getAttribute('data-bank-title') || '') : '';
  if (!title && result.adapter === 'merged-v1') title = mergedTitle(rawH1);
  if (!title) title = rawH1;
  if (!title) title = rawTitle;
  if (!title) title = String(filename).replace(/\.(html?|xhtml)$/i, '');
  title = normText(title).replace(/\s+/g, ' ').slice(0, 50) || '未命名题库';

  return {
    title,
    adapter: result.adapter,
    confidence: result.confidence,
    questions,
    skipped: result.skipped || [],
    duplicates,
    warnings,
  };
}

export const SUPPORTED_TYPES = Object.keys(TYPE_LABEL);
