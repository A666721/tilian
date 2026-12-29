// 题目里的数学记号排版：把导入题库中常见的纯文本写法（e^{-y/2}、f_Y(y)、1/2、√(2π)、分段函数等）
// 渲染成上下标、分数、根号、积分上下限和分段函数样式。不依赖 DOM / 外部库，离线可用。
import { escapeHtml } from './util.js';

const GREEK = 'Α-Ωα-ω';
const SCRIPT_TOKEN_RE = new RegExp(`^[A-Za-z0-9${GREEK}′']+`);
const SINGLE_MATH_CHAR_RE = new RegExp(`^[A-Za-z${GREEK}]`);
const NUM_TOKEN_RE = /^\d+(?:\.\d+)?/;
const MATH_LIKE_RE = new RegExp(`^[\\sA-Za-z0-9${GREEK}²³′'\\-−+*/().,πσμλρ√∞≤≥<>|·]+$`);

function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, name) => {
    const key = name.toLowerCase();
    if (key === 'amp') return '&';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    if (key === 'apos' || key === '#39') return "'";
    if (key === 'nbsp') return ' ';
    if (key.startsWith('#x')) {
      const cp = parseInt(key.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    if (key.startsWith('#')) {
      const cp = parseInt(key.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return m;
  });
}

/** 找与 open 位置配对的右括号（支持嵌套），找不到返回 -1 */
function findMatching(raw, open, left = '(', right = ')') {
  let depth = 0;
  for (let i = open; i < raw.length; i++) {
    if (raw[i] === left) depth += 1;
    else if (raw[i] === right) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isMathLike(s) {
  return !!s && s.length <= 48 && MATH_LIKE_RE.test(s) && /[0-9A-Za-zΑ-Ωα-ωπσμλρ√∞²³]/.test(s);
}

function prettyMinus(s) {
  return s.replace(/-/g, '−');
}

function splitTopLevel(s, sepRe) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(' || c === '{' || c === '[') depth += 1;
    else if (c === ')' || c === '}' || c === ']') depth = Math.max(0, depth - 1);
    if (depth === 0 && sepRe.test(c)) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/** 解析 ^ 或 _ 后面的内容：{...}、(...) 或裸记号 */
function parseScript(raw, start) {
  let i = start;
  while (raw[i] === ' ') i += 1;
  if (i >= raw.length) return null;
  const c = raw[i];
  if (c === '{' || c === '(') {
    const right = c === '{' ? '}' : ')';
    const close = findMatching(raw, i, c, right);
    if (close < 0) return null;
    return { content: raw.slice(i + 1, close), end: close + 1 };
  }
  if (c === '-' || c === '+' || c === '−') {
    const sign = c === '-' ? '−' : c;
    let j = i + 1;
    if (j >= raw.length) return null;
    const rest = raw.slice(j);
    const dm = rest.match(NUM_TOKEN_RE);
    if (dm) return { content: sign + dm[0], end: j + dm[0].length };
    const tm = rest.match(SCRIPT_TOKEN_RE);
    if (tm) return { content: sign + tm[0], end: j + tm[0].length };
    return null;
  }
  const rest = raw.slice(i);
  const dm = rest.match(NUM_TOKEN_RE);
  if (dm) {
    // 化学电荷写法 CO3^2- / S2O3^2-：只有后面是边界时才把 +/- 当作电荷上标
    const after = i + dm[0].length;
    const charge = raw[after];
    if ((charge === '-' || charge === '+') && (after + 1 >= raw.length || !/[A-Za-z0-9]/.test(raw[after + 1]))) {
      return { content: dm[0] + (charge === '-' ? '−' : '+'), end: after + 1 };
    }
    return { content: dm[0], end: after };
  }
  const tm = rest.match(SCRIPT_TOKEN_RE);
  if (tm) return { content: tm[0], end: i + tm[0].length };
  return null;
}

function radicalHtml(innerRaw, opts) {
  return `<span class="math-sqrt"><span class="math-radical">√</span><span class="math-radicand">${scan(innerRaw, { ...opts, allowFractions: false, allowCases: false })}</span></span>`;
}

/** 解析 √ 后面的被开方数，返回 { html, end } */
function parseRadical(raw, start, opts) {
  if (start >= raw.length) return null;
  const c = raw[start];
  if (c === '(') {
    const close = findMatching(raw, start);
    if (close < 0) return null;
    const inner = raw.slice(start + 1, close);
    if (!isMathLike(inner)) return null;
    return { html: radicalHtml(inner, opts), end: close + 1 };
  }
  if (/\s/.test(c) || c === '/' || c === '×' || c === '÷' || c === '√') return null;
  const rest = raw.slice(start);
  const nm = rest.match(NUM_TOKEN_RE);
  if (nm) {
    const after = start + nm[0].length;
    if (after < raw.length && /[A-Za-z0-9]/.test(raw[after])) return null;
    return { html: radicalHtml(nm[0], opts), end: after };
  }
  const fm = rest.match(new RegExp(`[A-Za-z${GREEK}]+`));
  if (!fm) return null;
  let end = start + fm[0].length;
  if (raw[end] === '(') {
    const close = findMatching(raw, end);
    if (close < 0) return null;
    const args = raw.slice(end, close + 1);
    if (!isMathLike(args)) return null;
    end = close + 1;
  }
  const inner = raw.slice(start, end);
  if (!isMathLike(inner)) return null;
  return { html: radicalHtml(inner, opts), end };
}

function integralHtml(lower, upper, opts) {
  const fmt = (s) => scan(prettyMinus(s), { ...opts, allowFractions: false, allowCases: false });
  if (!lower && !upper) return '<span class="math-int">∫</span>';
  return `<span class="math-int-limits"><span class="math-int">∫</span><span class="math-int-bounds">${upper ? `<sup>${fmt(upper)}</sup>` : ''}${lower ? `<sub>${fmt(lower)}</sub>` : ''}</span></span>`;
}

/** 解析 ∫ 及其上下限：∫_{-∞}^{+∞}、∫{−π}^{π}、∫(-∞,+∞)、∫0^{1/2} 等 */
function parseIntegral(raw, start, opts) {
  let j = start + 1;
  let lower = '';
  let upper = '';
  if (raw[j] === '_') {
    const lo = parseScript(raw, j + 1);
    if (lo) { lower = lo.content; j = lo.end; }
  }
  if (j < raw.length && raw[j] === '^') {
    const up = parseScript(raw, j + 1);
    if (up) { upper = up.content; j = up.end; }
  }
  if (!lower && !upper && raw[j] === '{') {
    const close = findMatching(raw, j, '{', '}');
    if (close > 0 && raw[close + 1] === '^') {
      const up = parseScript(raw, close + 2);
      if (up) {
        lower = raw.slice(j + 1, close);
        upper = up.content;
        j = up.end;
      }
    }
  }
  if (!lower && !upper && raw[j] === '(') {
    const close = findMatching(raw, j);
    if (close > 0) {
      const inner = raw.slice(j + 1, close);
      const parts = inner.split(/\s*(?:,|→|->)\s*/);
      if (parts.length === 2 && isMathLike(parts[0]) && isMathLike(parts[1])) {
        lower = parts[0].replace(/^\+/, '');
        upper = parts[1].replace(/^\+/, '');
        if (parts[0].trim().startsWith('-')) lower = parts[0].trim();
        if (parts[1].trim().startsWith('+')) upper = parts[1].trim();
        j = close + 1;
      }
    }
  }
  const SUB_MAP = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9' };
  const SUP_MAP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
  if (!lower && !upper && SUB_MAP[raw[j]]) {
    let k = j;
    let lo = '';
    while (k < raw.length && SUB_MAP[raw[k]]) { lo += SUB_MAP[raw[k]]; k += 1; }
    lower = lo;
    j = k;
    if (raw[j] === '^') {
      const up = parseScript(raw, j + 1);
      if (up) { upper = up.content; j = up.end; }
    } else if (SUP_MAP[raw[j]]) {
      let k2 = j;
      let u = '';
      while (k2 < raw.length && SUP_MAP[raw[k2]]) { u += SUP_MAP[raw[k2]]; k2 += 1; }
      upper = u;
      j = k2;
    }
  }
  if (!lower && !upper && /\d/.test(raw[j] || '')) {
    const m = raw.slice(j).match(/^\d+/);
    if (m) {
      lower = m[0];
      j += m[0].length;
      if (raw[j] === '^') {
        const up = parseScript(raw, j + 1);
        if (up) { upper = up.content; j = up.end; }
      } else if (SUP_MAP[raw[j]]) {
        let k = j;
        let u = '';
        while (k < raw.length && SUP_MAP[raw[k]]) { u += SUP_MAP[raw[k]]; k += 1; }
        upper = u;
        j = k;
      }
    }
  }
  return { html: integralHtml(lower, upper, opts), end: j };
}

/** 解析分母：括号、根号或简单记号 */
function parseDenom(raw, start, opts) {
  if (start >= raw.length) return null;
  const c = raw[start];
  if (c === '√') {
    const r = parseRadical(raw, start + 1, opts);
    if (r) return { html: r.html, raw: raw.slice(start, r.end), end: r.end };
    return null;
  }
  if (c === '(') {
    const close = findMatching(raw, start);
    if (close < 0) return null;
    const inner = raw.slice(start + 1, close);
    if (!isMathLike(inner)) return null;
    return {
      html: `<span class="math-paren">(${scan(inner, { ...opts, allowFractions: false, allowCases: false })})</span>`,
      raw: inner,
      end: close + 1,
    };
  }
  const rest = raw.slice(start);
  let m = rest.match(/^\d+(?:\.\d+)?π?/);
  if (m) {
    const end = start + m[0].length;
    if (end < raw.length && /[A-Za-z0-9_Α-Ωα-ω]/.test(raw[end])) return null;
    return { html: escapeHtml(m[0]), raw: m[0], end };
  }
  m = rest.match(new RegExp(`^[A-Za-z${GREEK}][²³′]?`));
  if (m) {
    const end = start + m[0].length;
    if (end < raw.length && /[A-Za-z0-9_Α-Ωα-ω]/.test(raw[end])) return null;
    return { html: escapeHtml(m[0]), raw: m[0], end };
  }
  return null;
}

/** 尝试在当前字符位置识别分数，返回 { html, end } 或 null */
function parseFraction(raw, i, opts) {
  // 1) (a)/(b) 或 (a)/b
  if (raw[i] === '(') {
    const close = findMatching(raw, i);
    if (close > i + 1 && raw[close + 1] === '/') {
      const num = raw.slice(i + 1, close);
      if (isMathLike(num) && !/\//.test(num)) {
        const den = parseDenom(raw, close + 2, opts);
        if (den) {
          return {
            html: `<span class="math-frac"><span class="math-num">${scan(num, { ...opts, allowFractions: false, allowCases: false })}</span><span class="math-den">${den.html}</span></span>`,
            end: den.end,
          };
        }
      }
    }
    return null;
  }
  // 2) 简单式子：1/2、-y/2、X/3、x²/2、C/4、1/√(2π)
  if (i > 0 && /[A-Za-z0-9_Α-Ωα-ω²³′]/.test(raw[i - 1])) return null;
  const rest = raw.slice(i);
  const m = rest.match(new RegExp(`^(-?)(\\d+(?:\\.\\d+)?|[A-Za-z${GREEK}][²³′]?|\\d*π)\\s*\\/\\s*`));
  if (!m) return null;
  const num = m[2];
  const denStart = i + m[0].length;
  const den = parseDenom(raw, denStart, opts);
  if (!den) return null;
  // 形如 2026/12 的日期不当作分数
  if (/^\d{4}$/.test(num) && /^\d{1,2}$/.test(den.raw)) return null;
  const sign = m[1] === '-' ? '−' : '';
  const numHtml = scan(num, { ...opts, allowFractions: false, allowCases: false });
  return {
    html: `${sign}<span class="math-frac"><span class="math-num">${numHtml}</span><span class="math-den">${den.html}</span></span>`,
    end: den.end,
  };
}

function tryCases(raw, i, opts) {
  if (!/[A-Za-zΑ-Ωα-ω]/.test(raw[i] || '')) return null;
  if (i > 0 && /[A-Za-z0-9_Α-Ωα-ω]/.test(raw[i - 1])) return null;
  const slice = raw.slice(i);
  const pm = slice.match(new RegExp(`^([fF](?:_(?:\\{[^{}]+\\}|[A-Za-z0-9${GREEK}·]+))?\\([^()]{0,24}\\))\\s*=\\s*`));
  if (!pm) return null;
  const prefixRaw = pm[1];
  let after = i + pm[0].length;
  let inner = '';
  let consumedEnd = after;

  if (raw[after] === '{') {
    const close = findMatching(raw, after, '{', '}');
    if (close < 0) return null;
    inner = raw.slice(after + 1, close);
    consumedEnd = close + 1;
    if (!/[;；]/.test(inner)) return null;
  } else {
    // 无花括号写法：f(x) = 3e^(-3x)，x≥0；0，x<0，则 E(X)=
    let end = after;
    const maxEnd = Math.min(raw.length, after + 260);
    while (end < maxEnd) {
      const rest = raw.slice(end, maxEnd);
      if (raw[end] === '\n' || raw[end] === '。') break;
      if (rest.startsWith('，则') || rest.startsWith('，求') || rest.startsWith('，故') || rest.startsWith('，所以') || rest.startsWith('，选') || rest.startsWith('，应') || rest.startsWith('\n')) break;
      if (raw[end] === '则' && end > after + 2) break;
      end += 1;
    }
    inner = raw.slice(after, end).replace(/[，,\s]+$/, '');
    consumedEnd = end;
    if (!/[;；]/.test(inner)) return null;
  }
  const rows = splitTopLevel(inner, /[；;]/).map((r) => r.trim()).filter(Boolean);
  if (rows.length < 2) return null;
  if (rows.some((r) => /^[，,；;]/.test(r))) return null;
  // 分段函数每一行只应是「表达式 + 范围（或其他）」，避免把带中文句子的普通等式误判为分段函数
  if (rows.some((r) => r.length > 120 || /[\u4e00-\u9fff]/.test(r.replace(/其他/g, '')))) return null;
  const prefix = scan(prefixRaw, { ...opts, allowFractions: false, allowCases: false });
  const rowHtml = rows.map((r) => `<span class="math-case">${scan(r, { ...opts, allowCases: false })}</span>`).join('');
  return {
    html: `${prefix} = <span class="math-cases rows-${Math.min(rows.length, 6)}"><span class="math-case-rows">${rowHtml}</span></span>`,
    end: consumedEnd,
  };
}

const SIMPLE_FRAC_RE = new RegExp(`^-?(?:\\d+(?:\\.\\d+)?|[A-Za-z${GREEK}][²³′]?|\\d*π)\\s*\\/\\s*(?:\\d+(?:\\.\\d+)?π?|[A-Za-z${GREEK}][²³′]?|\\([^()]+\\)|√(?:\\([^()]+\\)|[A-Za-z0-9${GREEK}]+(?:\\([^()]+\\))?))$`);

function scan(raw, opts = {}) {
  const o = { allowFractions: true, allowCases: true, ...opts };
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];

    if (o.allowCases && (ch === '1' && raw.slice(i, i + 2) === '10')) {
      const m = raw.slice(i).match(/^10\s*的\s*([+-]?\d+)\s*次方/);
      if (m) {
        out += `10<sup>${prettyMinus(m[1])}</sup>`;
        i += m[0].length;
        continue;
      }
    }

    if (o.allowCases && ch !== ' ' && /[A-Za-zΑ-Ωα-ω]/.test(ch)) {
      const c = tryCases(raw, i, o);
      if (c) { out += c.html; i = c.end; continue; }
    }

    if (ch === '∫') {
      const it = parseIntegral(raw, i, o);
      out += it.html;
      i = it.end;
      continue;
    }

    if (ch === '√') {
      const r = parseRadical(raw, i + 1, o);
      if (r) { out += r.html; i = r.end; continue; }
      out += escapeHtml(ch);
      i += 1;
      continue;
    }

    if (ch === '^') {
      const s = parseScript(raw, i + 1);
      if (s) {
        out += `<sup>${scan(prettyMinus(s.content), { ...o, allowFractions: false, allowCases: false })}</sup>`;
        i = s.end;
        continue;
      }
      out += '^';
      i += 1;
      continue;
    }

    if (ch === '_' && raw[i - 1] !== '_' && raw[i + 1] !== '_') {
      let s = null;
      // 下标以间隔号开头：p_·j
      if (raw[i + 1] === '·') {
        const m = raw.slice(i + 2).match(SCRIPT_TOKEN_RE);
        if (m) s = { content: '·' + m[0], end: i + 2 + m[0].length };
      }
      if (!s) s = parseScript(raw, i + 1);
      if (s) {
        out += `<sub>${scan(s.content, { ...o, allowFractions: false, allowCases: false })}</sub>`;
        i = s.end;
        continue;
      }
      out += '_';
      i += 1;
      continue;
    }

    if (o.allowFractions && ch === '(') {
      const close = findMatching(raw, i);
      if (close > i + 1 && raw[close + 1] !== '^') {
        const inner = raw.slice(i + 1, close).trim();
        if (SIMPLE_FRAC_RE.test(inner)) {
          out += scan(inner, { ...o, allowCases: false });
          i = close + 1;
          continue;
        }
      }
    }

    if (o.allowFractions) {
      const f = parseFraction(raw, i, o);
      if (f) { out += f.html; i = f.end; continue; }
    }

    out += escapeHtml(ch);
    i += 1;
  }
  return out;
}

/** 把纯文本转成带数学排版的 HTML（会转义 HTML 特殊字符） */
export function formatMathText(text) {
  return scan(String(text == null ? '' : text), {});
}

/** 对一段已清洗的题目 HTML 中的文本节点做数学排版，保留原标签与图片 */
export function formatMathHtml(html) {
  const src = String(html == null ? '' : html);
  if (!src) return '';
  const parts = src.split(/(<[^>]*>)/g);
  const skipStack = [];
  const SKIP = new Set(['code', 'pre', 'sup', 'sub']);
  let out = '';
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('<')) {
      out += part;
      const m = part.match(/^<\s*(\/?)\s*([a-zA-Z0-9]+)/);
      if (m) {
        const closing = !!m[1];
        const tag = m[2].toLowerCase();
        if (SKIP.has(tag)) {
          if (!closing && !/\/>$/.test(part)) skipStack.push(tag);
          else if (closing) {
            for (let k = skipStack.length - 1; k >= 0; k--) {
              if (skipStack[k] === tag) { skipStack.splice(k); break; }
            }
          }
        }
      }
      continue;
    }
    if (skipStack.length) {
      out += part;
    } else {
      out += formatMathText(decodeEntities(part));
    }
  }
  return out;
}
