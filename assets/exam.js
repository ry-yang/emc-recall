/* 5道名词解释(10分) + 60个填空(60分) + 5道问答(30分) = 100分 精准组卷与评分引擎 */
(function (root) {
  'use strict';

  function getSRS() {
    if (root.EMC_SRS) return root.EMC_SRS;
    if (typeof require === 'function') return require('./srs.js');
    throw new Error('EMC_SRS not loaded');
  }

  function shuffle(arr, rng) {
    const out = arr.slice();
    const rand = rng || Math.random;
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  function weightOf(q, state, mode) {
    const srs = getSRS();
    const st = srs.getStatus(state, q.id);
    const isReal = q.primarySourceType === 'past_exam_real';
    if (mode === 'real_priority') {
      return (isReal ? 100 : q.primarySourceType === 'norm_supplement' ? 60 : 25) + q.importance * 8;
    }
    if (mode === 'weak_targeted') {
      if (st === 'forgot') return 120;
      if (st === 'partial') return 95;
      if (st === 'hinted') return 70;
      if (st === 'unseen') return isReal ? 60 : 40;
      return 10;
    }
    // full_balanced: 兼顾未学与真题，但给予全部讲次较均等机会
    return (st === 'unseen' ? 50 : st === 'forgot' ? 75 : 30) + (isReal ? 20 : 12);
  }

  function pickUniqueByKp(candidates, count, usedKps, state, mode, rng, balanced) {
    const rand = rng || Math.random;
    // 加随机扰动后排序
    const scored = shuffle(candidates, rand).map(q => ({
      q,
      w: weightOf(q, state, mode) + rand() * 35,
    })).sort((a, b) => b.w - a.w);

    const picked = [];
    const seenCh = new Set();

    if (balanced) {
      // 第一轮尽量分散章节
      for (const item of scored) {
        if (picked.length >= count) break;
        if (usedKps.has(item.q.kpId)) continue;
        if (seenCh.has(item.q.primaryChapter)) continue;
        picked.push(item.q);
        usedKps.add(item.q.kpId);
        seenCh.add(item.q.primaryChapter);
      }
    }
    for (const item of scored) {
      if (picked.length >= count) break;
      if (usedKps.has(item.q.kpId)) continue;
      if (picked.some(x => x.id === item.q.id)) continue;
      picked.push(item.q);
      usedKps.add(item.q.kpId);
    }
    return picked;
  }

  /* 从候选填空题中（KP互不重复）精准凑出 sum(blankCount) === targetBlanks */
  function pickExactBlanks(candidates, targetBlanks, state, mode, rng, balanced) {
    const rand = rng || Math.random;
    // 每个 KP 先选出 1 道代表题（按模式偏好+随机性）
    const byKp = new Map();
    for (const q of candidates) {
      if (!byKp.has(q.kpId)) byKp.set(q.kpId, []);
      byKp.get(q.kpId).push(q);
    }

    const reps = [];
    for (const [, list] of byKp.entries()) {
      const sorted = shuffle(list, rand).map(q => ({ q, w: weightOf(q, state, mode) + rand() * 25 }))
        .sort((a, b) => b.w - a.w);
      reps.push(sorted[0].q);
    }

    // 按权重与空数多样性排序
    const ordered = shuffle(reps, rand).map(q => ({
      q,
      w: weightOf(q, state, mode) + (balanced ? 0 : rand() * 30) + rand() * 20,
    })).sort((a, b) => b.w - a.w).map(x => x.q);

    // 贪心选到接近目标（留 <= 6 的灵活空间），再做精确 DP/回溯补齐
    const totalAvail = ordered.reduce((s, q) => s + q.blankCount, 0);
    if (totalAvail < targetBlanks) {
      throw new Error(`候选填空总空数不足：仅 ${totalAvail} 空，无法凑满 ${targetBlanks} 空`);
    }

    // 子集和 DP：dp[s] = 使用前 idx 题凑成 s 空时上一状态
    const n = ordered.length;
    const dp = new Array(targetBlanks + 1).fill(null);
    dp[0] = { prev: -1, q: null, idx: -1 };
    for (let i = 0; i < n; i++) {
      const q = ordered[i];
      const w = q.blankCount;
      for (let s = targetBlanks; s >= w; s--) {
        if (dp[s] === null && dp[s - w] !== null) {
          dp[s] = { prev: s - w, q, idx: i };
        }
      }
      if (dp[targetBlanks] !== null && i >= Math.min(n - 1, 28)) break;
    }

    // 若严格 DP 命中，则回溯还原（并再次按原卷习惯顺序/随机排列）
    if (dp[targetBlanks] !== null) {
      const chosen = [];
      let cur = targetBlanks;
      while (cur > 0) {
        chosen.push(dp[cur].q);
        cur = dp[cur].prev;
      }
      // 保障选出来的题在章节上尽量均衡（若 balanced 且有大空数题）
      return chosen.sort((a, b) => a.primaryChapter - b.primaryChapter || a.id.localeCompare(b.id));
    }

    // 极端兜底：允许同 KP 下换用不同空数的题重新回溯
    const flat = shuffle(candidates, rand);
    const chosen = [];
    const usedKp = new Set();
    let sum = 0;
    function dfs(idx) {
      if (sum === targetBlanks) return true;
      if (sum > targetBlanks || idx >= flat.length) return false;
      const q = flat[idx];
      if (!usedKp.has(q.kpId) && sum + q.blankCount <= targetBlanks) {
        usedKp.add(q.kpId);
        chosen.push(q);
        sum += q.blankCount;
        if (dfs(idx + 1)) return true;
        sum -= q.blankCount;
        chosen.pop();
        usedKp.delete(q.kpId);
      }
      return dfs(idx + 1);
    }
    if (dfs(0)) return chosen;
    throw new Error(`无法精确凑出 ${targetBlanks} 个填空`);
  }

  function generateMockExam(bank, state, options) {
    const opts = options || {};
    const mode = opts.mode || 'real_priority'; // real_priority | full_balanced | weak_targeted | past_paper
    const rng = opts.rng || Math.random;

    if (mode === 'past_paper') {
      const paperCode = opts.paperCode || '2011';
      const qs = bank.questions.filter(q => q.primarySourceType === 'past_exam_real' && q.paper && q.paper.code === paperCode);
      const terms = qs.filter(q => q.questionType === 'term').sort((a, b) => a.paper.no - b.paper.no);
      const fills = qs.filter(q => q.questionType === 'fill').sort((a, b) => a.paper.no - b.paper.no);
      const qas = qs.filter(q => q.questionType === 'qa').sort((a, b) => a.paper.no - b.paper.no);
      const totalBlanks = fills.reduce((s, q) => s + q.blankCount, 0);
      return {
        id: `exam-${paperCode}-${Date.now()}`,
        mode,
        title: `原卷自测 · ${paperCode === 'photo' ? '某年照片卷' : paperCode + '年卷'}`,
        createdAt: new Date().toISOString(),
        terms,
        fills,
        qas,
        totalBlanks,
        maxScore: terms.length * 2 + totalBlanks + qas.length * 6,
        durationMin: 90,
      };
    }

    const termPool = bank.questions.filter(q => q.questionType === 'term');
    const fillPool = bank.questions.filter(q => q.questionType === 'fill' && q.blankCount > 0);
    const qaPool = bank.questions.filter(q => q.questionType === 'qa' && q.primarySourceType !== 'slide_question');
    const qaFallback = bank.questions.filter(q => q.questionType === 'qa');

    const usedTermQaKps = new Set();
    const balanced = mode === 'full_balanced';

    const terms = pickUniqueByKp(termPool, 5, usedTermQaKps, state, mode, rng, balanced);
    const fills = pickExactBlanks(fillPool, 60, state, mode, rng, balanced);
    const qas = pickUniqueByKp(qaPool.length >= 10 ? qaPool : qaFallback, 5, usedTermQaKps, state, mode, rng, balanced);

    const totalBlanks = fills.reduce((s, q) => s + q.blankCount, 0);
    const modeNames = {
      real_priority: '真题优先仿真卷（5+60+5）',
      full_balanced: '全课程13讲均衡模拟卷（5+60+5）',
      weak_targeted: '错题与薄弱强化卷（5+60+5）',
    };

    return {
      id: `exam-${mode}-${Date.now()}-${Math.floor(rng() * 10000)}`,
      mode,
      title: modeNames[mode] || '仿真模拟考试（5+60+5）',
      createdAt: new Date().toISOString(),
      terms,
      fills,
      qas,
      totalBlanks,
      maxScore: terms.length * 2 + totalBlanks + qas.length * 6,
      durationMin: 120,
    };
  }

  function normalizeAnswer(s) {
    return String(s || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s,，。、；;：:（）()\[\]【】"'“”‘’·•]/g, '')
      .replace(/ω/g, 'ω')
      .replace(/μ/g, 'u')
      .replace(/ohm|欧姆|欧/g, 'ω')
      .replace(/约/g, '')
      .replace(/~/g, '-').replace(/～/g, '-').replace(/—/g, '-');
  }

  function autoCheckFillBlank(userInput, blankObj) {
    const u = normalizeAnswer(userInput);
    if (!u) return false;
    const targets = [blankObj.answer].concat(blankObj.aliases || []);
    for (const t of targets) {
      const nt = normalizeAnswer(t);
      if (!nt) continue;
      if (u === nt) return true;
      if (nt.length >= 2 && (u.includes(nt) || (u.length >= 2 && nt.includes(u) && u.length >= Math.ceil(nt.length * 0.6)))) {
        return true;
      }
    }
    return false;
  }

  function scoreExam(exam, answers, overrides) {
    const ov = overrides || {};
    let termScore = 0;
    let fillScore = 0;
    let qaScore = 0;
    const chapterLoss = {};
    const wrongIds = [];

    function addLoss(ch, pts, qid) {
      if (pts > 0) {
        chapterLoss[ch] = (chapterLoss[ch] || 0) + pts;
        if (!wrongIds.includes(qid)) wrongIds.push(qid);
      }
    }

    const termDetails = exam.terms.map(q => {
      const s = ov[q.id] !== undefined ? Number(ov[q.id]) : 0;
      const clamped = Math.max(0, Math.min(2, s));
      termScore += clamped;
      addLoss(q.primaryChapter, 2 - clamped, q.id);
      return { id: q.id, max: 2, score: clamped, user: answers[q.id] || '' };
    });

    const fillDetails = exam.fills.map(q => {
      const userArr = Array.isArray(answers[q.id]) ? answers[q.id] : [];
      const blanks = q.blanks.map((b, idx) => {
        const key = `${q.id}#${idx}`;
        const auto = autoCheckFillBlank(userArr[idx] || '', b);
        const ok = ov[key] !== undefined ? !!ov[key] : auto;
        return { idx, user: userArr[idx] || '', answer: b.answer, auto, ok };
      });
      const sc = blanks.filter(b => b.ok).length;
      fillScore += sc;
      addLoss(q.primaryChapter, q.blankCount - sc, q.id);
      return { id: q.id, max: q.blankCount, score: sc, blanks };
    });

    const qaDetails = exam.qas.map(q => {
      const s = ov[q.id] !== undefined ? Number(ov[q.id]) : 0;
      const clamped = Math.max(0, Math.min(6, s));
      qaScore += clamped;
      addLoss(q.primaryChapter, 6 - clamped, q.id);
      return { id: q.id, max: 6, score: clamped, user: answers[q.id] || '' };
    });

    return {
      total: termScore + fillScore + qaScore,
      maxScore: exam.maxScore,
      termScore,
      termMax: exam.terms.length * 2,
      fillScore,
      fillMax: exam.totalBlanks,
      qaScore,
      qaMax: exam.qas.length * 6,
      chapterLoss,
      wrongIds,
      termDetails,
      fillDetails,
      qaDetails,
    };
  }

  const api = {
    generateMockExam,
    autoCheckFillBlank,
    scoreExam,
  };
  root.EMC_EXAM = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
