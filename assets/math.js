/* 零依赖离线 LaTeX 数学公式渲染器（支持 file:// 与 Node.js） */
(function (root) {
  'use strict';

  const GREEK_AND_SYM = {
    '\\lambda': 'λ', '\\pi': 'π', '\\mu': 'μ', '\\sigma': 'σ', '\\delta': 'δ',
    '\\omega': 'ω', '\\Phi': 'Φ', '\\Delta': 'Δ', '\\theta': 'θ', '\\varepsilon': 'ε',
    '\\epsilon': 'ε', '\\eta': 'η', '\\alpha': 'α', '\\beta': 'β', '\\gamma': 'γ',
    '\\Omega': 'Ω', '\\sim': '～', '\\approx': '≈', '\\le': '≤', '\\leq': '≤',
    '\\ge': '≥', '\\geq': '≥', '\\neq': '≠', '\\ne': '≠', '\\times': '×',
    '\\cdot': '·', '\\pm': '±', '\\propto': '∝', '\\infty': '∞', '\\to': '→',
    '\\rightarrow': '→', '\\leftrightarrow': '↔', '\\iff': '⇔', '\\equiv': '≡',
    '\\lg': 'lg', '\\log': 'log', '\\ln': 'ln', '\\sin': 'sin', '\\cos': 'cos',
    '\\exp': 'exp', '\\,': '&#8201;', '\\;': '&#8197;', '\\quad': '&ensp;',
    '\\qquad': '&emsp;', '\\ ': ' ', '\\!': '', '\\%': '%', '\\{': '{', '\\}': '}',
    '\\left': '', '\\right': '', '\\overline': '',
  };

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function readGroup(src, i) {
    while (i < src.length && src[i] === ' ') i++;
    if (i >= src.length) return { content: '', next: i };
    if (src[i] === '{') {
      let depth = 0;
      const start = i + 1;
      for (let j = i; j < src.length; j++) {
        if (src[j] === '\\') { j++; continue; }
        if (src[j] === '{') depth++;
        else if (src[j] === '}') {
          depth--;
          if (depth === 0) return { content: src.slice(start, j), next: j + 1 };
        }
      }
      return { content: src.slice(start), next: src.length };
    }
    if (src[i] === '\\') {
      const m = src.slice(i).match(/^\\[A-Za-z]+|^\\./);
      if (m) return { content: m[0], next: i + m[0].length };
    }
    return { content: src[i], next: i + 1 };
  }

  function parseTex(src) {
    let out = '';
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '\\') {
        const rest = src.slice(i);
        const cmdMatch = rest.match(/^\\([A-Za-z]+|[,;!%{} ])/);
        if (cmdMatch) {
          const cmd = cmdMatch[0];
          const nextIdx = i + cmd.length;
          if (cmd === '\\frac') {
            const num = readGroup(src, nextIdx);
            const den = readGroup(src, num.next);
            out += `<span class="mfrac"><span class="mnum">${parseTex(num.content)}</span><span class="mden">${parseTex(den.content)}</span></span>`;
            i = den.next;
            continue;
          }
          if (cmd === '\\sqrt') {
            const g = readGroup(src, nextIdx);
            out += `<span class="msqrt"><span class="mrad">√</span><span class="mrad-body">${parseTex(g.content)}</span></span>`;
            i = g.next;
            continue;
          }
          if (cmd === '\\mathrm' || cmd === '\\text' || cmd === '\\operatorname') {
            const g = readGroup(src, nextIdx);
            out += `<span class="mrm">${parseTex(g.content)}</span>`;
            i = g.next;
            continue;
          }
          if (cmd === '\\overline') {
            const g = readGroup(src, nextIdx);
            out += `<span class="movl">${parseTex(g.content)}</span>`;
            i = g.next;
            continue;
          }
          if (Object.prototype.hasOwnProperty.call(GREEK_AND_SYM, cmd)) {
            out += GREEK_AND_SYM[cmd];
            i = nextIdx;
            continue;
          }
          out += escHtml(cmdMatch[1]);
          i = nextIdx;
          continue;
        }
        i++;
        continue;
      }
      if (ch === '^') {
        const g = readGroup(src, i + 1);
        out += `<sup>${parseTex(g.content)}</sup>`;
        i = g.next;
        continue;
      }
      if (ch === '_') {
        const g = readGroup(src, i + 1);
        out += `<sub>${parseTex(g.content)}</sub>`;
        i = g.next;
        continue;
      }
      if (ch === '{' || ch === '}') {
        i++;
        continue;
      }
      if (ch === '-') {
        out += '−';
        i++;
        continue;
      }
      out += escHtml(ch);
      i++;
    }
    return out;
  }

  function renderTex(tex, displayMode) {
    const html = parseTex(String(tex || '').trim());
    return displayMode
      ? `<div class="math-block">${html}</div>`
      : `<span class="math-inline">${html}</span>`;
  }

  function renderRichText(raw) {
    const s = String(raw == null ? '' : raw);
    // 先切分 $$...$$，再切分 $...$（避免货币符号误伤，要求非空且不含首尾纯空格换行）
    let out = '';
    let i = 0;
    while (i < s.length) {
      if (s[i] === '$' && s[i + 1] === '$') {
        const end = s.indexOf('$$', i + 2);
        if (end !== -1) {
          out += renderTex(s.slice(i + 2, end), true);
          i = end + 2;
          continue;
        }
      }
      if (s[i] === '$') {
        const end = s.indexOf('$', i + 1);
        if (end !== -1 && end > i + 1) {
          const inner = s.slice(i + 1, end);
          if (!inner.includes('\n')) {
            out += renderTex(inner, false);
            i = end + 1;
            continue;
          }
        }
      }
      // 普通文本段收集到下一个 $
      const nextDollar = s.indexOf('$', i);
      const chunk = nextDollar === -1 ? s.slice(i) : s.slice(i, nextDollar);
      out += escHtml(chunk).replace(/\n/g, '<br>');
      if (nextDollar === -1) break;
      i = nextDollar;
      // 若单个 $ 无闭合，直接转义输出并前进
      if (!(s[i] === '$' && s[i + 1] === '$' && s.indexOf('$$', i + 2) !== -1) &&
          !(s.indexOf('$', i + 1) > i + 1 && !s.slice(i + 1, s.indexOf('$', i + 1)).includes('\n'))) {
        out += '$';
        i++;
      }
    }
    return out;
  }

  const api = { escHtml, renderTex, renderRichText };
  root.EMC_MATH = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
