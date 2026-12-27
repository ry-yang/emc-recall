/* 间隔复习引擎（4档自评、错题本、提示依赖清单、掌握度聚合） */
(function (root) {
  'use strict';

  const GRADES = {
    independent: { label: '独立答对', short: '独立', color: 'ok', key: '1' },
    hinted: { label: '提示后答对', short: '提示', color: 'hint', key: '2' },
    partial: { label: '回答不完整', short: '不完整', color: 'warn', key: '3' },
    forgot: { label: '完全不会', short: '不会', color: 'bad', key: '4' },
  };

  function todayStr(dateObj) {
    const d = dateObj || new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function addDays(baseStr, days) {
    const [y, m, d] = baseStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + days);
    return todayStr(dt);
  }

  function emptyRecord() {
    return {
      status: 'unseen', // unseen | independent | hinted | partial | forgot
      myAnswer: '',
      myBlanks: [],
      note: '',
      checkedPoints: [],
      ease: 2.2,
      intervalDays: 0,
      streak: 0,
      reps: 0,
      due: '',
      lastReviewedAt: '',
      usedHintLast: false,
      inMistakeBook: false,
      needsIndependentCheck: false,
      counts: { independent: 0, hinted: 0, partial: 0, forgot: 0 },
      history: [],
    };
  }

  function ensureRecord(state, qid) {
    if (!state.records) state.records = {};
    if (!state.records[qid]) state.records[qid] = emptyRecord();
    const r = state.records[qid];
    if (!r.counts) r.counts = { independent: 0, hinted: 0, partial: 0, forgot: 0 };
    if (!r.history) r.history = [];
    if (!r.myBlanks) r.myBlanks = [];
    if (!r.checkedPoints) r.checkedPoints = [];
    if (typeof r.ease !== 'number') r.ease = 2.2;
    return r;
  }

  function gradeCard(prevRecord, grade, meta) {
    if (!GRADES[grade]) throw new Error('Invalid grade: ' + grade);
    const now = (meta && meta.now) || new Date();
    const today = (meta && meta.today) || todayStr(now);
    const r = Object.assign(emptyRecord(), prevRecord || {});
    r.counts = Object.assign({ independent: 0, hinted: 0, partial: 0, forgot: 0 }, (prevRecord && prevRecord.counts) || {});
    r.history = Array.isArray(prevRecord && prevRecord.history) ? prevRecord.history.slice(-19) : [];

    const prevInterval = Number(r.intervalDays || 0);
    let nextInterval = 0;

    if (grade === 'forgot') {
      nextInterval = 0;
      r.ease = Math.max(1.3, Number((r.ease - 0.25).toFixed(2)));
      r.streak = 0;
      r.inMistakeBook = true;
      r.needsIndependentCheck = false;
    } else if (grade === 'partial') {
      nextInterval = 1;
      r.ease = Math.max(1.3, Number((r.ease - 0.12).toFixed(2)));
      r.streak = 0;
      r.inMistakeBook = true;
      r.needsIndependentCheck = false;
    } else if (grade === 'hinted') {
      nextInterval = prevInterval >= 1 ? 2 : 1;
      r.ease = Math.max(1.4, Number((r.ease - 0.05).toFixed(2)));
      r.needsIndependentCheck = true;
      // 保留是否仍在错题本中：若先前完全不会，提示答对暂不移出，待独立答对移出
    } else if (grade === 'independent') {
      if (r.streak === 0) nextInterval = 1;
      else if (r.streak === 1) nextInterval = 3;
      else if (r.streak === 2) nextInterval = 7;
      else nextInterval = Math.min(45, Math.max(10, Math.round(prevInterval * r.ease)));
      r.ease = Math.min(2.8, Number((r.ease + 0.1).toFixed(2)));
      r.streak = (r.streak || 0) + 1;
      r.inMistakeBook = false;
      r.needsIndependentCheck = false;
    }

    r.status = grade;
    r.intervalDays = nextInterval;
    r.due = addDays(today, nextInterval);
    r.reps = (r.reps || 0) + 1;
    r.lastReviewedAt = now.toISOString();
    r.usedHintLast = !!(meta && meta.usedHint);
    r.counts[grade] = (r.counts[grade] || 0) + 1;
    r.history.push({ at: r.lastReviewedAt, grade, intervalDays: nextInterval, usedHint: r.usedHintLast });
    return r;
  }

  function getStatus(state, qid) {
    const r = state && state.records && state.records[qid];
    return r ? r.status || 'unseen' : 'unseen';
  }

  function isDue(state, qid, today) {
    const t = today || todayStr();
    const r = state && state.records && state.records[qid];
    if (!r || r.status === 'unseen' || !r.due) return false;
    return r.due <= t;
  }

  function isMistake(state, qid) {
    const r = state && state.records && state.records[qid];
    return !!(r && r.inMistakeBook);
  }

  function isHintDependent(state, qid) {
    const r = state && state.records && state.records[qid];
    return !!(r && r.needsIndependentCheck);
  }

  function statusWeight(status) {
    if (status === 'independent') return 1;
    if (status === 'hinted') return 0.7;
    if (status === 'partial') return 0.4;
    if (status === 'forgot') return 0.1;
    return 0;
  }

  function computeMastery(questions, state) {
    const total = questions.length;
    if (!total) return { total: 0, studied: 0, independent: 0, hinted: 0, partial: 0, forgot: 0, unseen: 0, rate: 0, score: 0 };
    const counts = { independent: 0, hinted: 0, partial: 0, forgot: 0, unseen: 0 };
    let weighted = 0;
    for (const q of questions) {
      const st = getStatus(state, q.id);
      counts[st] = (counts[st] || 0) + 1;
      weighted += statusWeight(st);
    }
    const studied = total - counts.unseen;
    return {
      total,
      studied,
      independent: counts.independent,
      hinted: counts.hinted,
      partial: counts.partial,
      forgot: counts.forgot,
      unseen: counts.unseen,
      rate: Math.round((counts.independent / total) * 100),
      score: Math.round((weighted / total) * 100),
    };
  }

  function getKpMastery(kpId, bank, state) {
    const qs = bank.questions.filter(q => q.kpId === kpId);
    return computeMastery(qs, state);
  }

  function getChapterStats(chNum, bank, state) {
    const all = bank.questions.filter(q => q.chapters.includes(chNum));
    const real = all.filter(q => q.sourceTags.includes('past_exam_real'));
    const realPrimary = real.filter(q => q.primaryChapter === chNum);
    const realCross = real.filter(q => q.primaryChapter !== chNum);
    return {
      chapter: chNum,
      all: computeMastery(all, state),
      real: computeMastery(real, state),
      realPrimaryCount: realPrimary.length,
      realCrossCount: realCross.length,
    };
  }

  function getQueues(bank, state, today) {
    const t = today || todayStr();
    const due = [];
    const mistakes = [];
    const hinted = [];
    const unseenReal = [];
    for (const q of bank.questions) {
      const r = state.records && state.records[q.id];
      if (isDue(state, q.id, t)) due.push(q);
      if (isMistake(state, q.id)) mistakes.push(q);
      if (isHintDependent(state, q.id)) hinted.push(q);
      if ((!r || r.status === 'unseen') && q.primarySourceType === 'past_exam_real') unseenReal.push(q);
    }
    // 排序：优先级高、完全不会、逾期久者靠前
    const prioRank = q => (q.primarySourceType === 'past_exam_real' ? 0 : q.importance === 3 ? 1 : 2);
    due.sort((a, b) => {
      const da = (state.records[a.id] && state.records[a.id].due) || '';
      const db = (state.records[b.id] && state.records[b.id].due) || '';
      if (da !== db) return da < db ? -1 : 1;
      return prioRank(a) - prioRank(b);
    });
    mistakes.sort((a, b) => {
      const sa = getStatus(state, a.id) === 'forgot' ? 0 : 1;
      const sb = getStatus(state, b.id) === 'forgot' ? 0 : 1;
      return sa !== sb ? sa - sb : prioRank(a) - prioRank(b);
    });
    return { due, mistakes, hinted, unseenReal, today: t };
  }

  const api = {
    GRADES,
    todayStr,
    addDays,
    emptyRecord,
    ensureRecord,
    gradeCard,
    getStatus,
    isDue,
    isMistake,
    isHintDependent,
    computeMastery,
    getKpMastery,
    getChapterStats,
    getQueues,
  };
  root.EMC_SRS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
