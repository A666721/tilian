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
  if (!result) result = parseHeuristic(doc);

  const warnings = [];
  // 同文件去重
  const seen = new Set();
  const questions = [];
  let duplicates = 0;
  for (const q of result.questions || []) {
    if (seen.has(q.hash)) {
      duplicates++;
      continue;
    }
    seen.add(q.hash);
    questions.push(q);
  }
  if (duplicates) warnings.push(`已跳过 ${duplicates} 道重复题`);
  if (result.adapter === 'heuristic' && result.confidence < 0.6) {
    throw new Error('未能稳定识别题库结构：请确认每题都有「题干 + 选项 + 答案」，或按规范 v1 整理（点此查看格式说明）');
  }
  if (!questions.length) {
    const first = (result.skipped && result.skipped[0]) ? `（首条原因：${result.skipped[0].reason}）` : '';
    throw new Error('没有解析出任何题目' + first + '。请确认文件包含题干、选项与答案，或按规范 v1 整理');
  }
  if (result.skipped && result.skipped.length) {
    warnings.push(`跳过 ${result.skipped.length} 条无法识别的内容`);
  }

  // 标题：data-title > h1 > title > 文件名
  const packEl = doc.querySelector('.quiz-pack[data-title], [data-bank-title]');
  let title = packEl ? (packEl.getAttribute('data-title') || packEl.getAttribute('data-bank-title') || '') : '';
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
