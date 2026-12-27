/* 持久化、旧键只读无损迁移、校验和导入导出、自动回滚快照 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'emc-recall-v2';
  const BACKUP_KEY = 'emc-recall-v2-backups';
  const LEGACY_KEYS = ['emc-full-bank-v1', 'emc-active-recall-v1'];

  function getSRS() {
    if (root.EMC_SRS) return root.EMC_SRS;
    if (typeof require === 'function') return require('./srs.js');
    throw new Error('EMC_SRS not loaded');
  }

  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }

  function createEmptyState() {
    return {
      schemaVersion: 2,
      updatedAt: new Date().toISOString(),
      theme: 'paper', // paper | warm | dark
      lastSession: {
        view: 'dashboard',
        chapter: 1,
        paper: '2011',
        questionId: '',
        filterSummary: '',
        filters: null,
        updatedAt: '',
      },
      records: {},
      examHistory: [],
      legacyMigration: {
        checkedAt: '',
        migratedKeys: {}, // key -> { migratedAt, answerCount, rawSnapshotSaved }
        damagedItems: [], // 如旧版 e61 的用户原文
        importedLecture8Review: false,
      },
      legacySnapshots: {}, // 原始旧键 JSON 只读副本，永不写回旧键
    };
  }

  function getLocalStorage(customStorage) {
    if (customStorage) return customStorage;
    try { return root.localStorage; } catch { return null; }
  }

  function loadState(customStorage) {
    const ls = getLocalStorage(customStorage);
    if (!ls) return createEmptyState();
    try {
      const raw = ls.getItem(STORAGE_KEY);
      if (!raw) return createEmptyState();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return createEmptyState();
      const base = createEmptyState();
      return Object.assign(base, parsed, {
        lastSession: Object.assign(base.lastSession, parsed.lastSession || {}),
        legacyMigration: Object.assign(base.legacyMigration, parsed.legacyMigration || {}),
        records: parsed.records || {},
        examHistory: Array.isArray(parsed.examHistory) ? parsed.examHistory : [],
        legacySnapshots: parsed.legacySnapshots || {},
      });
    } catch {
      return createEmptyState();
    }
  }

  function saveState(state, customStorage) {
    const ls = getLocalStorage(customStorage);
    if (!ls) return false;
    state.updatedAt = new Date().toISOString();
    try {
      ls.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }

  function loadSnapshots(customStorage) {
    const ls = getLocalStorage(customStorage);
    if (!ls) return [];
    try {
      const raw = ls.getItem(BACKUP_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function saveAutoSnapshot(state, reason, customStorage) {
    const ls = getLocalStorage(customStorage);
    if (!ls) return false;
    const list = loadSnapshots(ls);
    const snap = {
      id: 'snap-' + Date.now(),
      reason: reason || '自动快照',
      createdAt: new Date().toISOString(),
      recordCount: Object.keys(state.records || {}).length,
      data: JSON.stringify(state),
    };
    list.unshift(snap);
    const trimmed = list.slice(0, 5);
    try {
      ls.setItem(BACKUP_KEY, JSON.stringify(trimmed));
      return true;
    } catch {
      return false;
    }
  }

  function restoreSnapshot(index, customStorage) {
    const ls = getLocalStorage(customStorage);
    if (!ls) return null;
    const list = loadSnapshots(ls);
    const snap = list[index];
    if (!snap || !snap.data) return null;
    const restored = JSON.parse(snap.data);
    saveState(restored, ls);
    return restored;
  }

  function detectLegacy(customStorage) {
    const ls = getLocalStorage(customStorage);
    if (!ls) return [];
    const found = [];
    for (const key of LEGACY_KEYS) {
      const raw = ls.getItem(key);
      if (raw) {
        let answerCount = 0;
        try {
          const obj = JSON.parse(raw);
          answerCount = Object.values(obj.answers || {}).filter(v =>
            Array.isArray(v) ? v.some(x => String(x || '').trim()) : String(v || '').trim()
          ).length;
        } catch {
          answerCount = 0;
        }
        found.push({ key, bytes: raw.length, answerCount });
      }
    }
    return found;
  }

  function appendUniqueText(existing, incoming, prefix) {
    const cur = String(existing || '').trim();
    const inc = String(incoming || '').trim();
    if (!inc) return cur;
    if (!cur) return inc;
    if (cur.includes(inc)) return cur;
    return `${cur}\n[${prefix}] ${inc}`;
  }

  /* 只读扫描旧键并无损迁移，绝对不写入/删除旧键！ */
  function migrateFromLegacy(state, bank, customStorage, force) {
    const ls = getLocalStorage(customStorage);
    const srs = getSRS();
    const report = { migratedAnswers: 0, migratedStatuses: 0, preservedDamaged: 0, keysProcessed: [] };
    if (!ls) return report;

    const map = (bank && bank.legacyMap) || {};
    state.legacyMigration = state.legacyMigration || { checkedAt: '', migratedKeys: {}, damagedItems: [], importedLecture8Review: false };
    state.legacySnapshots = state.legacySnapshots || {};
    state.legacyMigration.checkedAt = new Date().toISOString();

    for (const key of LEGACY_KEYS) {
      if (!force && state.legacyMigration.migratedKeys[key]) continue;
      const raw = ls.getItem(key);
      if (!raw) continue;
      let old;
      try { old = JSON.parse(raw); } catch { continue; }

      // 保存原始只读快照
      state.legacySnapshots[key] = raw;
      let ansCount = 0;

      const answers = old.answers || {};
      const conf = old.conf || old.confidence || {};
      const dueMap = old.due || {};
      const reviewMap = old.review || {};

      const allOldIds = new Set([
        ...Object.keys(answers),
        ...Object.keys(conf),
        ...Object.keys(dueMap),
        ...Object.keys(reviewMap),
      ]);

      for (const oldId of allOldIds) {
        const targetId = map[oldId];
        const rawAns = answers[oldId];
        const ansStr = Array.isArray(rawAns)
          ? rawAns.map(x => String(x || '').trim()).join(' / ')
          : String(rawAns || '').trim();

        if (!targetId || targetId === 'LEGACY_DAMAGED_E61' || targetId.startsWith('KP:')) {
          if (ansStr) {
            state.legacyMigration.damagedItems.push({ oldKey: key, oldId, value: ansStr, target: targetId || 'unmapped' });
            report.preservedDamaged++;
          }
          continue;
        }

        const rec = srs.ensureRecord(state, targetId);
        if (ansStr) {
          rec.myAnswer = appendUniqueText(rec.myAnswer, ansStr, `迁移自 ${key}:${oldId}`);
          if (Array.isArray(rawAns)) rec.myBlanks = rawAns.slice();
          ansCount++;
          report.migratedAnswers++;
        }

        // 状态迁移（不覆盖用户已在新版独立评定过的结果）
        if (rec.status === 'unseen') {
          const rv = reviewMap[oldId];
          const c = conf[oldId];
          let mappedStatus = '';
          if (rv && rv.status) {
            if (rv.status === '正确') mappedStatus = 'independent';
            else if (rv.status === '基本正确' || rv.status === '部分正确') mappedStatus = 'partial';
            else if (rv.status === '错误') mappedStatus = 'forgot';
            if (rv.feedback) {
              rec.note = appendUniqueText(rec.note, rv.feedback, `旧批阅 ${oldId}`);
            }
          } else if (c) {
            if (c === 'high') mappedStatus = 'independent';
            else if (c === 'mid') mappedStatus = 'partial';
            else if (c === 'low') mappedStatus = 'forgot';
          }
          if (mappedStatus) {
            rec.status = mappedStatus;
            rec.inMistakeBook = mappedStatus === 'forgot' || mappedStatus === 'partial';
            rec.due = (typeof dueMap[oldId] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dueMap[oldId]))
              ? dueMap[oldId]
              : srs.todayStr();
            rec.lastReviewedAt = new Date().toISOString();
            report.migratedStatuses++;
          }
        }
      }

      state.legacyMigration.migratedKeys[key] = {
        migratedAt: new Date().toISOString(),
        answerCount: ansCount,
        rawSnapshotSaved: true,
      };
      report.keysProcessed.push(key);
    }

    if (report.keysProcessed.length > 0) {
      saveAutoSnapshot(state, '迁移旧版数据后自动快照', ls);
      saveState(state, ls);
    }
    return report;
  }

  /* 一键导入学习记录中已有的第08讲 AI 批阅（7/10, 8/10, 7/10） */
  function importLecture8History(state, bank, customStorage) {
    const srs = getSRS();
    const today = srs.todayStr();
    let count = 0;
    for (const q of bank.questions) {
      if (!q.legacyRecord) continue;
      const rec = srs.ensureRecord(state, q.id);
      if (!rec.myAnswer && q.legacyRecord.myAnswer) rec.myAnswer = q.legacyRecord.myAnswer;
      if (rec.status === 'unseen') {
        const updated = srs.gradeCard(rec, 'partial', { today, usedHint: false });
        updated.myAnswer = rec.myAnswer;
        updated.note = appendUniqueText(rec.note, `首轮 ${q.legacyRecord.score}/${q.legacyRecord.maxScore}：${q.legacyRecord.feedback}`, '学习记录');
        state.records[q.id] = updated;
      } else {
        rec.note = appendUniqueText(rec.note, `首轮 ${q.legacyRecord.score}/${q.legacyRecord.maxScore}：${q.legacyRecord.feedback}`, '学习记录');
      }
      count++;
    }
    state.legacyMigration.importedLecture8Review = true;
    saveAutoSnapshot(state, '导入第08讲历史批阅前/后快照', customStorage);
    saveState(state, customStorage);
    return count;
  }

  function exportBackupJson(state) {
    const payload = JSON.stringify(state);
    const envelope = {
      app: 'EMC-Recall-v2',
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      checksum: fnv1a(payload),
      recordCount: Object.keys(state.records || {}).length,
      state,
    };
    return JSON.stringify(envelope, null, 2);
  }

  function importBackupJson(state, rawText, mode, customStorage) {
    let env;
    try { env = JSON.parse(rawText); } catch { return { ok: false, error: 'JSON 格式无法解析' }; }
    if (!env || env.app !== 'EMC-Recall-v2' || !env.state || typeof env.state !== 'object') {
      return { ok: false, error: '不是有效的 EMC-Recall-v2 备份文件' };
    }
    const checkStr = JSON.stringify(env.state);
    if (env.checksum && fnv1a(checkStr) !== env.checksum) {
      return { ok: false, error: '校验和不匹配，备份文件可能已损坏或被修改' };
    }

    saveAutoSnapshot(state, `导入备份前（${mode === 'replace' ? '覆盖' : '合并'}）`, customStorage);

    if (mode === 'replace') {
      const next = Object.assign(createEmptyState(), env.state);
      saveState(next, customStorage);
      return { ok: true, state: next, mergedCount: Object.keys(next.records || {}).length };
    }

    // 智能合并：保留较新的作答时间与非空作答
    let merged = 0;
    const incomingRecords = env.state.records || {};
    for (const [qid, inRec] of Object.entries(incomingRecords)) {
      const cur = state.records[qid];
      if (!cur) {
        state.records[qid] = inRec;
        merged++;
      } else {
        const curTs = cur.lastReviewedAt || '';
        const inTs = inRec.lastReviewedAt || '';
        if (inTs > curTs) {
          const keepAns = inRec.myAnswer || cur.myAnswer;
          const keepNote = appendUniqueText(inRec.note, cur.note, '本地备注');
          state.records[qid] = Object.assign({}, cur, inRec, { myAnswer: keepAns, note: keepNote });
          merged++;
        } else {
          if (!cur.myAnswer && inRec.myAnswer) cur.myAnswer = inRec.myAnswer;
          if (inRec.note) cur.note = appendUniqueText(cur.note, inRec.note, '导入备注');
        }
      }
    }
    // 合并考试历史（按 id 去重）
    const seenExams = new Set((state.examHistory || []).map(e => e.id));
    for (const ex of env.state.examHistory || []) {
      if (ex && ex.id && !seenExams.has(ex.id)) {
        state.examHistory.push(ex);
        seenExams.add(ex.id);
      }
    }
    saveState(state, customStorage);
    return { ok: true, state, mergedCount: merged };
  }

  /* 解析旧版导出的 TXT 作答文件（全课程题库 / 第1至3讲试用版） */
  function importLegacyTxt(state, rawText, bank, customStorage) {
    const srs = getSRS();
    const text = String(rawText || '').replace(/\r\n/g, '\n');
    const blocks = text.split(/\n{2,}/);
    let matched = 0;

    function norm(s) {
      return String(s || '').replace(/[\s，。、；：？！（）()【】\[\]_"“”'‘’—…]/g, '').toLowerCase();
    }

    for (const blk of blocks) {
      const lines = blk.split('\n').map(l => l.trim()).filter(Boolean);
      const ansLine = lines.find(l => l.startsWith('我的作答：'));
      if (!ansLine) continue;
      const myAns = ansLine.slice('我的作答：'.length).trim();
      if (!myAns || myAns === '（未填写）') continue;

      const headLine = lines[0] || '';
      const qTitle = headLine.replace(/^\[[^\]]+\]\s*/, '').replace(/^\d+\.\s*/, '');
      const nTitle = norm(qTitle);
      if (!nTitle) continue;

      // 优先精准匹配题干、包含前8字，或按原卷号匹配
      const metaM = headLine.match(/\[[^\]]*?(2011|2015|照片卷)[^\]]*?(\d+)\]/);
      let target = null;
      if (metaM) {
        const pCode = metaM[1] === '2011' ? '2011' : metaM[1] === '2015' ? '2015' : 'photo';
        const pNo = Number(metaM[2]);
        const cands = bank.questions.filter(q => q.paper && q.paper.code === pCode && q.paper.no === pNo);
        if (cands.length === 1) target = cands[0];
        else if (cands.length > 1) {
          target = cands.find(q => norm(q.prompt).includes(nTitle.slice(0, 4)) || nTitle.includes(norm(q.prompt).slice(0, 4))) || cands.find(q => q.questionType === 'qa' && /说明|简述|解释|比较/.test(qTitle)) || cands[0];
        }
      }
      if (!target) {
        target = bank.questions.find(q => {
          const np = norm(q.prompt.replace(/____/g, ''));
          return np === nTitle || (np.length >= 6 && nTitle.includes(np.slice(0, 8)));
        });
      }
      if (!target) {
        // 按最长公共中文双字词得分匹配
        const bigrams = new Set();
        for (let i = 0; i < nTitle.length - 1; i++) bigrams.add(nTitle.slice(i, i + 2));
        let bestScore = 0;
        for (const q of bank.questions) {
          const np = norm(q.prompt.replace(/____/g, ''));
          let sc = 0;
          for (const bg of bigrams) { if (np.includes(bg)) sc++; }
          if (sc > bestScore) { bestScore = sc; target = q; }
        }
        if (bestScore < 2) target = null;
      }
      if (!target) {
        const kp = bank.knowledgePoints.find(k => nTitle.includes(norm(k.title)));
        if (kp) target = bank.questions.find(q => q.kpId === kp.id);
      }
      if (!target) continue;

      const rec = srs.ensureRecord(state, target.id);
      rec.myAnswer = appendUniqueText(rec.myAnswer, myAns, '旧TXT导入');
      matched++;
    }

    if (matched > 0) {
      saveAutoSnapshot(state, '导入旧TXT作答前快照', customStorage);
      saveState(state, customStorage);
    }
    return { matched };
  }

  function exportStudyMarkdown(bank, state, scope) {
    const srs = getSRS();
    const lines = [
      `# 电磁兼容背题复习导出（${scope === 'mistakes' ? '错题本' : scope === 'due' ? '今日到期' : '全部已学记录'}）`,
      `> 导出时间：${new Date().toLocaleString('zh-CN')}`,
      '',
    ];
    let list = bank.questions;
    if (scope === 'mistakes') list = list.filter(q => srs.isMistake(state, q.id));
    else if (scope === 'due') list = list.filter(q => srs.isDue(state, q.id));
    else list = list.filter(q => state.records[q.id] && (state.records[q.id].status !== 'unseen' || state.records[q.id].myAnswer));

    for (const q of list) {
      const r = state.records[q.id] || {};
      const src = q.paper ? q.paper.recordKey : (q.slideRef ? `第${q.slideRef.chapter}讲p${q.slideRef.page} ${q.slideRef.qNo}` : q.id);
      lines.push(`## [${src}] ${q.prompt}`);
      lines.push(`- 知识点：\`${q.kpId}\`｜状态：${r.status || 'unseen'}｜下次复习：${r.due || '—'}`);
      if (r.myAnswer) lines.push(`- **我的作答**：${r.myAnswer}`);
      if (r.note) lines.push(`- **我的备注**：${r.note}`);
      lines.push(`- **参考答案**：${q.specificAnswer}`);
      lines.push('');
    }
    return lines.join('\n');
  }

  function triggerDownload(content, filename, mime) {
    if (typeof document === 'undefined') return;
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const api = {
    STORAGE_KEY,
    BACKUP_KEY,
    LEGACY_KEYS,
    fnv1a,
    createEmptyState,
    loadState,
    saveState,
    loadSnapshots,
    saveAutoSnapshot,
    restoreSnapshot,
    detectLegacy,
    migrateFromLegacy,
    importLecture8History,
    exportBackupJson,
    importBackupJson,
    importLegacyTxt,
    exportStudyMarkdown,
    triggerDownload,
  };
  root.EMC_STORAGE = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
