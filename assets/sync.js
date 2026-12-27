/* 跨设备同步引擎：GitHub 私有 Gist 一键双向同步 + 免 Token 剪贴板同步码 */
(function (root) {
  'use strict';

  const SYNC_CFG_KEY = 'emc-recall-v2-sync-cfg';
  const DEFAULT_FILENAME = 'emc-recall-v2-sync.json';
  const SYNC_CODE_PREFIX = 'EMC2:';
  const API_BASE = 'https://api.github.com';

  function getStorage() {
    if (root.EMC_STORAGE) return root.EMC_STORAGE;
    if (typeof require === 'function') return require('./storage.js');
    throw new Error('EMC_STORAGE not loaded');
  }

  function getLocalStorage(customStorage) {
    if (customStorage) return customStorage;
    try { return root.localStorage; } catch { return null; }
  }

  function defaultSyncConfig() {
    return {
      token: '',
      gistId: '',
      filename: DEFAULT_FILENAME,
      autoSync: false,
      lastSyncedAt: '',
      lastSyncedSummary: '',
    };
  }

  function loadSyncConfig(customStorage) {
    const ls = getLocalStorage(customStorage);
    if (!ls) return defaultSyncConfig();
    try {
      const raw = ls.getItem(SYNC_CFG_KEY);
      if (!raw) return defaultSyncConfig();
      const parsed = JSON.parse(raw);
      return Object.assign(defaultSyncConfig(), parsed || {});
    } catch {
      return defaultSyncConfig();
    }
  }

  function saveSyncConfig(cfg, customStorage) {
    const ls = getLocalStorage(customStorage);
    if (!ls) return false;
    const clean = Object.assign(defaultSyncConfig(), cfg || {});
    try {
      ls.setItem(SYNC_CFG_KEY, JSON.stringify(clean));
      return true;
    } catch {
      return false;
    }
  }

  function clearSyncToken(customStorage) {
    const cfg = loadSyncConfig(customStorage);
    cfg.token = '';
    cfg.autoSync = false;
    return saveSyncConfig(cfg, customStorage);
  }

  function appendUniqueNote(a, b, tag) {
    const s1 = String(a || '').trim();
    const s2 = String(b || '').trim();
    if (!s2) return s1;
    if (!s1) return s2;
    if (s1 === s2 || s1.includes(s2)) return s1;
    if (s2.includes(s1)) return s2;
    return `${s1}\n[${tag}] ${s2}`;
  }

  function mergeHistory(h1, h2) {
    const map = new Map();
    for (const item of [].concat(h1 || [], h2 || [])) {
      if (!item || typeof item !== 'object') continue;
      const key = `${item.at || ''}|${item.grade || ''}|${item.intervalDays ?? ''}`;
      if (!map.has(key)) map.set(key, item);
    }
    return Array.from(map.values())
      .sort((x, y) => String(x.at || '').localeCompare(String(y.at || '')))
      .slice(-25);
  }

  function mergeRecord(localRec, remoteRec) {
    if (!localRec) return JSON.parse(JSON.stringify(remoteRec));
    if (!remoteRec) return JSON.parse(JSON.stringify(localRec));
    const lTs = String(localRec.lastReviewedAt || '');
    const rTs = String(remoteRec.lastReviewedAt || '');
    const remoteWins = rTs > lTs;
    const winner = remoteWins ? remoteRec : localRec;
    const loser = remoteWins ? localRec : remoteRec;

    const myAnswer = String(winner.myAnswer || '').trim()
      ? winner.myAnswer
      : (loser.myAnswer || '');
    const myBlanks = Array.isArray(winner.myBlanks) && winner.myBlanks.some(x => String(x || '').trim())
      ? winner.myBlanks.slice()
      : (Array.isArray(loser.myBlanks) ? loser.myBlanks.slice() : []);
    const checkedPoints = Array.from(new Set([].concat(localRec.checkedPoints || [], remoteRec.checkedPoints || [])))
      .sort((a, b) => a - b);
    const note = appendUniqueNote(winner.note, loser.note, remoteWins ? '本机备注' : '云端备注');

    return Object.assign({}, loser, winner, {
      myAnswer,
      myBlanks,
      checkedPoints,
      note,
      history: mergeHistory(localRec.history, remoteRec.history),
      counts: {
        independent: Math.max((localRec.counts && localRec.counts.independent) || 0, (remoteRec.counts && remoteRec.counts.independent) || 0),
        hinted: Math.max((localRec.counts && localRec.counts.hinted) || 0, (remoteRec.counts && remoteRec.counts.hinted) || 0),
        partial: Math.max((localRec.counts && localRec.counts.partial) || 0, (remoteRec.counts && remoteRec.counts.partial) || 0),
        forgot: Math.max((localRec.counts && localRec.counts.forgot) || 0, (remoteRec.counts && remoteRec.counts.forgot) || 0),
      },
    });
  }

  /* 双向无损合并状态（绝不包含 token） */
  function mergeStates(localState, remoteState) {
    const STORAGE = getStorage();
    const base = STORAGE.createEmptyState();
    const loc = localState || base;
    const rem = remoteState || {};

    const mergedRecords = {};
    const allQids = new Set([
      ...Object.keys(loc.records || {}),
      ...Object.keys(rem.records || {}),
    ]);
    let addedFromRemote = 0;
    let updatedFromRemote = 0;
    for (const qid of allQids) {
      const l = loc.records && loc.records[qid];
      const r = rem.records && rem.records[qid];
      if (!l && r) addedFromRemote++;
      else if (l && r && String(r.lastReviewedAt || '') > String(l.lastReviewedAt || '')) updatedFromRemote++;
      mergedRecords[qid] = mergeRecord(l, r);
    }

    // 合并模考历史
    const examMap = new Map();
    for (const ex of [].concat(loc.examHistory || [], rem.examHistory || [])) {
      if (ex && ex.id && !examMap.has(ex.id)) examMap.set(ex.id, ex);
    }
    const mergedExamHistory = Array.from(examMap.values())
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

    // lastSession 取较新一方，便于电脑切手机「继续上次」
    const lSess = loc.lastSession || base.lastSession;
    const rSess = rem.lastSession || base.lastSession;
    const mergedSession = String(rSess.updatedAt || '') > String(lSess.updatedAt || '')
      ? Object.assign({}, base.lastSession, rSess)
      : Object.assign({}, base.lastSession, lSess);

    // legacySnapshots / legacyMigration 并集
    const mergedSnapshots = Object.assign({}, rem.legacySnapshots || {}, loc.legacySnapshots || {});
    const lMig = loc.legacyMigration || base.legacyMigration;
    const rMig = rem.legacyMigration || {};
    const damagedMap = new Map();
    for (const d of [].concat(lMig.damagedItems || [], rMig.damagedItems || [])) {
      if (d && d.oldId) damagedMap.set(`${d.oldKey || ''}:${d.oldId}`, d);
    }
    const mergedMigration = {
      checkedAt: lMig.checkedAt || rMig.checkedAt || '',
      migratedKeys: Object.assign({}, rMig.migratedKeys || {}, lMig.migratedKeys || {}),
      damagedItems: Array.from(damagedMap.values()),
      importedLecture8Review: !!(lMig.importedLecture8Review || rMig.importedLecture8Review),
    };

    const state = Object.assign(base, {
      schemaVersion: 2,
      updatedAt: new Date().toISOString(),
      theme: loc.theme || 'paper', // 主题保留本机设备偏好
      lastSession: mergedSession,
      records: mergedRecords,
      examHistory: mergedExamHistory,
      legacyMigration: mergedMigration,
      legacySnapshots: mergedSnapshots,
    });

    return {
      state,
      stats: {
        totalRecords: Object.keys(mergedRecords).length,
        addedFromRemote,
        updatedFromRemote,
        totalExams: mergedExamHistory.length,
      },
    };
  }

  /* 构造云端数据包（严格剔除任何 token 或 syncConfig） */
  function buildCloudPayload(state) {
    const STORAGE = getStorage();
    const cleanState = {
      schemaVersion: 2,
      updatedAt: state.updatedAt || new Date().toISOString(),
      lastSession: state.lastSession || {},
      records: state.records || {},
      examHistory: state.examHistory || [],
    };
    const raw = JSON.stringify(cleanState);
    return JSON.stringify({
      app: 'EMC-Recall-v2-Sync',
      schemaVersion: 2,
      syncedAt: new Date().toISOString(),
      checksum: STORAGE.fnv1a(raw),
      recordCount: Object.keys(cleanState.records).length,
      state: cleanState,
    });
  }

  function parseCloudPayload(text) {
    const STORAGE = getStorage();
    let env;
    try { env = JSON.parse(text); } catch { return { ok: false, error: '云端同步数据格式无法解析' }; }
    if (!env || env.app !== 'EMC-Recall-v2-Sync' || !env.state || typeof env.state !== 'object') {
      return { ok: false, error: '云端数据不是有效的 EMC-Recall-v2-Sync 格式' };
    }
    if (env.checksum && STORAGE.fnv1a(JSON.stringify(env.state)) !== env.checksum) {
      return { ok: false, error: '云端同步数据校验和不匹配' };
    }
    return { ok: true, state: env.state, syncedAt: env.syncedAt || '' };
  }

  function formatHttpError(status) {
    if (status === 401) return 'Token 无效或已过期（HTTP 401），请重新生成具备 gist 权限的 Token';
    if (status === 403) return '权限不足或触发频率限制（HTTP 403），请确认 Token 已勾选 gist 权限';
    if (status === 404) return '未找到指定 Gist（HTTP 404），请检查 Gist ID 或留空自动查找/新建';
    return `GitHub API 请求失败（HTTP ${status}）`;
  }

  function makeHeaders(token) {
    return {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    };
  }

  /* GitHub 私有 Gist 一键双向同步 */
  async function syncWithGist(localState, cfgInput, opts) {
    const o = opts || {};
    const fetchFn = o.fetchFn || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) return { ok: false, error: '当前环境不支持网络请求（fetch）' };

    const STORAGE = getStorage();
    const cfg = Object.assign(defaultSyncConfig(), cfgInput || loadSyncConfig(o.customStorage));
    const token = String(cfg.token || '').trim();
    if (!token) return { ok: false, error: '请先填写 GitHub Token（仅需 gist 权限）' };
    const filename = cfg.filename || DEFAULT_FILENAME;
    const headers = makeHeaders(token);

    let gistId = String(cfg.gistId || '').trim();
    let createdNew = false;
    let discoveredExisting = false;
    let remoteState = null;

    try {
      // 1. 若未填 gistId，先在当前账号的 Gist 列表中自动查找已有的同步文件
      if (!gistId) {
        const listResp = await fetchFn(`${API_BASE}/gists?per_page=50`, { method: 'GET', headers });
        if (!listResp.ok) return { ok: false, error: formatHttpError(listResp.status) };
        const gists = await listResp.json();
        if (Array.isArray(gists)) {
          const hit = gists.find(g => g && g.files && g.files[filename]);
          if (hit && hit.id) {
            gistId = hit.id;
            discoveredExisting = true;
          }
        }
      }

      // 2. 若仍未找到，创建新的私有 Gist（public: false）
      if (!gistId) {
        const body = JSON.stringify({
          description: 'EMC Recall v2 private sync backup',
          public: false,
          files: {
            [filename]: { content: buildCloudPayload(localState) },
          },
        });
        const createResp = await fetchFn(`${API_BASE}/gists`, { method: 'POST', headers, body });
        if (!createResp.ok) return { ok: false, error: formatHttpError(createResp.status) };
        const created = await createResp.json();
        gistId = created.id;
        createdNew = true;

        const nowIso = new Date().toISOString();
        const recCount = Object.keys(localState.records || {}).length;
        cfg.gistId = gistId;
        cfg.lastSyncedAt = nowIso;
        cfg.lastSyncedSummary = `已创建私有 Gist 并上传 ${recCount} 条记录`;
        saveSyncConfig(cfg, o.customStorage);
        return {
          ok: true,
          createdNew: true,
          discoveredExisting: false,
          gistId,
          state: localState,
          cfg,
          stats: { totalRecords: recCount, addedFromRemote: 0, updatedFromRemote: 0, totalExams: (localState.examHistory || []).length },
        };
      }

      // 3. 读取已有私有 Gist 内容并合并
      const getResp = await fetchFn(`${API_BASE}/gists/${encodeURIComponent(gistId)}`, { method: 'GET', headers });
      if (!getResp.ok) return { ok: false, error: formatHttpError(getResp.status) };
      const gistObj = await getResp.json();
      const fileObj = gistObj && gistObj.files && gistObj.files[filename];
      if (fileObj) {
        let rawContent = fileObj.content || '';
        if (fileObj.truncated && fileObj.raw_url) {
          const rawResp = await fetchFn(fileObj.raw_url, { method: 'GET' });
          if (!rawResp.ok) return { ok: false, error: formatHttpError(rawResp.status) };
          rawContent = await rawResp.text();
        }
        if (rawContent.trim()) {
          const parsed = parseCloudPayload(rawContent);
          if (!parsed.ok) return { ok: false, error: parsed.error };
          remoteState = parsed.state;
        }
      }

      STORAGE.saveAutoSnapshot(localState, '云同步前自动快照', o.customStorage);
      const merged = remoteState ? mergeStates(localState, remoteState) : {
        state: localState,
        stats: { totalRecords: Object.keys(localState.records || {}).length, addedFromRemote: 0, updatedFromRemote: 0, totalExams: (localState.examHistory || []).length },
      };

      STORAGE.saveState(merged.state, o.customStorage);

      // 4. 将合并后的最新数据推回私有 Gist
      const patchBody = JSON.stringify({
        files: {
          [filename]: { content: buildCloudPayload(merged.state) },
        },
      });
      const patchResp = await fetchFn(`${API_BASE}/gists/${encodeURIComponent(gistId)}`, {
        method: 'PATCH',
        headers,
        body: patchBody,
      });
      if (!patchResp.ok) return { ok: false, error: formatHttpError(patchResp.status) };

      cfg.gistId = gistId;
      cfg.lastSyncedAt = new Date().toISOString();
      cfg.lastSyncedSummary = `共 ${merged.stats.totalRecords} 条记录（云端新增 ${merged.stats.addedFromRemote}，更新 ${merged.stats.updatedFromRemote}）`;
      saveSyncConfig(cfg, o.customStorage);

      return {
        ok: true,
        createdNew,
        discoveredExisting,
        gistId,
        state: merged.state,
        cfg,
        stats: merged.stats,
      };
    } catch (err) {
      return { ok: false, error: '网络请求失败，请检查网络连接（' + (err && err.message ? err.message : '未知错误') + '）' };
    }
  }

  /* UTF-8 安全 Base64URL 编解码（兼容浏览器与 Node.js） */
  function utf8ToBase64Url(str) {
    let b64;
    if (typeof Buffer !== 'undefined') {
      b64 = Buffer.from(str, 'utf8').toString('base64');
    } else {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      b64 = btoa(bin);
    }
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToUtf8(b64url) {
    const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
    const full = b64 + pad;
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(full, 'base64').toString('utf8');
    }
    const bin = atob(full);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  /* 免 Token 剪贴板同步码（不含 legacySnapshots 与任何 Token） */
  function encodeSyncCode(state) {
    const STORAGE = getStorage();
    const compact = {
      updatedAt: (state && state.updatedAt) || new Date().toISOString(),
      lastSession: (state && state.lastSession) || {},
      records: (state && state.records) || {},
      examHistory: (state && state.examHistory) || [],
    };
    const raw = JSON.stringify(compact);
    const envelope = JSON.stringify({
      v: 2,
      cs: STORAGE.fnv1a(raw),
      d: compact,
    });
    return SYNC_CODE_PREFIX + utf8ToBase64Url(envelope);
  }

  function decodeSyncCode(code) {
    const STORAGE = getStorage();
    const trimmed = String(code || '').trim().replace(/\s+/g, '');
    if (!trimmed.startsWith(SYNC_CODE_PREFIX)) {
      return { ok: false, error: '同步码格式无效（应以 EMC2: 开头）' };
    }
    let env;
    try {
      const jsonStr = base64UrlToUtf8(trimmed.slice(SYNC_CODE_PREFIX.length));
      env = JSON.parse(jsonStr);
    } catch {
      return { ok: false, error: '同步码内容已损坏或未完整复制' };
    }
    if (!env || env.v !== 2 || !env.d || typeof env.d !== 'object') {
      return { ok: false, error: '同步码版本不兼容' };
    }
    if (!env.cs || STORAGE.fnv1a(JSON.stringify(env.d)) !== env.cs) {
      return { ok: false, error: '同步码校验和不匹配，请重新复制' };
    }
    return { ok: true, state: env.d };
  }

  function importSyncCode(localState, code, customStorage) {
    const decoded = decodeSyncCode(code);
    if (!decoded.ok) return decoded;
    const STORAGE = getStorage();
    STORAGE.saveAutoSnapshot(localState, '合并剪贴板同步码前快照', customStorage);
    const merged = mergeStates(localState, decoded.state);
    STORAGE.saveState(merged.state, customStorage);
    return { ok: true, state: merged.state, stats: merged.stats };
  }

  const api = {
    SYNC_CFG_KEY,
    DEFAULT_FILENAME,
    SYNC_CODE_PREFIX,
    defaultSyncConfig,
    loadSyncConfig,
    saveSyncConfig,
    clearSyncToken,
    mergeStates,
    buildCloudPayload,
    parseCloudPayload,
    syncWithGist,
    encodeSyncCode,
    decodeSyncCode,
    importSyncCode,
  };
  root.EMC_SYNC = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
