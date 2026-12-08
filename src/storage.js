/*
 * 本地存储：场次、另行采集的参照、钉扎试玩、哈希链。
 * 无 localStorage 时回退到内存，保证 Node 测试可运行。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StageStore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KEYS = {
    active: 'sfca.active',
    sessions: 'sfca.sessions',
    references: 'sfca.references',
    trials: 'sfca.trials',
    chain: 'sfca.chain'
  };

  const memory = {};
  const hasLS = (function () {
    try {
      return typeof localStorage !== 'undefined' && !!localStorage;
    } catch (e) { return false; }
  })();

  function read(key) {
    try {
      const raw = hasLS ? localStorage.getItem(key) : (key in memory ? memory[key] : null);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function write(key, value) {
    const raw = JSON.stringify(value);
    if (hasLS) localStorage.setItem(key, raw);
    else memory[key] = raw;
  }

  function remove(key) {
    if (hasLS) localStorage.removeItem(key);
    else delete memory[key];
  }

  function listSessions() {
    return read(KEYS.sessions) || [];
  }

  function saveSession(state) {
    const all = listSessions().filter(s => s.sessionId !== state.sessionId);
    all.unshift({
      sessionId: state.sessionId,
      seed: state.seed,
      operator: state.operator,
      clock: state.clock,
      finished: !!state.finished,
      settlement: state.settlement,
      materialId: state.references.length ? state.references[state.references.length - 1].materialId : null,
      updatedAt: new Date().toISOString()
    });
    write(KEYS.sessions, all);
    write(KEYS.active, state);
  }

  function loadActive() { return read(KEYS.active); }
  function clearActive() { remove(KEYS.active); }

  function saveReference(ref) {
    const all = read(KEYS.references) || [];
    all.unshift(ref);
    write(KEYS.references, all);
  }

  function listReferences() { return read(KEYS.references) || []; }

  function saveTrial(trial) {
    const all = read(KEYS.trials) || [];
    const idx = all.findIndex(t => t.trialId === trial.trialId);
    if (idx >= 0) all[idx] = trial; else all.unshift(trial);
    write(KEYS.trials, all);
  }

  function listTrials() { return read(KEYS.trials) || []; }

  function exportAll() {
    const out = { exportedAt: new Date().toISOString() };
    Object.keys(KEYS).forEach(k => { out[KEYS[k]] = read(KEYS[k]); });
    return out;
  }

  function importAll(data) {
    if (!data || typeof data !== 'object') throw new Error('导入数据格式不正确');
    Object.keys(KEYS).forEach(k => {
      if (data[KEYS[k]] !== undefined) write(KEYS[k], data[KEYS[k]]);
    });
  }

  function resetAll() {
    Object.keys(KEYS).forEach(k => {
      if (hasLS) localStorage.removeItem(KEYS[k]);
      else delete memory[KEYS[k]];
    });
  }

  return {
    KEYS,
    listSessions, saveSession, loadActive, clearActive,
    saveReference, listReferences,
    saveTrial, listTrials,
    exportAll, importAll, resetAll
  };
});
