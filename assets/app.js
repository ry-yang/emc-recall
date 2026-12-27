/* 电磁兼容背题复习网站 v2 · 主交互控制器 */
(function () {
  'use strict';

  const BANK = window.EMC_BANK;
  const MATH = window.EMC_MATH;
  const SRS = window.EMC_SRS;
  const STORAGE = window.EMC_STORAGE;
  const SYNC = window.EMC_SYNC;
  const EXAM = window.EMC_EXAM;

  const esc = MATH.escHtml;
  const rt = MATH.renderRichText;

  const kpMap = new Map(BANK.knowledgePoints.map(k => [k.id, k]));
  const topicMap = new Map(BANK.topics.map(t => [t.id, t]));
  const chMap = new Map(BANK.chapters.map(c => [c.num, c]));
  const qMap = new Map(BANK.questions.map(q => [q.id, q]));
  const ctMap = new Map(BANK.crossTopics.map(ct => [ct.id, ct]));

  const TYPE_LABELS = { term: '名词解释', fill: '填空题', qa: '问答题', recall: '强调复述', multi: '多选辨析' };
  const THEME_LABELS = { paper: '🎨 纸感', warm: '📜 暖纸', dark: '🌙 夜间' };
  const THEME_ORDER = ['paper', 'warm', 'dark'];

  let state = STORAGE.loadState();
  // 启动时只读扫描并无损迁移旧版 localStorage 键（绝对不写入旧键）
  const migrationReport = STORAGE.migrateFromLegacy(state, BANK);
  let autoSyncTimer = null;
  let syncingNow = false;

  function setSyncBtnText(txt) {
    const btn = document.getElementById('btn-top-sync');
    if (btn) btn.textContent = txt;
  }

  async function runCloudSync(opts) {
    const o = opts || {};
    if (syncingNow) return;
    const cfg = SYNC.loadSyncConfig();
    if (!cfg.token) {
      if (!o.silent) openBackupModal();
      return;
    }
    syncingNow = true;
    setSyncBtnText('☁️ 同步中…');
    const res = await SYNC.syncWithGist(state, cfg);
    syncingNow = false;
    if (!res.ok) {
      setSyncBtnText('☁️ 同步失败');
      if (!o.silent) showToast('云同步失败：' + res.error);
      return res;
    }
    state = res.state;
    setSyncBtnText('☁️ 已同步');
    updateSidebarStats();
    render();
    if (!o.silent) {
      const msg = res.createdNew
        ? `已新建私有 Gist 并上传（${res.stats.totalRecords} 条）`
        : res.discoveredExisting
          ? `已自动绑定私有 Gist 并合并（云端新增 ${res.stats.addedFromRemote}，更新 ${res.stats.updatedFromRemote}）`
          : `云同步完成（云端新增 ${res.stats.addedFromRemote}，更新 ${res.stats.updatedFromRemote}）`;
      showToast(msg);
    }
    if (document.getElementById('backup-modal').open) openBackupModal();
    return res;
  }

  function scheduleAutoSync() {
    const cfg = SYNC.loadSyncConfig();
    if (!cfg.autoSync || !cfg.token) return;
    clearTimeout(autoSyncTimer);
    setSyncBtnText('☁️ 待同步…');
    autoSyncTimer = setTimeout(() => { runCloudSync({ silent: true }); }, 4000);
  }

  // 当前会话视图状态（非持久化瞬时UI）
  const ui = {
    view: 'dashboard', // dashboard | chapter | papers | slides | audio | cross | review | exam | coverage
    chapter: state.lastSession.chapter || 1,
    paper: '2011',
    slideCh: 'all',
    slideStatus: 'all',
    audioCh: 'all',
    audioHintOnly: false,
    crossId: BANK.crossTopics[0] ? BANK.crossTopics[0].id : '',
    reviewTab: 'due', // due | mistakes | hinted | focus
    focusQueueIds: [],
    focusIdx: 0,
    highlightQid: '',
    coverageFilter: 'all',
    collapsedTopics: new Set(),
    expandedKps: new Set(),
    cardState: {}, // qid -> { hintLevel:0, showAnswer:false, clozeMode:false, revealedCloze:Set }
    chFilter: {
      scope: 'all', // all | primary
      sources: [], // 空数组表示全部来源
      importance: 'all',
      qType: 'all',
      status: 'all',
      keyword: '',
    },
    exam: {
      phase: 'setup', // setup | active | result
      current: null,
      answers: {},
      overrides: {},
      startedAt: 0,
      timerHandle: null,
      remainingSec: 0,
      scoreReport: null,
    },
  };

  function getCS(qid) {
    if (!ui.cardState[qid]) {
      ui.cardState[qid] = { hintLevel: 0, showAnswer: false, clozeMode: false, revealedCloze: new Set() };
    }
    return ui.cardState[qid];
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function applyTheme(t) {
    const valid = THEME_ORDER.includes(t) ? t : 'paper';
    document.documentElement.setAttribute('data-theme', valid);
    state.theme = valid;
    document.getElementById('btn-theme').textContent = THEME_LABELS[valid];
    STORAGE.saveState(state);
  }

  function recordLastSession(extra) {
    state.lastSession = Object.assign({}, state.lastSession, {
      view: ui.view,
      chapter: ui.chapter,
      paper: ui.paper,
      filters: ui.view === 'chapter' ? JSON.parse(JSON.stringify(ui.chFilter)) : state.lastSession.filters,
      updatedAt: new Date().toISOString(),
    }, extra || {});
    STORAGE.saveState(state);
  }

  function updateSidebarStats() {
    const queues = SRS.getQueues(BANK, state);
    document.getElementById('nb-due').textContent = queues.due.length;
    document.getElementById('nb-mistake').textContent = queues.mistakes.length;

    const chBox = document.getElementById('sidebar-chapters');
    chBox.innerHTML = BANK.chapters.map(c => {
      const st = SRS.getChapterStats(c.num, BANK, state);
      const active = ui.view === 'chapter' && ui.chapter === c.num;
      return `<button class="nav-item ${active ? 'active' : ''}" data-go-chapter="${c.num}">
        <span class="nav-num">${String(c.num).padStart(2, '0')}</span>
        <span class="nav-ch-title">${esc(c.title)}</span>
        <span class="nav-badge ${st.real.rate >= 80 && st.real.total > 0 ? 'ok' : ''}">${st.real.rate}%</span>
      </button>`;
    }).join('');

    document.querySelectorAll('[data-nav]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.nav === ui.view);
    });
  }

  function closeDrawer() {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('scrim').classList.remove('open');
  }

  function navigate(view, opts) {
    const o = opts || {};
    ui.view = view;
    if (o.chapter) ui.chapter = Number(o.chapter);
    if (o.paper) ui.paper = o.paper;
    if (o.highlightQid !== undefined) ui.highlightQid = o.highlightQid;
    if (o.crossId) ui.crossId = o.crossId;
    if (o.reviewTab) ui.reviewTab = o.reviewTab;
    if (o.sources) ui.chFilter.sources = o.sources.slice();
    if (o.resetFilters) {
      ui.chFilter = { scope: 'all', sources: [], importance: 'all', qType: 'all', status: 'all', keyword: '' };
    }
    closeDrawer();
    if (view !== 'exam') stopExamTimer();
    recordLastSession(o.highlightQid ? { questionId: o.highlightQid } : {});
    render();
    if (ui.highlightQid) {
      setTimeout(() => {
        const el = document.querySelector(`[data-qid="${ui.highlightQid}"]`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }

  function jumpToQuestion(qid) {
    const q = qMap.get(qid);
    if (!q) return;
    navigate('chapter', { chapter: q.primaryChapter, resetFilters: true, highlightQid: qid });
  }

  /* ==================== 通用辅助组件 ==================== */
  function starsHtml(n) {
    const k = Math.max(1, Math.min(3, n || 2));
    return `<span class="stars" title="重要程度 ${k}/3">${'★'.repeat(k)}${'☆'.repeat(3 - k)}</span>`;
  }

  function sourceBadgeHtml(tag) {
    const label = BANK.sourceLabels[tag] || tag;
    return `<span class="badge src-${esc(tag)}">${esc(label)}</span>`;
  }

  function statusBadgeHtml(qid) {
    const st = SRS.getStatus(state, qid);
    const rec = state.records[qid];
    const map = { unseen: '未学', independent: '独立答对', hinted: '提示后答对', partial: '不完整', forgot: '完全不会' };
    const dueTxt = rec && rec.due && st !== 'unseen' ? ` · ${rec.due}` : '';
    return `<span class="badge status-${st}">${map[st] || st}${esc(dueTxt)}</span>`;
  }

  function renderClozeAnswer(rawText, keywords) {
    let html = rt(rawText);
    const uniq = Array.from(new Set((keywords || []).filter(k => k && k.length >= 2))).sort((a, b) => b.length - a.length);
    let idx = 0;
    for (const kw of uniq.slice(0, 8)) {
      const ekw = esc(kw);
      // 仅替换标签外文本中的第一次出现
      const parts = html.split(/(<[^>]+>)/g);
      let replaced = false;
      for (let i = 0; i < parts.length; i += 2) {
        if (!replaced && parts[i].includes(ekw)) {
          parts[i] = parts[i].replace(ekw, `<span class="cloze-chip" data-cloze-idx="${idx++}" title="点击显露">${ekw}</span>`);
          replaced = true;
        }
      }
      html = parts.join('');
    }
    return html;
  }

  function renderKpCoreDrawer(kp, isOpen) {
    const errataList = BANK.errata.filter(e => e.kpId === kp.id);
    return `<div class="kp-core-drawer ${isOpen ? '' : 'hidden'}" data-kp-drawer="${kp.id}">
      <div class="box">
        <div class="box-title">📖 核心规范知识（唯一真相源 ${esc(kp.id)}）</div>
        <div>${rt(kp.coreAnswer)}</div>
        ${kp.formulaTex && kp.formulaTex.length ? `<div style="margin-top:6px">${kp.formulaTex.map(f => MATH.renderTex(f, true)).join('')}</div>` : ''}
      </div>
      ${kp.mnemonic ? `<div class="box mnemonic-box"><div class="box-title">💡 辅助记忆口诀</div><div style="font-weight:700">${rt(kp.mnemonic)}</div></div>` : ''}
      ${kp.causalChain && kp.causalChain.length ? `<div class="box"><div class="box-title">⚡ 物理因果链</div><div class="chain">${kp.causalChain.map((n, i) => `${i ? '<span class="chain-arrow">→</span>' : ''}<span class="chain-node">${rt(n)}</span>`).join('')}</div></div>` : ''}
      ${kp.confusables && kp.confusables.length ? `<div class="box"><div class="box-title">⚖️ 易混知识对比（三线表）</div><div class="table-wrap"><table class="three-line"><thead><tr><th>对比项</th><th>核心差异</th><th>易错陷阱</th></tr></thead><tbody>${kp.confusables.map(c => `<tr><td><strong>${rt(c.vs)}</strong></td><td>${rt(c.diff)}</td><td>${rt(c.trap)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
      ${(kp.pitfalls && kp.pitfalls.length) || errataList.length ? `<div class="box pitfall-box"><div class="box-title">⚠️ 资料纠错与适用条件</div><ul style="margin:2px 0 0;padding-left:18px">${(kp.pitfalls || []).map(p => `<li>${rt(p)}</li>`).join('')}${errataList.map(e => `<li><strong>${esc(e.id)}（${esc(e.type)}）</strong>：${rt(e.summary)}</li>`).join('')}</ul></div>` : ''}
      ${kp.audioNotes && kp.audioNotes.length ? `<div class="box"><div class="box-title">🎧 关联老师课堂录音时间戳</div><ul style="margin:2px 0 0;padding-left:18px">${kp.audioNotes.map(a => `<li><code>第${a.chapter}讲 ${esc(a.timestamp)}</code>${a.isExamHint ? ' <span class="badge src-teacher_emphasis">考试提示/举例</span>' : ''} ${rt(a.summary)}</li>`).join('')}</ul></div>` : ''}
    </div>`;
  }

  function renderQuestionCard(q, opts) {
    const o = opts || {};
    const kp = kpMap.get(q.kpId);
    const cs = getCS(q.id);
    const rec = state.records[q.id] || {};
    const isCrossHere = o.contextChapter && q.primaryChapter !== o.contextChapter;
    const isHi = ui.highlightQid === q.id;

    // 题源编号徽章
    let idBadge = '';
    if (q.paper) idBadge = `<span class="badge paper-id">${esc(q.paper.recordKey)} · 规范p${q.paper.normPage}</span>`;
    else if (q.slideRef) idBadge = `<span class="badge paper-id">第${q.slideRef.chapter}讲 p${q.slideRef.page} ${esc(q.slideRef.qNo)}</span>`;
    else if (q.mockLabel) idBadge = `<span class="badge paper-id">${esc(q.mockLabel)}</span>`;
    else if (q.audioRefs && q.audioRefs[0]) idBadge = `<span class="badge paper-id">第${q.audioRefs[0].chapter}讲 ${esc(q.audioRefs[0].timestamp)}</span>`;

    // 渲染题干（填空题支持行内输入框）
    let promptHtml = '';
    if (q.questionType === 'fill' && q.blanks && q.blanks.length > 0 && q.prompt.includes('＿＿') || (q.questionType === 'fill' && q.prompt.includes('____'))) {
      const sep = q.prompt.includes('＿＿') ? '＿＿' : '____';
      const parts = q.prompt.split(sep);
      let bi = 0;
      promptHtml = parts.map((p, k) => {
        if (k < parts.length - 1 && bi < q.blanks.length) {
          const val = (rec.myBlanks && rec.myBlanks[bi]) || '';
          const inp = `<input class="blank-input" type="text" data-blank-q="${q.id}" data-blank-i="${bi}" value="${esc(val)}" placeholder="空${bi + 1}" aria-label="填空${bi + 1}">`;
          bi++;
          return rt(p) + inp;
        }
        return rt(p);
      }).join('');
      // 若题干空位少于 blanks 数组（如“有哪些？”类填空），额外补写输入框
      if (bi < q.blanks.length) {
        promptHtml += `<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${q.blanks.slice(bi).map((_, idx) => {
          const rIdx = bi + idx;
          const val = (rec.myBlanks && rec.myBlanks[rIdx]) || '';
          return `<input class="blank-input" type="text" data-blank-q="${q.id}" data-blank-i="${rIdx}" value="${esc(val)}" placeholder="答案${rIdx + 1}">`;
        }).join('')}</div>`;
      }
    } else if (q.questionType === 'fill' && q.blanks && q.blanks.length > 0) {
      promptHtml = `${rt(q.prompt)}<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${q.blanks.map((_, idx) => {
        const val = (rec.myBlanks && rec.myBlanks[idx]) || '';
        return `<input class="blank-input" type="text" data-blank-q="${q.id}" data-blank-i="${idx}" value="${esc(val)}" placeholder="答案${idx + 1}">`;
      }).join('')}</div>`;
    } else {
      promptHtml = rt(q.prompt);
    }

    const hints = (kp && kp.hints) || ['回想本讲物理机理', '分点组织答案', '检查关键词与适用条件'];
    const shownHints = hints.slice(0, cs.hintLevel);
    const ansBody = cs.clozeMode
      ? renderClozeAnswer(q.specificAnswer, kp ? kp.clozeKeywords : [])
      : rt(q.specificAnswer);

    return `<article class="q-card ${o.standalone ? 'standalone' : ''} ${isHi ? 'highlighted' : ''}" data-qid="${q.id}">
      <div class="q-badges">
        ${idBadge}
        ${q.sourceTags.map(sourceBadgeHtml).join('')}
        <span class="badge status-unseen">${esc(TYPE_LABELS[q.questionType] || q.questionType)}</span>
        ${isCrossHere ? `<span class="badge cross">跨章关联 · 主讲第${q.primaryChapter}讲</span>` : ''}
        ${statusBadgeHtml(q.id)}
      </div>

      ${o.showKpLink && kp ? `<div style="font-size:12.5px;color:var(--muted);margin-bottom:4px">
        归属知识点：<button class="ch-pill primary" data-jump-q="${q.id}">${esc(kp.id)} · ${esc(kp.title)}</button>
        ${q.chapters.map(c => `<button class="ch-pill" data-go-chapter="${c}">第${c}讲</button>`).join('')}
      </div>` : ''}

      <div class="q-prompt">${promptHtml}</div>
      ${q.rawPrompt && q.rawPrompt !== q.prompt ? `<div class="muted" style="font-size:12.5px;margin-top:-6px;margin-bottom:8px">原卷表述：${rt(q.rawPrompt)}</div>` : ''}

      ${q.questionType !== 'fill' ? `<textarea class="recall-area" data-ans-q="${q.id}" placeholder="先凭记忆写出关键词或答题骨架，再展开核对（自动保存）……">${esc(rec.myAnswer || '')}</textarea>` : ''}

      <div class="q-toolbar">
        <button class="small" data-hint-q="${q.id}">${cs.hintLevel >= 3 ? '已展开全部提示' : `💡 提示 (${cs.hintLevel}/3)`}</button>
        <button class="small primary" data-toggle-ans="${q.id}">${cs.showAnswer ? '隐藏答案' : '👁 显示答案'}</button>
        ${cs.showAnswer ? `<button class="small" data-toggle-cloze="${q.id}">${cs.clozeMode ? '退出关键词挖空' : '🧩 关键词挖空'}</button>` : ''}
        ${o.standalone && kp ? `<button class="small" data-toggle-kp-inline="${kp.id}">📖 口诀/因果链</button>` : ''}
        ${rec.counts ? `<span class="muted" style="font-size:12px;margin-left:auto">练习 ${rec.reps || 0} 次</span>` : ''}
      </div>

      ${shownHints.length ? `<div class="hint-stack">${shownHints.map((h, i) => `<div class="hint-item"><strong>提示 L${i + 1}：</strong>${rt(h)}</div>`).join('')}</div>` : ''}

      ${o.standalone && kp ? renderKpCoreDrawer(kp, ui.expandedKps.has(kp.id)) : ''}

      ${cs.showAnswer ? `<div class="answer-panel">
        <div class="box-title">参考答案${cs.clozeMode ? '（点击深色块显露关键词）' : ''}</div>
        <div class="answer-text">${ansBody}</div>
        ${q.blanks && q.blanks.length ? `<div style="font-size:13px;color:var(--ok)">逐空标准：${q.blanks.map((b, i) => `<strong>[${i + 1}]</strong> ${rt(b.answer)}`).join('；')}</div>` : ''}
        ${q.specificNote ? `<div class="q-source-note">📌 ${rt(q.specificNote)}</div>` : ''}
        ${kp && kp.scoringPoints && kp.scoringPoints.length ? `<div><div class="muted" style="font-size:12px;margin-bottom:4px">考场得分点自查（勾选已答到的要点）：</div><div class="sp-list">${kp.scoringPoints.map((sp, i) => {
          const chk = (rec.checkedPoints || []).includes(i);
          return `<label class="sp-item"><input type="checkbox" data-sp-q="${q.id}" data-sp-i="${i}" ${chk ? 'checked' : ''}>${rt(sp)}</label>`;
        }).join('')}</div></div>` : ''}
        <input class="q-note-input" type="text" data-note-q="${q.id}" value="${esc(rec.note || '')}" placeholder="个人易错点/补充备注（自动保存）">
        <div class="grade-row">
          ${Object.entries(SRS.GRADES).map(([g, meta]) => {
            const sel = rec.status === g;
            return `<button class="grade-btn g-${g} ${sel ? 'selected' : ''}" data-grade-q="${q.id}" data-grade="${g}">
              <span>${meta.key}. ${meta.label}</span>
              <small>${g === 'independent' ? '拉长间隔' : g === 'hinted' ? '短期复测' : g === 'partial' ? '入错题·1天' : '入错题·今日'}</small>
            </button>`;
          }).join('')}
        </div>
      </div>` : ''}
    </article>`;
  }

  /* ==================== 各视图渲染 ==================== */
  function renderDashboard() {
    document.getElementById('topbar-title').textContent = '总览与今日任务';
    const queues = SRS.getQueues(BANK, state);
    const allM = SRS.computeMastery(BANK.questions, state);
    const realQs = BANK.questions.filter(q => q.primarySourceType === 'past_exam_real');
    const realM = SRS.computeMastery(realQs, state);
    const ls = state.lastSession;
    const lastCh = chMap.get(ls.chapter || 1);

    let html = '';
    if (migrationReport && migrationReport.keysProcessed.length > 0) {
      html += `<div class="ok-banner">✅ 已只读无损迁移旧版记录（${esc(migrationReport.keysProcessed.join('、'))}）：迁移作答 ${migrationReport.migratedAnswers} 条，状态 ${migrationReport.migratedStatuses} 条。原始旧键未做任何修改。</div>`;
    }

    html += `<section class="hero">
      <div>
        <h1>继续你的 EMC 备考</h1>
        <div class="muted">全课程 13 讲 · ${BANK.stats.knowledgePoints} 个唯一知识点 · ${BANK.stats.pastExamReal}/101 往年真题全量跨章覆盖</div>
        <div class="muted" style="margin-top:4px">上次停点：<strong>${ls.view === 'chapter' ? `第${lastCh.num}讲 ${esc(lastCh.title)}` : esc(ls.view === 'dashboard' ? '总览页面' : ls.view)}</strong>${ls.questionId ? ` · 卡片 <code>${esc(ls.questionId)}</code>` : ''}</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="primary" id="hero-continue">▶ 继续上次学习</button>
        <button id="hero-today">🔁 开始今日复习 (${queues.due.length})</button>
        <button id="hero-exam">📝 5+60+5 模拟考</button>
      </div>
    </section>`;

    html += `<section class="kpi-grid">
      <div class="kpi"><div class="kpi-label">今日到期复习</div><div class="kpi-val ${queues.due.length ? 'warn' : 'ok'}">${queues.due.length}</div><div class="kpi-sub">间隔复习队列</div></div>
      <div class="kpi"><div class="kpi-label">错题本</div><div class="kpi-val ${queues.mistakes.length ? 'bad' : 'ok'}">${queues.mistakes.length}</div><div class="kpi-sub">不会 / 回答不完整</div></div>
      <div class="kpi"><div class="kpi-label">提示依赖待独立</div><div class="kpi-val">${queues.hinted.length}</div><div class="kpi-sub">提示后答对</div></div>
      <div class="kpi"><div class="kpi-label">101 往年题掌握</div><div class="kpi-val ok">${realM.rate}%</div><div class="kpi-sub">${realM.independent}/${realM.total} 独立答对</div></div>
      <div class="kpi"><div class="kpi-label">全库已学卡片</div><div class="kpi-val">${allM.studied}/${allM.total}</div><div class="kpi-sub">综合掌握度 ${allM.score}%</div></div>
    </section>`;

    html += `<section class="panel">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px">
        <h2 style="margin:0;font-size:17px">13 讲章节学习与真题覆盖</h2>
        <button class="small" data-nav="coverage">查看 101 题覆盖核查报告 →</button>
      </div>
      <div class="ch-grid">
        ${BANK.chapters.map(c => {
          const st = SRS.getChapterStats(c.num, BANK, state);
          return `<div class="ch-tile" data-go-chapter="${c.num}">
            <div class="ch-tile-top"><span>第 ${String(c.num).padStart(2, '0')} 讲</span><span>${esc(c.examWeight)}频</span></div>
            <div class="ch-tile-name">${esc(c.title)}</div>
            <div class="progress-bar"><i style="width:${st.real.rate}%"></i></div>
            <div class="muted" style="font-size:12px">真题 ${st.real.independent}/${st.real.total}（主${st.realPrimaryCount}+跨${st.realCrossCount}）· 全部 ${st.all.total} 题</div>
          </div>`;
        }).join('')}
      </div>
    </section>`;

    html += `<section class="panel">
      <h2 style="margin:0 0 8px;font-size:17px">快速入口</h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button data-nav="papers">📜 刷三份原卷（101题）</button>
        <button data-nav="slides">📊 过2026课件设问（105题）</button>
        <button data-nav="audio">🎧 核查老师录音强调（47条）</button>
        <button data-nav="cross">🔗 按12个跨讲专题串联</button>
        <button id="dash-focus-unseen">⚡ 未学真题专注刷卡（${queues.unseenReal.length}）</button>
      </div>
    </section>`;

    document.getElementById('app').innerHTML = html;
    document.getElementById('hero-continue').onclick = continueLastSession;
    document.getElementById('hero-today').onclick = () => startFocusMode(queues.due.length ? queues.due.map(q => q.id) : queues.unseenReal.map(q => q.id));
    document.getElementById('hero-exam').onclick = () => navigate('exam');
    document.getElementById('dash-focus-unseen').onclick = () => startFocusMode(queues.unseenReal.map(q => q.id));
  }

  function filterChapterQuestions(chNum) {
    const f = ui.chFilter;
    const kw = f.keyword.trim().toLowerCase();
    return BANK.questions.filter(q => {
      if (!q.chapters.includes(chNum)) return false;
      if (f.scope === 'primary' && q.primaryChapter !== chNum) return false;
      if (f.sources.length && !f.sources.some(s => q.sourceTags.includes(s))) return false;
      if (f.importance !== 'all' && String(q.importance) !== f.importance) return false;
      if (f.qType !== 'all' && q.questionType !== f.qType) return false;
      if (f.status !== 'all') {
        const st = SRS.getStatus(state, q.id);
        if (f.status === 'due' && !SRS.isDue(state, q.id)) return false;
        else if (f.status === 'mistake' && !SRS.isMistake(state, q.id)) return false;
        else if (!['due', 'mistake'].includes(f.status) && st !== f.status) return false;
      }
      if (kw) {
        const kp = kpMap.get(q.kpId);
        const hay = `${q.prompt} ${q.specificAnswer} ${q.id} ${(q.paper && q.paper.recordKey) || ''} ${(kp && kp.title) || ''} ${(kp && kp.coreAnswer) || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }

  function renderChapter() {
    const ch = chMap.get(ui.chapter) || BANK.chapters[0];
    document.getElementById('topbar-title').textContent = `第 ${String(ch.num).padStart(2, '0')} 讲 · ${ch.title}`;
    const st = SRS.getChapterStats(ch.num, BANK, state);
    const f = ui.chFilter;
    const matched = filterChapterQuestions(ch.num);

    // 严格按「逻辑专题 -> 知识点 -> 问题卡片」层级分组
    const chTopics = BANK.topics.filter(t => t.chapter === ch.num).sort((a, b) => a.order - b.order);

    let html = `<section class="panel">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
        <div style="flex:1;min-width:240px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="kp-id">第 ${String(ch.num).padStart(2, '0')} 讲</span>
            <h1 style="margin:0;font-size:22px">${esc(ch.title)}</h1>
            <span class="badge src-past_exam_real">${esc(ch.examWeight)}频</span>
          </div>
          <div class="muted" style="margin-top:5px"><strong>本讲主线：</strong>${esc(ch.route)}</div>
          <div class="muted" style="margin-top:3px"><strong>资料边界：</strong>${esc(ch.sourceNotice)}</div>
        </div>
        <div style="min-width:190px">
          <div class="muted">往年真题：<strong>${st.real.independent}/${st.real.total}</strong>（主${st.realPrimaryCount}+跨${st.realCrossCount}）</div>
          <div class="progress-bar"><i style="width:${st.real.rate}%"></i></div>
          <div class="muted">全部相关：<strong>${st.all.studied}/${st.all.total}</strong> 已学</div>
        </div>
      </div>
    </section>`;

    const srcOpts = [
      ['past_exam_real', '真实往年题'],
      ['norm_supplement', '规范补缺'],
      ['slide_question', '课件设问'],
      ['teacher_emphasis', '老师强调'],
      ['ai_mock', 'AI模拟/复述'],
    ];

    html += `<section class="filter-bar" aria-label="组合筛选">
      <div class="filter-row">
        <span class="filter-label">视角</span>
        <button class="chip ${f.scope === 'all' ? 'active' : ''}" data-f-scope="all">全部相关（含跨章）</button>
        <button class="chip ${f.scope === 'primary' ? 'active' : ''}" data-f-scope="primary">仅本讲主讲</button>
        <span style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap">
          <button class="small" id="btn-only-real">🎯 一键仅看往年题</button>
          <button class="small" id="btn-reset-filter">重置</button>
          <button class="small primary" id="btn-focus-filtered">专注背这 ${matched.length} 题</button>
        </span>
      </div>
      <div class="filter-row">
        <span class="filter-label">来源</span>
        ${srcOpts.map(([k, lbl]) => `<button class="chip ${f.sources.includes(k) ? 'active' : ''}" data-f-src="${k}">${lbl}</button>`).join('')}
        <span class="muted" style="font-size:12px">（可多选组合）</span>
      </div>
      <div class="filter-row">
        <span class="filter-label">条件</span>
        <select id="f-importance" aria-label="重要程度">
          <option value="all" ${f.importance === 'all' ? 'selected' : ''}>全部重要度</option>
          <option value="3" ${f.importance === '3' ? 'selected' : ''}>★★★ 必背</option>
          <option value="2" ${f.importance === '2' ? 'selected' : ''}>★★ 重点</option>
          <option value="1" ${f.importance === '1' ? 'selected' : ''}>★ 了解</option>
        </select>
        <select id="f-qtype" aria-label="题型">
          <option value="all" ${f.qType === 'all' ? 'selected' : ''}>全部题型</option>
          <option value="term" ${f.qType === 'term' ? 'selected' : ''}>名词解释</option>
          <option value="fill" ${f.qType === 'fill' ? 'selected' : ''}>填空题</option>
          <option value="qa" ${f.qType === 'qa' ? 'selected' : ''}>问答题</option>
          <option value="recall" ${f.qType === 'recall' ? 'selected' : ''}>强调复述</option>
          <option value="multi" ${f.qType === 'multi' ? 'selected' : ''}>多选辨析</option>
        </select>
        <select id="f-status" aria-label="掌握状态">
          <option value="all" ${f.status === 'all' ? 'selected' : ''}>全部状态</option>
          <option value="unseen" ${f.status === 'unseen' ? 'selected' : ''}>未学</option>
          <option value="forgot" ${f.status === 'forgot' ? 'selected' : ''}>完全不会</option>
          <option value="partial" ${f.status === 'partial' ? 'selected' : ''}>回答不完整</option>
          <option value="hinted" ${f.status === 'hinted' ? 'selected' : ''}>提示后答对</option>
          <option value="independent" ${f.status === 'independent' ? 'selected' : ''}>独立答对</option>
          <option value="due" ${f.status === 'due' ? 'selected' : ''}>今日到期</option>
          <option value="mistake" ${f.status === 'mistake' ? 'selected' : ''}>在错题本中</option>
        </select>
        <input type="search" id="f-keyword" value="${esc(f.keyword)}" placeholder="搜索题干 / KP / 年份…">
        <span class="muted">匹配 <strong>${matched.length}</strong> 张卡片</span>
      </div>
    </section>`;

    if (!matched.length) {
      html += `<div class="empty-state">当前筛选条件下本讲没有匹配的问题卡片。<br><button class="primary" style="margin-top:10px" id="btn-empty-reset">清除筛选条件</button></div>`;
    } else {
      for (const topic of chTopics) {
        const topicQs = matched.filter(q => q.chapterTopicMap[String(ch.num)] === topic.id);
        if (!topicQs.length) continue;

        // 专题内按知识点聚合并保留顺序
        const kpIds = [];
        for (const q of topicQs) {
          if (!kpIds.includes(q.kpId)) kpIds.push(q.kpId);
        }
        kpIds.sort((a, b) => {
          const ka = kpMap.get(a), kb = kpMap.get(b);
          const la = (ka.chapterLinks.find(x => x.chapter === ch.num) || {}).order ?? 99;
          const lb = (kb.chapterLinks.find(x => x.chapter === ch.num) || {}).order ?? 99;
          return la !== lb ? la - lb : a.localeCompare(b);
        });

        const isCollapsed = ui.collapsedTopics.has(topic.id);
        html += `<section class="topic-block">
          <div class="topic-head" data-toggle-topic="${topic.id}">
            <div>
              <h2>${topic.order}. ${esc(topic.title)}</h2>
              <div class="muted" style="font-size:12.5px">${esc(topic.desc)}</div>
            </div>
            <span class="badge status-unseen">${kpIds.length} 知识点 · ${topicQs.length} 题 ${isCollapsed ? '▸' : '▾'}</span>
          </div>
          <div class="topic-body ${isCollapsed ? 'collapsed' : ''}">`;

        for (const kpId of kpIds) {
          const kp = kpMap.get(kpId);
          const kpQs = topicQs.filter(q => q.kpId === kpId);
          const kpM = SRS.computeMastery(kpQs, state);
          const isOpen = ui.expandedKps.has(kpId);
          const isPrimaryKp = kp.primaryChapter === ch.num;

          html += `<div class="kp-group">
            <div class="kp-header">
              <div class="kp-title-row">
                <span class="kp-id">${esc(kp.id)}</span>
                <span class="kp-title">${esc(kp.title)}</span>
                ${starsHtml(kp.importance)}
                ${!isPrimaryKp ? `<span class="badge cross">跨章知识点（主讲第${kp.primaryChapter}讲）</span>` : ''}
                <button class="small" style="margin-left:auto" data-toggle-kp="${kpId}">${isOpen ? '收起共用知识包' : '📖 口诀 · 因果链 · 易混对比'}</button>
              </div>
              <div class="kp-meta-row">
                <span>关联讲次：</span>
                ${Array.from(new Set(kp.chapterLinks.map(cl => cl.chapter))).sort((a, b) => a - b).map(cn =>
                  `<button class="ch-pill ${cn === kp.primaryChapter ? 'primary' : ''}" data-go-chapter="${cn}">第${cn}讲</button>`
                ).join('')}
                ${kp.crossTopicIds.map(ctid => {
                  const ct = ctMap.get(ctid);
                  return ct ? `<button class="ch-pill" data-go-cross="${ctid}">🔗 ${esc(ct.title)}</button>` : '';
                }).join('')}
                <span style="margin-left:auto">当前匹配独立答对 ${kpM.independent}/${kpM.total}</span>
              </div>
            </div>
            ${renderKpCoreDrawer(kp, isOpen)}
            <div>
              ${kpQs.map(q => renderQuestionCard(q, { contextChapter: ch.num })).join('')}
            </div>
          </div>`;
        }
        html += `</div></section>`;
      }
    }

    document.getElementById('app').innerHTML = html;

    document.getElementById('btn-only-real').onclick = () => {
      ui.chFilter.sources = ['past_exam_real'];
      ui.chFilter.scope = 'all';
      renderChapter();
    };
    const resetFn = () => {
      ui.chFilter = { scope: 'all', sources: [], importance: 'all', qType: 'all', status: 'all', keyword: '' };
      renderChapter();
    };
    document.getElementById('btn-reset-filter').onclick = resetFn;
    const empBtn = document.getElementById('btn-empty-reset');
    if (empBtn) empBtn.onclick = resetFn;
    document.getElementById('btn-focus-filtered').onclick = () => {
      if (!matched.length) return showToast('当前没有匹配题目');
      startFocusMode(matched.map(q => q.id));
    };
    document.getElementById('f-importance').onchange = e => { ui.chFilter.importance = e.target.value; renderChapter(); };
    document.getElementById('f-qtype').onchange = e => { ui.chFilter.qType = e.target.value; renderChapter(); };
    document.getElementById('f-status').onchange = e => { ui.chFilter.status = e.target.value; renderChapter(); };
    const kwEl = document.getElementById('f-keyword');
    kwEl.oninput = e => {
      ui.chFilter.keyword = e.target.value;
      clearTimeout(kwEl._t);
      kwEl._t = setTimeout(() => {
        const pos = kwEl.selectionStart;
        renderChapter();
        const nk = document.getElementById('f-keyword');
        if (nk) { nk.focus(); nk.setSelectionRange(pos, pos); }
      }, 160);
    };
  }

  function renderPapers() {
    document.getElementById('topbar-title').textContent = '往年题逐卷（101 真实真题 + 14 补缺）';
    const tabs = [
      ['2011', '2011年卷 (31)'],
      ['2015', '2015年卷 (34)'],
      ['photo', '某年照片卷 (36)'],
      ['norm', '规范高频补缺 (14)'],
      ['all', '全部101题'],
    ];
    let list;
    if (ui.paper === 'all') list = BANK.questions.filter(q => q.primarySourceType === 'past_exam_real');
    else if (ui.paper === 'norm') list = BANK.questions.filter(q => q.primarySourceType === 'norm_supplement');
    else list = BANK.questions.filter(q => q.primarySourceType === 'past_exam_real' && q.paper && q.paper.code === ui.paper);

    const m = SRS.computeMastery(list, state);
    const notes = {
      '2011': '原PDF（高雷整理答案版，共3页）：含问答1–5、名词1–5、填空1–21；原稿末尾注明“填空题少3题”，未伪造缺题。',
      '2015': '原PDF（2015年版，共2页）：含名词1–5、填空1–24、问答1–5；规范版将填20/21合并，本站按原卷拆回独立两题。',
      'photo': '原PDF（某年试题，共6页）：第1–3页可辨认转录（名词1–5、填空1–26、问答1–5）；第4–6页为原始手写照片，模糊处不硬猜。',
      'norm': '来自《电磁兼容往年题-规范整理与参考答案》第17～19页高频补缺整理，不计入三份原卷101题统计。',
      'all': '全部三份可辨认原卷共计 101 题。每一道均已挂载在对应章节的「全部模式」与「往年题模式」下，状态实时同步。',
    };

    const orderSec = { '名词': 0, '填空': 1, '问答': 2, '补缺': 3 };
    list = list.slice().sort((a, b) => {
      if (a.paper.code !== b.paper.code) return a.paper.code.localeCompare(b.paper.code);
      const sa = orderSec[a.paper.section] ?? 9, sb = orderSec[b.paper.section] ?? 9;
      return sa !== sb ? sa - sb : a.paper.no - b.paper.no;
    });

    let html = `<div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${ui.paper === k ? 'active' : ''}" data-paper="${k}">${l}</button>`).join('')}</div>`;
    html += `<div class="notice-banner">${esc(notes[ui.paper])} ｜ 掌握度：<strong>${m.independent}/${m.total}</strong> 独立答对（${m.rate}%） <button class="small" style="margin-left:8px" id="paper-focus">专注刷本卷</button></div>`;
    html += list.map(q => renderQuestionCard(q, { standalone: true, showKpLink: true })).join('');
    document.getElementById('app').innerHTML = html;
    document.getElementById('paper-focus').onclick = () => startFocusMode(list.map(q => q.id));
  }

  function renderSlides() {
    document.getElementById('topbar-title').textContent = '2026 课件设问与短答（105 题）';
    const list = BANK.questions.filter(q => {
      if (q.primarySourceType !== 'slide_question') return false;
      if (ui.slideCh !== 'all' && q.primaryChapter !== Number(ui.slideCh)) return false;
      if (ui.slideStatus !== 'all' && SRS.getStatus(state, q.id) !== ui.slideStatus) return false;
      return true;
    });
    let html = `<div class="filter-bar"><div class="filter-row">
      <span class="filter-label">筛选</span>
      <select id="sl-ch"><option value="all">全部讲次</option>${BANK.chapters.map(c => `<option value="${c.num}" ${String(c.num) === String(ui.slideCh) ? 'selected' : ''}>第${String(c.num).padStart(2, '0')}讲 ${esc(c.title)}</option>`).join('')}</select>
      <select id="sl-st"><option value="all">全部状态</option><option value="unseen" ${ui.slideStatus === 'unseen' ? 'selected' : ''}>未学</option><option value="independent" ${ui.slideStatus === 'independent' ? 'selected' : ''}>独立答对</option><option value="partial" ${ui.slideStatus === 'partial' ? 'selected' : ''}>不完整</option><option value="forgot" ${ui.slideStatus === 'forgot' ? 'selected' : ''}>完全不会</option></select>
      <span class="muted">共 <strong>${list.length}</strong> 题</span>
    </div></div>`;
    html += list.map(q => renderQuestionCard(q, { standalone: true, showKpLink: true })).join('');
    document.getElementById('app').innerHTML = html;
    document.getElementById('sl-ch').onchange = e => { ui.slideCh = e.target.value; renderSlides(); };
    document.getElementById('sl-st').onchange = e => { ui.slideStatus = e.target.value; renderSlides(); };
  }

  function renderAudio() {
    document.getElementById('topbar-title').textContent = '老师课堂强调与录音时间戳（47 条）';
    const allNotes = [];
    for (const kp of BANK.knowledgePoints) {
      for (const a of (kp.audioNotes || [])) {
        allNotes.push(Object.assign({}, a, { kpId: kp.id, kpTitle: kp.title }));
      }
    }
    const filtered = allNotes.filter(a => {
      if (ui.audioCh !== 'all' && a.listedInChapter !== Number(ui.audioCh)) return false;
      if (ui.audioHintOnly && !a.isExamHint) return false;
      return true;
    }).sort((a, b) => a.chapter - b.chapter || a.timestamp.localeCompare(b.timestamp));

    let html = `<div class="notice-banner">依据带时间戳的录音转写正文概括（未逐秒回听音频）。第02、09讲缺独立转写；第05讲为部分转写（由第06讲开头补齐）。标有「考试提示/举例」者为老师明确点题或口头举例。</div>`;
    html += `<div class="filter-bar"><div class="filter-row">
      <select id="au-ch"><option value="all">全部讲次</option>${BANK.chapters.map(c => `<option value="${c.num}" ${String(c.num) === String(ui.audioCh) ? 'selected' : ''}>第${String(c.num).padStart(2, '0')}讲 ${esc(c.title)}</option>`).join('')}</select>
      <button class="chip ${ui.audioHintOnly ? 'active' : ''}" id="au-hint-only">🎯 仅看明确考试提示/举例</button>
      <span class="muted">显示 <strong>${filtered.length}</strong> 条摘记</span>
    </div></div>`;

    html += `<section class="panel"><div class="table-wrap"><table class="three-line">
      <thead><tr><th>讲次·时间</th><th>标注</th><th>课堂原话要点概括</th><th>关联知识点</th></tr></thead>
      <tbody>${filtered.map(a => `<tr>
        <td><code>第${String(a.chapter).padStart(2, '0')}讲 ${esc(a.timestamp)}</code></td>
        <td>${a.isExamHint ? '<span class="badge src-teacher_emphasis">考试提示/举例</span>' : '<span class="badge status-unseen">课堂讲解</span>'}</td>
        <td>${rt(a.summary)}</td>
        <td><button class="ch-pill primary" data-go-kp="${a.kpId}">${esc(a.kpId)} ${esc(a.kpTitle)}</button></td>
      </tr>`).join('')}</tbody>
    </table></div></section>`;

    document.getElementById('app').innerHTML = html;
    document.getElementById('au-ch').onchange = e => { ui.audioCh = e.target.value; renderAudio(); };
    document.getElementById('au-hint-only').onclick = () => { ui.audioHintOnly = !ui.audioHintOnly; renderAudio(); };
  }

  function renderCross() {
    document.getElementById('topbar-title').textContent = '跨讲专题串联（12 专题）';
    const ct = ctMap.get(ui.crossId) || BANK.crossTopics[0];
    const relQs = BANK.questions.filter(q => (q.crossTopicIds || []).includes(ct.id));
    const relKps = BANK.knowledgePoints.filter(k => (k.crossTopicIds || []).includes(ct.id));

    let html = `<div class="tabs">${BANK.crossTopics.map(x => `<button class="tab ${x.id === ct.id ? 'active' : ''}" data-cross="${x.id}">${esc(x.title)}</button>`).join('')}</div>`;
    html += `<section class="panel">
      <h2 style="margin:0 0 8px">${esc(ct.title)} <span class="muted" style="font-size:14px">（主讲第${ct.primaryChapter}讲 · 关联 ${ct.chapters.map(c => '第' + c + '讲').join('、')}）</span></h2>
      <div class="box mnemonic-box" style="margin-bottom:8px"><div class="box-title">背一次（核心共性）</div><div>${rt(ct.coreOnce)}</div></div>
      <div class="box"><div class="box-title">换题补充（各讲角度差异）</div><div>${rt(ct.variationNote)}</div></div>
      <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">${relKps.map(k => `<button class="ch-pill primary" data-go-kp="${k.id}">${esc(k.id)} · ${esc(k.title)}</button>`).join('')}</div>
    </section>`;
    html += relQs.map(q => renderQuestionCard(q, { standalone: true, showKpLink: true })).join('');
    document.getElementById('app').innerHTML = html;
  }

  function startFocusMode(ids) {
    if (!ids.length) return showToast('当前队列为空');
    ui.focusQueueIds = ids.slice();
    ui.focusIdx = 0;
    ui.view = 'review';
    ui.reviewTab = 'focus';
    render();
  }

  function renderReview() {
    document.getElementById('topbar-title').textContent = '错题本与间隔复习';
    const queues = SRS.getQueues(BANK, state);
    const tabs = [
      ['due', `今日到期 (${queues.due.length})`],
      ['mistakes', `错题本 (${queues.mistakes.length})`],
      ['hinted', `提示依赖 (${queues.hinted.length})`],
      ['focus', `专注背卡 (${ui.focusQueueIds.length})`],
    ];
    let html = `<div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${ui.reviewTab === k ? 'active' : ''}" data-rtab="${k}">${l}</button>`).join('')}</div>`;

    if (ui.reviewTab === 'focus') {
      const qid = ui.focusQueueIds[ui.focusIdx];
      const q = qMap.get(qid);
      if (!q) {
        html += `<div class="empty-state">专注队列已空或完成。可以从「今日到期」「错题本」或任意章节发起专注背卡。</div>`;
      } else {
        const cs = getCS(q.id);
        html += `<div class="focus-card-wrap">
          <div class="focus-nav">
            <span class="muted">进度：<strong>${ui.focusIdx + 1} / ${ui.focusQueueIds.length}</strong></span>
            <span class="muted" style="font-size:12px">快捷键：Space 显答案 · H 提示 · K 挖空 · 1~4 自评 · ←/→ 切题</span>
            <div style="display:flex;gap:6px">
              <button class="small" id="fc-prev" ${ui.focusIdx <= 0 ? 'disabled' : ''}>← 上一题</button>
              <button class="small" id="fc-next" ${ui.focusIdx >= ui.focusQueueIds.length - 1 ? 'disabled' : ''}>下一题 →</button>
            </div>
          </div>
          ${renderQuestionCard(q, { standalone: true, showKpLink: true })}
        </div>`;
      }
    } else {
      const list = ui.reviewTab === 'due' ? queues.due : ui.reviewTab === 'mistakes' ? queues.mistakes : queues.hinted;
      if (!list.length) {
        const tips = {
          due: '今天没有到期复习题，真棒！你可以去「往年题逐卷」或「按讲次学习」学新题。',
          mistakes: '错题本目前是空的！当你自评“完全不会”或“回答不完整”时会自动收录到这里。',
          hinted: '没有提示依赖项。使用提示后答对的题会暂存于此，提醒你下次脱离提示独立复测。',
        };
        html += `<div class="empty-state">${tips[ui.reviewTab]}<br><button class="primary" style="margin-top:10px" id="rv-go-papers">去刷 101 往年题</button></div>`;
      } else {
        html += `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px">
          <span class="muted">共 <strong>${list.length}</strong> 题，按优先级与到期时间排序</span>
          <div style="display:flex;gap:6px">
            <button class="small" id="rv-export-md">导出本清单 MD</button>
            <button class="small primary" id="rv-start-focus">▶ 进入专注背卡模式</button>
          </div>
        </div>`;
        html += list.map(q => renderQuestionCard(q, { standalone: true, showKpLink: true })).join('');
      }
    }

    document.getElementById('app').innerHTML = html;
    const goP = document.getElementById('rv-go-papers');
    if (goP) goP.onclick = () => navigate('papers');
    const stF = document.getElementById('rv-start-focus');
    if (stF) {
      const list = ui.reviewTab === 'due' ? queues.due : ui.reviewTab === 'mistakes' ? queues.mistakes : queues.hinted;
      stF.onclick = () => startFocusMode(list.map(q => q.id));
    }
    const exMd = document.getElementById('rv-export-md');
    if (exMd) exMd.onclick = () => {
      const md = STORAGE.exportStudyMarkdown(BANK, state, ui.reviewTab);
      STORAGE.triggerDownload(md, `电磁兼容-${ui.reviewTab === 'mistakes' ? '错题本' : '今日到期'}.md`, 'text/markdown;charset=utf-8');
      showToast('已导出 Markdown 清单');
    };
    const fp = document.getElementById('fc-prev');
    const fn = document.getElementById('fc-next');
    if (fp) fp.onclick = () => { if (ui.focusIdx > 0) { ui.focusIdx--; renderReview(); } };
    if (fn) fn.onclick = () => { if (ui.focusIdx < ui.focusQueueIds.length - 1) { ui.focusIdx++; renderReview(); } };
  }

  /* ==================== 模拟考试（5+60+5 = 100分） ==================== */
  function stopExamTimer() {
    if (ui.exam.timerHandle) {
      clearInterval(ui.exam.timerHandle);
      ui.exam.timerHandle = null;
    }
  }

  function startExam(mode, paperCode) {
    try {
      const ex = EXAM.generateMockExam(BANK, state, { mode, paperCode });
      ui.exam = {
        phase: 'active',
        current: ex,
        answers: {},
        overrides: {},
        startedAt: Date.now(),
        timerHandle: null,
        remainingSec: ex.durationMin * 60,
        scoreReport: null,
      };
      stopExamTimer();
      ui.exam.timerHandle = setInterval(() => {
        if (ui.exam.phase !== 'active') return stopExamTimer();
        ui.exam.remainingSec = Math.max(0, ui.exam.remainingSec - 1);
        const tEl = document.getElementById('exam-timer');
        if (tEl) {
          const m = Math.floor(ui.exam.remainingSec / 60);
          const s = ui.exam.remainingSec % 60;
          tEl.textContent = `⏱ ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        }
      }, 1000);
      renderExam();
      window.scrollTo({ top: 0 });
    } catch (err) {
      showToast('组卷失败：' + err.message);
    }
  }

  function renderExam() {
    document.getElementById('topbar-title').textContent = '仿真模拟考试（5名词 + 60空 + 5问答 = 100分）';
    const ex = ui.exam;

    if (ex.phase === 'setup') {
      let html = `<section class="panel">
        <h1 style="margin:0 0 6px;font-size:22px">卷面结构说明</h1>
        <div class="table-wrap"><table class="three-line">
          <thead><tr><th>题型</th><th>数量</th><th>单项分值</th><th>小计</th></tr></thead>
          <tbody>
            <tr><td>名词解释</td><td>5 道（KP互不重复）</td><td>2 分</td><td>10 分</td></tr>
            <tr><td>填空题</td><td>精准凑满 <strong>60 个空</strong>（KP互不重复）</td><td>1 分</td><td>60 分</td></tr>
            <tr><td>问答题</td><td>5 道（KP互不重复）</td><td>6 分</td><td>30 分</td></tr>
            <tr><td><strong>合计</strong></td><td>—</td><td>—</td><td><strong>100 分</strong></td></tr>
          </tbody>
        </table></div>
        <div style="margin-top:14px;display:flex;flex-wrap:wrap;gap:8px">
          <button class="primary" data-start-exam="real_priority">🎯 真题优先仿真卷</button>
          <button data-start-exam="full_balanced">📚 全课程13讲均衡卷</button>
          <button data-start-exam="weak_targeted">🔁 错题薄弱强化卷</button>
          <button data-start-exam="past_paper" data-paper-code="2011">2011原卷自测</button>
          <button data-start-exam="past_paper" data-paper-code="2015">2015原卷自测</button>
          <button data-start-exam="past_paper" data-paper-code="photo">照片原卷自测</button>
        </div>
      </section>`;

      if (state.examHistory.length) {
        html += `<section class="panel"><h2 style="margin:0 0 8px;font-size:17px">历史模考成绩</h2><div class="table-wrap"><table class="three-line">
          <thead><tr><th>时间</th><th>试卷</th><th>总分</th><th>名词 / 填空 / 问答</th></tr></thead>
          <tbody>${state.examHistory.slice(0, 12).map(h => `<tr>
            <td>${esc(new Date(h.at).toLocaleString('zh-CN'))}</td>
            <td>${esc(h.title)}</td>
            <td><strong>${h.total} / ${h.maxScore}</strong></td>
            <td>${h.termScore}/${h.termMax} · ${h.fillScore}/${h.fillMax} · ${h.qaScore}/${h.qaMax}</td>
          </tr>`).join('')}</tbody>
        </table></div></section>`;
      }
      document.getElementById('app').innerHTML = html;
      document.querySelectorAll('[data-start-exam]').forEach(btn => {
        btn.onclick = () => startExam(btn.dataset.startExam, btn.dataset.paperCode);
      });
      return;
    }

    const cur = ex.current;
    if (ex.phase === 'active') {
      let blankRunning = 0;
      const m = Math.floor(ex.remainingSec / 60), s = ex.remainingSec % 60;
      let html = `<section class="panel" style="position:sticky;top:58px;z-index:10;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 14px">
        <div><strong>${esc(cur.title)}</strong> <span class="muted">（${cur.terms.length} 名词 + ${cur.totalBlanks} 空 + ${cur.qas.length} 问答 = ${cur.maxScore} 分）</span></div>
        <div style="display:flex;align-items:center;gap:8px">
          <span id="exam-timer" class="badge paper-id">⏱ ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}</span>
          <button class="small" id="ex-quit">放弃</button>
          <button class="small primary" id="ex-submit">交卷并评分</button>
        </div>
      </section>`;

      html += `<section class="panel"><h2 style="margin:0 0 10px">一、名词解释（${cur.terms.length} 题 × 2 分 = ${cur.terms.length * 2} 分）</h2>`;
      cur.terms.forEach((q, i) => {
        html += `<div style="margin-bottom:14px">
          <div style="font-weight:700;margin-bottom:4px">${i + 1}. ${rt(q.prompt)} <span class="muted" style="font-size:12px">(${esc(q.paper ? q.paper.recordKey : q.mockLabel || '模拟')})</span></div>
          <textarea class="recall-area" data-ex-text="${q.id}" placeholder="写下规范定义……">${esc(ex.answers[q.id] || '')}</textarea>
        </div>`;
      });
      html += `</section>`;

      html += `<section class="panel"><h2 style="margin:0 0 10px">二、填空题（共 ${cur.totalBlanks} 空 × 1 分 = ${cur.totalBlanks} 分）</h2>`;
      cur.fills.forEach((q, i) => {
        const arr = Array.isArray(ex.answers[q.id]) ? ex.answers[q.id] : [];
        const sep = q.prompt.includes('＿＿') ? '＿＿' : '____';
        const parts = q.prompt.split(sep);
        let bi = 0;
        let lineHtml = '';
        if (parts.length > 1) {
          lineHtml = parts.map((p, k) => {
            if (k < parts.length - 1 && bi < q.blankCount) {
              const gNo = ++blankRunning;
              const inp = `<input class="blank-input" data-ex-fill="${q.id}" data-ex-bi="${bi}" value="${esc(arr[bi] || '')}" placeholder="(${gNo})">`;
              bi++;
              return rt(p) + inp;
            }
            return rt(p);
          }).join('');
        } else {
          lineHtml = rt(q.prompt);
        }
        if (bi < q.blankCount) {
          lineHtml += `<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:6px">${q.blanks.slice(bi).map((_, k) => {
            const gNo = ++blankRunning;
            const rIdx = bi + k;
            return `<input class="blank-input" data-ex-fill="${q.id}" data-ex-bi="${rIdx}" value="${esc(arr[rIdx] || '')}" placeholder="(${gNo})">`;
          }).join('')}</div>`;
        }
        html += `<div style="margin-bottom:12px;line-height:2"><strong>${i + 1}.</strong> ${lineHtml} <span class="muted" style="font-size:12px">[${q.blankCount}空]</span></div>`;
      });
      html += `</section>`;

      html += `<section class="panel"><h2 style="margin:0 0 10px">三、问答题（${cur.qas.length} 题 × 6 分 = ${cur.qas.length * 6} 分）</h2>`;
      cur.qas.forEach((q, i) => {
        html += `<div style="margin-bottom:14px">
          <div style="font-weight:700;margin-bottom:4px">${i + 1}. ${rt(q.prompt)} <span class="muted" style="font-size:12px">(${esc(q.paper ? q.paper.recordKey : q.mockLabel || '模拟')})</span></div>
          <textarea class="recall-area" style="min-height:92px" data-ex-text="${q.id}" placeholder="分点作答（建议至少写出3个得分点）……">${esc(ex.answers[q.id] || '')}</textarea>
        </div>`;
      });
      html += `<div style="text-align:right"><button class="primary" id="ex-submit-bottom">交卷并核对评分</button></div></section>`;

      document.getElementById('app').innerHTML = html;
      document.querySelectorAll('[data-ex-text]').forEach(el => {
        el.oninput = () => { ex.answers[el.dataset.exText] = el.value; };
      });
      document.querySelectorAll('[data-ex-fill]').forEach(el => {
        el.oninput = () => {
          const id = el.dataset.exFill, bi = Number(el.dataset.exBi);
          if (!Array.isArray(ex.answers[id])) ex.answers[id] = [];
          ex.answers[id][bi] = el.value;
        };
      });
      document.getElementById('ex-quit').onclick = () => { stopExamTimer(); ex.phase = 'setup'; renderExam(); };
      const submitFn = () => {
        stopExamTimer();
        ex.scoreReport = EXAM.scoreExam(cur, ex.answers, ex.overrides);
        ex.phase = 'result';
        renderExam();
        window.scrollTo({ top: 0 });
      };
      document.getElementById('ex-submit').onclick = submitFn;
      document.getElementById('ex-submit-bottom').onclick = submitFn;
      return;
    }

    // 结果与手动校准批阅页
    const rep = EXAM.scoreExam(cur, ex.answers, ex.overrides);
    ex.scoreReport = rep;
    const lossEntries = Object.entries(rep.chapterLoss).sort((a, b) => b[1] - a[1]);

    let html = `<section class="panel">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">
        <div>
          <h1 style="margin:0;font-size:24px">模拟考成绩单：<span style="color:var(--brand)">${rep.total}</span> / ${rep.maxScore} 分</h1>
          <div class="muted">名词解释 ${rep.termScore}/${rep.termMax} · 填空题 ${rep.fillScore}/${rep.fillMax} · 问答题 ${rep.qaScore}/${rep.qaMax}（名词与问答默认0分，请对照参考答案逐题自评校准）</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button id="ex-sync-mistakes">🔁 将失分题(${rep.wrongIds.length})加入错题本</button>
          <button class="primary" id="ex-save-history">💾 保存本次成绩</button>
          <button id="ex-new">返回组卷</button>
        </div>
      </div>
      ${lossEntries.length ? `<div style="margin-top:10px;font-size:13.5px"><strong>按章失分分布：</strong>${lossEntries.map(([ch, pts]) => `<span class="badge status-forgot" style="margin:2px">第${ch}讲 −${pts}分</span>`).join('')}</div>` : ''}
    </section>`;

    // 一、名词
    html += `<section class="panel"><h2 style="margin:0 0 8px">一、名词解释自评（每题 0~2 分）</h2>`;
    rep.termDetails.forEach((d, i) => {
      const q = qMap.get(d.id);
      html += `<div style="border-bottom:1px dashed var(--line);padding:10px 0">
        <div style="font-weight:700">${i + 1}. ${rt(q.prompt)}</div>
        <div class="muted">我的作答：${d.user ? rt(d.user) : '（未填写）'}</div>
        <div style="color:var(--ok);font-size:14px">参考答案：${rt(q.specificAnswer)}</div>
        <div style="margin-top:5px;display:flex;gap:6px;align-items:center">
          <span class="muted">得分：</span>
          ${[0, 1, 2].map(v => `<button class="chip ${d.score === v ? 'active' : ''}" data-ex-ov="${q.id}" data-ex-val="${v}">${v}分</button>`).join('')}
        </div>
      </div>`;
    });
    html += `</section>`;

    // 二、填空
    html += `<section class="panel"><h2 style="margin:0 0 8px">二、填空题核对（自动初判，可一键改判）</h2>`;
    rep.fillDetails.forEach((d, i) => {
      const q = qMap.get(d.id);
      html += `<div style="border-bottom:1px dashed var(--line);padding:8px 0">
        <div style="font-weight:650">${i + 1}. ${rt(q.prompt)} <span class="badge ${d.score === d.max ? 'status-independent' : 'status-forgot'}">${d.score}/${d.max}</span></div>
        ${d.blanks.map(b => `<div class="exam-result-blank">
          <span>空${b.idx + 1}：你写 <code>${esc(b.user || '空')}</code> ｜ 标准 <strong style="color:var(--ok)">${rt(b.answer)}</strong></span>
          <button class="chip ${b.ok ? 'active' : ''}" data-ex-fill-ov="${q.id}#${b.idx}" data-ex-fval="${b.ok ? '0' : '1'}">${b.ok ? '✓ 算对（点改错）' : '✗ 算错（点改对）'}</button>
        </div>`).join('')}
      </div>`;
    });
    html += `</section>`;

    // 三、问答
    html += `<section class="panel"><h2 style="margin:0 0 8px">三、问答题自评（每题 0~6 分）</h2>`;
    rep.qaDetails.forEach((d, i) => {
      const q = qMap.get(d.id);
      html += `<div style="border-bottom:1px dashed var(--line);padding:10px 0">
        <div style="font-weight:700">${i + 1}. ${rt(q.prompt)}</div>
        <div class="muted">我的作答：${d.user ? rt(d.user) : '（未填写）'}</div>
        <div style="color:var(--ok);font-size:14px">参考答案：${rt(q.specificAnswer)}</div>
        <div style="margin-top:5px;display:flex;gap:5px;align-items:center;flex-wrap:wrap">
          <span class="muted">得分：</span>
          ${[0, 1, 2, 3, 4, 5, 6].map(v => `<button class="chip ${d.score === v ? 'active' : ''}" data-ex-ov="${q.id}" data-ex-val="${v}">${v}</button>`).join('')}
        </div>
      </div>`;
    });
    html += `</section>`;

    document.getElementById('app').innerHTML = html;
    document.querySelectorAll('[data-ex-ov]').forEach(b => {
      b.onclick = () => { ex.overrides[b.dataset.exOv] = Number(b.dataset.exVal); renderExam(); };
    });
    document.querySelectorAll('[data-ex-fill-ov]').forEach(b => {
      b.onclick = () => { ex.overrides[b.dataset.exFillOv] = b.dataset.exFval === '1'; renderExam(); };
    });
    document.getElementById('ex-sync-mistakes').onclick = () => {
      for (const qid of rep.wrongIds) {
        const prev = SRS.ensureRecord(state, qid);
        state.records[qid] = SRS.gradeCard(prev, 'partial', { usedHint: false });
      }
      STORAGE.saveState(state);
      updateSidebarStats();
      showToast(`已将 ${rep.wrongIds.length} 道失分题同步至错题本与间隔复习`);
    };
    document.getElementById('ex-save-history').onclick = () => {
      state.examHistory.unshift({
        id: cur.id, title: cur.title, at: new Date().toISOString(),
        total: rep.total, maxScore: rep.maxScore,
        termScore: rep.termScore, termMax: rep.termMax,
        fillScore: rep.fillScore, fillMax: rep.fillMax,
        qaScore: rep.qaScore, qaMax: rep.qaMax,
      });
      STORAGE.saveState(state);
      showToast('成绩已存档');
      scheduleAutoSync();
    };
    document.getElementById('ex-new').onclick = () => { ex.phase = 'setup'; renderExam(); };
  }

  /* ==================== 题源覆盖核查页 ==================== */
  function renderCoverage() {
    document.getElementById('topbar-title').textContent = '题源覆盖核查报告（101 / 101）';
    const au = BANK.auditSummary || {};
    const pb = au.paperBreakdown || {};
    const realQs = BANK.questions.filter(q => q.primarySourceType === 'past_exam_real');
    const filteredReal = ui.coverageFilter === 'all' ? realQs : realQs.filter(q => q.paper.code === ui.coverageFilter);

    let html = `<section class="ok-banner">✅ 独立核验结论：${au.verified ? '全部通过（0 错误）' : '存在待检查项'} · 真实往年题 <strong>${au.realTotal || realQs.length}/101</strong> 全部收录，其中 <strong>${au.crossLinkedRealCount || 0}</strong> 题建立跨章节关联，均在全部关联章的「全部模式」与「往年题模式」中可见。</section>`;

    html += `<section class="panel"><h2 style="margin:0 0 8px;font-size:17px">一、三份原卷 PDF 覆盖统计</h2><div class="table-wrap"><table class="three-line">
      <thead><tr><th>卷别</th><th>名词（实/期）</th><th>填空（实/期）</th><th>问答（实/期）</th><th>合计</th><th>备注</th></tr></thead>
      <tbody>${[['2011', '2011年卷'], ['2015', '2015年卷'], ['photo', '某年照片卷']].map(([code, lbl]) => {
        const b = pb[code]; if (!b) return '';
        const a = b.actual, e = b.expected;
        return `<tr><td><strong>${lbl}</strong></td><td>${a.term}/${e.term}</td><td>${a.fill}/${e.fill}</td><td>${a.qa}/${e.qa}</td><td><strong>${a.total}/${e.total}</strong></td><td class="muted">${esc(b.note)}</td></tr>`;
      }).join('')}</tbody>
    </table></div></section>`;

    html += `<section class="panel"><h2 style="margin:0 0 8px;font-size:17px">二、13 讲主讲与跨章覆盖矩阵</h2><div class="table-wrap"><table class="three-line">
      <thead><tr><th>讲次</th><th>全部卡片</th><th>真题总数</th><th>主讲真题</th><th>跨章真题</th><th>课件设问</th><th>老师强调</th><th>AI模拟</th></tr></thead>
      <tbody>${(au.chapterStats || []).map(cs => `<tr>
        <td><button class="ch-pill primary" data-go-chapter="${cs.chapter}">第${String(cs.chapter).padStart(2, '0')}讲 ${esc(cs.title)}</button></td>
        <td>${cs.total}</td><td><strong>${cs.realTotal}</strong></td><td>${cs.realPrimary}</td><td>${cs.realCross}</td><td>${cs.slide}</td><td>${cs.teacherEmphasis}</td><td>${cs.aiMock}</td>
      </tr>`).join('')}</tbody>
    </table></div></section>`;

    html += `<section class="panel">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
        <h2 style="margin:0;font-size:17px">三、101 条往年题逐题反查（点击直达卡片）</h2>
        <div style="display:flex;gap:5px">
          ${[['all', '全部(101)'], ['2011', '2011(31)'], ['2015', '2015(34)'], ['photo', '照片卷(36)']].map(([k, l]) => `<button class="chip ${ui.coverageFilter === k ? 'active' : ''}" data-cov-f="${k}">${l}</button>`).join('')}
        </div>
      </div>
      <div class="table-wrap"><table class="three-line">
        <thead><tr><th>卷别·题号</th><th>题干摘要</th><th>知识点</th><th>全部关联章节</th></tr></thead>
        <tbody>${filteredReal.map(q => `<tr>
          <td><button class="ch-pill paper-id" data-jump-q="${q.id}">${esc(q.paper.recordKey)}</button></td>
          <td>${rt(q.prompt.slice(0, 42))}${q.prompt.length > 42 ? '…' : ''}</td>
          <td><code>${esc(q.kpId)}</code></td>
          <td>${q.chapters.map(c => `<button class="ch-pill ${c === q.primaryChapter ? 'primary' : ''}" data-go-chapter="${c}">第${c}讲</button>`).join('')}</td>
        </tr>`).join('')}</tbody>
      </table></div>
    </section>`;

    document.getElementById('app').innerHTML = html;
    document.querySelectorAll('[data-cov-f]').forEach(b => {
      b.onclick = () => { ui.coverageFilter = b.dataset.covF; renderCoverage(); };
    });
  }

  /* ==================== 跨设备云同步与数据备份中心弹窗 ==================== */
  function openBackupModal() {
    const dlg = document.getElementById('backup-modal');
    const body = document.getElementById('backup-modal-body');
    const legacy = STORAGE.detectLegacy();
    const snaps = STORAGE.loadSnapshots();
    const scfg = SYNC.loadSyncConfig();

    body.innerHTML = `<div style="display:grid;gap:12px">
      <div class="box">
        <div class="box-title">A. GitHub 私有 Gist 一键双向云同步（推荐 · 免费零服务器）</div>
        <div style="display:grid;gap:8px;margin-top:4px">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <a class="small" style="display:inline-flex;align-items:center;gap:4px;border:1px solid var(--brand);padding:5px 10px;border-radius:8px;background:var(--brand-soft);font-weight:600" href="https://github.com/settings/tokens/new?scopes=gist&description=EMC-Recall-v2-Sync" target="_blank" rel="noopener">🔑 一键前往 GitHub 生成 Token（已自动勾选 gist）</a>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <input type="password" id="sy-token" class="q-note-input" style="flex:1;min-width:190px" value="${esc(scfg.token)}" placeholder="粘贴 GitHub Token（仅需勾选 gist 权限）">
            <button class="small" id="sy-toggle-tok" type="button">显隐</button>
            ${scfg.token ? '<button class="small" id="sy-clear-tok" type="button">清除 Token</button>' : ''}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <input type="text" id="sy-gist-id" class="q-note-input" style="flex:1;min-width:190px" value="${esc(scfg.gistId)}" placeholder="Gist ID（留空则自动查找已有或新建私有 Gist）">
            <label class="small" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer">
              <input type="checkbox" id="sy-auto" ${scfg.autoSync ? 'checked' : ''}> 答题后自动同步
            </label>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <button class="small primary" id="sy-run-now" type="button">☁️ 立即双向同步</button>
            <button class="small" id="sy-save-cfg" type="button">仅保存配置</button>
            <span class="muted" style="font-size:12px">${scfg.lastSyncedAt ? `上次同步：${esc(new Date(scfg.lastSyncedAt).toLocaleString('zh-CN'))}（${esc(scfg.lastSyncedSummary)}）` : '尚未云同步'}</span>
          </div>
          <details style="font-size:12.5px;color:var(--muted)">
            <summary style="cursor:pointer;color:var(--brand)">如何 30 秒完成电脑与手机配对？（Token 仅存本机浏览器）</summary>
            <div style="padding-top:4px;line-height:1.65">
              1. 点上方「🔑 一键前往 GitHub 生成 Token」，滑到底点 <strong>Generate token</strong> 并复制。<br>
              2. 粘贴到电脑和手机的本输入框（Gist ID 留空即可），点「立即双向同步」会自动绑定你已建好的私有 Gist（<code>public: false</code>）。<br>
              3. 默认开启答题后 4 秒防抖自动同步；Token 仅存于本机 <code>emc-recall-v2-sync-cfg</code>，不会进入公开代码、备份 JSON 或同步码。
            </div>
          </details>
        </div>
      </div>

      <div class="box">
        <div class="box-title">B. 免 Token 剪贴板同步码（临时跨设备 · 一键粘贴合并）</div>
        <div style="display:grid;gap:7px">
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="small" id="sy-copy-code" type="button">📋 一键复制本机同步码</button>
            <button class="small primary" id="sy-apply-code" type="button">📥 合并同步码</button>
          </div>
          <textarea id="sy-code-input" class="recall-area" style="min-height:54px;margin:0;font-size:12px;font-family:ui-monospace,Consolas,monospace" placeholder="在此粘贴另一台设备复制的 EMC2:... 同步码，点击「合并同步码」无损合并"></textarea>
        </div>
      </div>

      <div class="box">
        <div class="box-title">1. 旧版浏览器数据检测（只读保护，绝不覆盖旧键）</div>
        ${legacy.length ? legacy.map(l => `<div>发现 <code>${esc(l.key)}</code>（${l.bytes} 字节，约 ${l.answerCount} 条作答）｜${state.legacyMigration.migratedKeys[l.key] ? '<strong style="color:var(--ok)">已迁移</strong>' : '待迁移'}</div>`).join('') : '<div class="muted">当前浏览器未检测到旧键 <code>emc-full-bank-v1</code> 或 <code>emc-active-recall-v1</code>（如在旧浏览器或以 TXT 导出，请使用下方导入）。</div>'}
        <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">
          <button class="small" id="bk-remigrate">🔄 重新只读检测并迁移旧键</button>
          <button class="small" id="bk-import-l8">📥 导入学习记录第08讲首轮批阅(7/8/7分)</button>
        </div>
      </div>

      <div class="box">
        <div class="box-title">2. 导出备份与学习清单</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="small primary" id="bk-export-json">导出完整 JSON 备份（带校验和）</button>
          <button class="small" id="bk-export-md">导出已学记录 Markdown</button>
          <button class="small" id="bk-export-mistakes">导出错题本 Markdown</button>
        </div>
      </div>

      <div class="box">
        <div class="box-title">3. 导入备份 / 旧版 TXT 作答文本</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <label class="small" style="cursor:pointer;border:1px solid var(--line);padding:5px 10px;border-radius:8px;background:var(--surface-2)">
            📂 导入 JSON（智能合并）<input type="file" id="bk-import-merge" accept=".json" hidden>
          </label>
          <label class="small" style="cursor:pointer;border:1px solid var(--line);padding:5px 10px;border-radius:8px;background:var(--surface-2)">
            ♻️ 导入 JSON（完整覆盖）<input type="file" id="bk-import-replace" accept=".json" hidden>
          </label>
          <label class="small" style="cursor:pointer;border:1px solid var(--line);padding:5px 10px;border-radius:8px;background:var(--surface-2)">
            📄 导入旧版作答 TXT<input type="file" id="bk-import-txt" accept=".txt,.md" hidden>
          </label>
        </div>
        <div class="muted" style="font-size:12px;margin-top:5px">每次导入前会自动保存一份本地回滚快照。</div>
      </div>

      <div class="box">
        <div class="box-title">4. 本地自动回滚快照（最近 5 份）</div>
        ${snaps.length ? snaps.map((s, idx) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px dashed var(--line);font-size:13px">
          <span>${esc(new Date(s.createdAt).toLocaleString('zh-CN'))} · ${esc(s.reason)}（${s.recordCount}条）</span>
          <button class="small" data-restore-snap="${idx}">恢复</button>
        </div>`).join('') : '<div class="muted">暂无快照。</div>'}
      </div>
    </div>`;

    document.getElementById('sy-toggle-tok').onclick = () => {
      const el = document.getElementById('sy-token');
      el.type = el.type === 'password' ? 'text' : 'password';
    };
    const clearTokBtn = document.getElementById('sy-clear-tok');
    if (clearTokBtn) {
      clearTokBtn.onclick = () => {
        SYNC.clearSyncToken();
        setSyncBtnText('☁️ 云同步');
        showToast('已清除本机 Token');
        openBackupModal();
      };
    }
    const readCfgForm = () => {
      const cur = SYNC.loadSyncConfig();
      cur.token = document.getElementById('sy-token').value.trim();
      cur.gistId = document.getElementById('sy-gist-id').value.trim();
      cur.autoSync = document.getElementById('sy-auto').checked;
      return cur;
    };
    document.getElementById('sy-save-cfg').onclick = () => {
      SYNC.saveSyncConfig(readCfgForm());
      showToast('已保存本机云同步配置');
      openBackupModal();
    };
    document.getElementById('sy-run-now').onclick = async () => {
      const c = readCfgForm();
      SYNC.saveSyncConfig(c);
      const btn = document.getElementById('sy-run-now');
      btn.disabled = true;
      btn.textContent = '同步中…';
      await runCloudSync({ silent: false });
      btn.disabled = false;
      btn.textContent = '☁️ 立即双向同步';
    };
    document.getElementById('sy-copy-code').onclick = async () => {
      const code = SYNC.encodeSyncCode(state);
      try {
        await navigator.clipboard.writeText(code);
        showToast(`已复制同步码（${code.length} 字符）`);
      } catch {
        const box = document.getElementById('sy-code-input');
        box.value = code;
        box.select();
        showToast('已填入下方文本框，请手动复制');
      }
    };
    document.getElementById('sy-apply-code').onclick = () => {
      const raw = document.getElementById('sy-code-input').value.trim();
      if (!raw) return showToast('请先粘贴同步码');
      const res = SYNC.importSyncCode(state, raw);
      if (!res.ok) return showToast('合并失败：' + res.error);
      state = res.state;
      updateSidebarStats();
      render();
      showToast(`同步码合并成功（云端新增 ${res.stats.addedFromRemote}，更新 ${res.stats.updatedFromRemote}）`);
      openBackupModal();
    };

    document.getElementById('bk-remigrate').onclick = () => {
      const rep = STORAGE.migrateFromLegacy(state, BANK, undefined, true);
      showToast(`迁移完成：作答 ${rep.migratedAnswers} 条，状态 ${rep.migratedStatuses} 条`);
      updateSidebarStats();
      render();
      openBackupModal();
    };
    document.getElementById('bk-import-l8').onclick = () => {
      const n = STORAGE.importLecture8History(state, BANK);
      showToast(`已导入第08讲 ${n} 条历史批阅记录`);
      updateSidebarStats();
      render();
      openBackupModal();
    };
    document.getElementById('bk-export-json').onclick = () => {
      STORAGE.triggerDownload(STORAGE.exportBackupJson(state), `EMC-Recall-v2-备份-${SRS.todayStr()}.json`, 'application/json;charset=utf-8');
      showToast('已导出带校验和的 JSON 备份');
    };
    document.getElementById('bk-export-md').onclick = () => {
      STORAGE.triggerDownload(STORAGE.exportStudyMarkdown(BANK, state, 'all'), `电磁兼容-已学作答-${SRS.todayStr()}.md`, 'text/markdown;charset=utf-8');
      showToast('已导出 Markdown 记录');
    };
    document.getElementById('bk-export-mistakes').onclick = () => {
      STORAGE.triggerDownload(STORAGE.exportStudyMarkdown(BANK, state, 'mistakes'), `电磁兼容-错题本-${SRS.todayStr()}.md`, 'text/markdown;charset=utf-8');
      showToast('已导出错题本 Markdown');
    };

    function bindFile(id, mode) {
      document.getElementById(id).onchange = e => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          const text = String(reader.result || '');
          if (mode === 'txt') {
            const res = STORAGE.importLegacyTxt(state, text, BANK);
            showToast(`旧版 TXT 匹配导入 ${res.matched} 条作答`);
          } else {
            const res = STORAGE.importBackupJson(state, text, mode);
            if (!res.ok) return showToast('导入失败：' + res.error);
            state = res.state;
            applyTheme(state.theme);
            showToast(`备份导入成功（处理 ${res.mergedCount} 条记录）`);
          }
          updateSidebarStats();
          render();
          openBackupModal();
        };
        reader.readAsText(f, 'utf-8');
      };
    }
    bindFile('bk-import-merge', 'merge');
    bindFile('bk-import-replace', 'replace');
    bindFile('bk-import-txt', 'txt');

    body.querySelectorAll('[data-restore-snap]').forEach(btn => {
      btn.onclick = () => {
        const restored = STORAGE.restoreSnapshot(Number(btn.dataset.restoreSnap));
        if (restored) {
          state = restored;
          applyTheme(state.theme);
          updateSidebarStats();
          render();
          openBackupModal();
          showToast('已从快照恢复');
        }
      };
    });

    if (!dlg.open) dlg.showModal();
  }

  function continueLastSession() {
    const ls = state.lastSession || {};
    if (ls.view === 'chapter') {
      if (ls.filters) ui.chFilter = JSON.parse(JSON.stringify(ls.filters));
      navigate('chapter', { chapter: ls.chapter || 1, highlightQid: ls.questionId || '' });
    } else if (ls.view && ls.view !== 'dashboard') {
      navigate(ls.view, { paper: ls.paper || '2011', highlightQid: ls.questionId || '' });
    } else {
      navigate('chapter', { chapter: ls.chapter || 1 });
    }
  }

  function render() {
    updateSidebarStats();
    if (ui.view === 'dashboard') renderDashboard();
    else if (ui.view === 'chapter') renderChapter();
    else if (ui.view === 'papers') renderPapers();
    else if (ui.view === 'slides') renderSlides();
    else if (ui.view === 'audio') renderAudio();
    else if (ui.view === 'cross') renderCross();
    else if (ui.view === 'review') renderReview();
    else if (ui.view === 'exam') renderExam();
    else if (ui.view === 'coverage') renderCoverage();
  }

  /* ==================== 全局事件委托 ==================== */
  document.addEventListener('click', e => {
    const navBtn = e.target.closest('[data-nav]');
    if (navBtn) return navigate(navBtn.dataset.nav);

    const chBtn = e.target.closest('[data-go-chapter]');
    if (chBtn) return navigate('chapter', { chapter: Number(chBtn.dataset.goChapter) });

    const crossBtn = e.target.closest('[data-go-cross]');
    if (crossBtn) return navigate('cross', { crossId: crossBtn.dataset.goCross });

    const kpGo = e.target.closest('[data-go-kp]');
    if (kpGo) {
      const kp = kpMap.get(kpGo.dataset.goKp);
      if (kp) {
        ui.expandedKps.add(kp.id);
        const q = BANK.questions.find(x => x.kpId === kp.id);
        navigate('chapter', { chapter: kp.primaryChapter, resetFilters: true, highlightQid: q ? q.id : '' });
      }
      return;
    }

    const jq = e.target.closest('[data-jump-q]');
    if (jq) return jumpToQuestion(jq.dataset.jumpQ);

    const paperTab = e.target.closest('[data-paper]');
    if (paperTab) { ui.paper = paperTab.dataset.paper; recordLastSession(); return renderPapers(); }

    const ctTab = e.target.closest('[data-cross]');
    if (ctTab) { ui.crossId = ctTab.dataset.cross; return renderCross(); }

    const rTab = e.target.closest('[data-rtab]');
    if (rTab) { ui.reviewTab = rTab.dataset.rtab; return renderReview(); }

    const fScope = e.target.closest('[data-f-scope]');
    if (fScope) { ui.chFilter.scope = fScope.dataset.fScope; recordLastSession(); return renderChapter(); }

    const fSrc = e.target.closest('[data-f-src]');
    if (fSrc) {
      const s = fSrc.dataset.fSrc;
      const idx = ui.chFilter.sources.indexOf(s);
      if (idx === -1) ui.chFilter.sources.push(s);
      else ui.chFilter.sources.splice(idx, 1);
      recordLastSession();
      return renderChapter();
    }

    const tTopic = e.target.closest('[data-toggle-topic]');
    if (tTopic) {
      const id = tTopic.dataset.toggleTopic;
      if (ui.collapsedTopics.has(id)) ui.collapsedTopics.delete(id);
      else ui.collapsedTopics.add(id);
      return renderChapter();
    }

    const tKp = e.target.closest('[data-toggle-kp]');
    if (tKp) {
      const id = tKp.dataset.toggleKp;
      if (ui.expandedKps.has(id)) ui.expandedKps.delete(id);
      else ui.expandedKps.add(id);
      return renderChapter();
    }

    const tKpInline = e.target.closest('[data-toggle-kp-inline]');
    if (tKpInline) {
      const id = tKpInline.dataset.toggleKpInline;
      if (ui.expandedKps.has(id)) ui.expandedKps.delete(id);
      else ui.expandedKps.add(id);
      return render();
    }

    const hintBtn = e.target.closest('[data-hint-q]');
    if (hintBtn) {
      const cs = getCS(hintBtn.dataset.hintQ);
      cs.hintLevel = Math.min(3, cs.hintLevel + 1);
      return render();
    }

    const ansBtn = e.target.closest('[data-toggle-ans]');
    if (ansBtn) {
      const qid = ansBtn.dataset.toggleAns;
      const cs = getCS(qid);
      cs.showAnswer = !cs.showAnswer;
      recordLastSession({ questionId: qid });
      return render();
    }

    const clozeBtn = e.target.closest('[data-toggle-cloze]');
    if (clozeBtn) {
      const cs = getCS(clozeBtn.dataset.toggleCloze);
      cs.clozeMode = !cs.clozeMode;
      return render();
    }

    const clozeChip = e.target.closest('.cloze-chip');
    if (clozeChip) {
      clozeChip.classList.toggle('revealed');
      return;
    }

    const gradeBtn = e.target.closest('[data-grade-q]');
    if (gradeBtn) {
      const qid = gradeBtn.dataset.gradeQ;
      const grade = gradeBtn.dataset.grade;
      const cs = getCS(qid);
      const prev = SRS.ensureRecord(state, qid);
      const updated = SRS.gradeCard(prev, grade, { usedHint: cs.hintLevel > 0 });
      state.records[qid] = updated;
      STORAGE.saveState(state);
      recordLastSession({ questionId: qid });
      showToast(`已标记「${SRS.GRADES[grade].label}」· 下次复习 ${updated.due}`);
      scheduleAutoSync();
      if (ui.view === 'review' && ui.reviewTab === 'focus' && ui.focusIdx < ui.focusQueueIds.length - 1) {
        ui.focusIdx++;
      }
      return render();
    }
  });

  document.addEventListener('input', e => {
    const ansEl = e.target.closest('[data-ans-q]');
    if (ansEl) {
      const r = SRS.ensureRecord(state, ansEl.dataset.ansQ);
      r.myAnswer = ansEl.value;
      STORAGE.saveState(state);
      return;
    }
    const blankEl = e.target.closest('[data-blank-q]');
    if (blankEl) {
      const r = SRS.ensureRecord(state, blankEl.dataset.blankQ);
      r.myBlanks[Number(blankEl.dataset.blankI)] = blankEl.value;
      STORAGE.saveState(state);
      return;
    }
    const noteEl = e.target.closest('[data-note-q]');
    if (noteEl) {
      const r = SRS.ensureRecord(state, noteEl.dataset.noteQ);
      r.note = noteEl.value;
      STORAGE.saveState(state);
    }
  });

  document.addEventListener('change', e => {
    const spEl = e.target.closest('[data-sp-q]');
    if (spEl) {
      const r = SRS.ensureRecord(state, spEl.dataset.spQ);
      const i = Number(spEl.dataset.spI);
      const set = new Set(r.checkedPoints || []);
      if (spEl.checked) set.add(i); else set.delete(i);
      r.checkedPoints = Array.from(set);
      STORAGE.saveState(state);
    }
  });

  // 专注背卡快捷键
  document.addEventListener('keydown', e => {
    if (ui.view !== 'review' || ui.reviewTab !== 'focus') return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target && e.target.tagName) || '')) return;
    const qid = ui.focusQueueIds[ui.focusIdx];
    if (!qid) return;
    const cs = getCS(qid);
    if (e.code === 'Space') { e.preventDefault(); cs.showAnswer = !cs.showAnswer; renderReview(); }
    else if (e.key === 'h' || e.key === 'H') { cs.hintLevel = Math.min(3, cs.hintLevel + 1); renderReview(); }
    else if (e.key === 'k' || e.key === 'K') { if (cs.showAnswer) { cs.clozeMode = !cs.clozeMode; renderReview(); } }
    else if (e.key === 'ArrowLeft' && ui.focusIdx > 0) { ui.focusIdx--; renderReview(); }
    else if (e.key === 'ArrowRight' && ui.focusIdx < ui.focusQueueIds.length - 1) { ui.focusIdx++; renderReview(); }
    else if (cs.showAnswer && ['1', '2', '3', '4'].includes(e.key)) {
      const map = { '1': 'independent', '2': 'hinted', '3': 'partial', '4': 'forgot' };
      const g = map[e.key];
      const prev = SRS.ensureRecord(state, qid);
      state.records[qid] = SRS.gradeCard(prev, g, { usedHint: cs.hintLevel > 0 });
      STORAGE.saveState(state);
      showToast(`已标记「${SRS.GRADES[g].label}」`);
      scheduleAutoSync();
      if (ui.focusIdx < ui.focusQueueIds.length - 1) ui.focusIdx++;
      renderReview();
    }
  });

  // 顶栏与抽屉按钮
  document.getElementById('menu-btn').onclick = () => {
    document.getElementById('sidebar').classList.toggle('open');
    document.getElementById('scrim').classList.toggle('open');
  };
  document.getElementById('scrim').onclick = closeDrawer;
  document.getElementById('btn-continue').onclick = continueLastSession;
  document.getElementById('btn-theme').onclick = () => {
    const idx = (THEME_ORDER.indexOf(state.theme) + 1) % THEME_ORDER.length;
    applyTheme(THEME_ORDER[idx]);
  };
  document.getElementById('btn-open-backup').onclick = openBackupModal;
  document.getElementById('btn-top-backup').onclick = openBackupModal;
  document.getElementById('btn-top-sync').onclick = () => {
    const cfg = SYNC.loadSyncConfig();
    if (cfg.token) runCloudSync({ silent: false });
    else openBackupModal();
  };
  document.getElementById('btn-close-backup').onclick = () => document.getElementById('backup-modal').close();

  // 线上 GitHub Pages 环境隐藏未上传的本地旧版链接，避免 404
  if (typeof location !== 'undefined' && location.hostname.endsWith('github.io')) {
    const legEl = document.getElementById('legacy-local-links');
    if (legEl) legEl.textContent = '在线版 v2 · 支持私有 Gist 云同步与 JSON/MD 导出';
  }

  // 初始化
  applyTheme(state.theme || 'paper');
  render();
})();
