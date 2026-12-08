/*
 * 舞台脚印的清场验收 —— 核心引擎
 * 纯逻辑、无 DOM 依赖；UMD 封装，浏览器与 Node 均可加载。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClearanceEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------------- 基础工具 ---------------- */

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }

  async function sha256(text) {
    let subtle = null;
    try {
      if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
        subtle = globalThis.crypto.subtle;
      }
    } catch (e) { subtle = null; }
    if (subtle) {
      const buf = await subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    if (typeof globalThis.__nodeCrypto !== 'undefined' && globalThis.__nodeCrypto) {
      return globalThis.__nodeCrypto.createHash('sha256').update(text, 'utf8').digest('hex');
    }
    throw new Error('当前环境没有可用的 SHA-256 实现');
  }

  function uid(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function dist(a, b) { return Math.abs(a.r - b.r) + Math.abs(a.c - b.c); }

  function pathLength(waypoints) {
    let total = 0;
    for (let i = 1; i < waypoints.length; i++) total += dist(waypoints[i - 1], waypoints[i]);
    return total;
  }

  /* ---------------- 场地布局生成 ---------------- */

  const GRID = 8;
  const CLUSTER_SPOTS = [
    { id: 'A', r: 2, c: 1, mark: 'M1' },
    { id: 'B', r: 2, c: 6, mark: 'M2' },
    { id: 'C', r: 4, c: 1, mark: 'M1' },
    { id: 'D', r: 4, c: 6, mark: 'M2' },
    { id: 'E', r: 6, c: 2, mark: 'M1' },
    { id: 'F', r: 6, c: 5, mark: 'M2' }
  ];
  const MAT_CLUSTERS = ['A', 'B', 'C'];
  const SCENES = [
    { id: 'S1', name: '一号布景', start: { r: 0, c: 3 }, end: { r: 7, c: 3 } },
    { id: 'S2', name: '二号布景', start: { r: 7, c: 4 }, end: { r: 0, c: 4 } }
  ];
  const CLEANER_WAYPOINTS = [
    { r: 7, c: 1, label: '清洁员待命位' },
    { r: 6, c: 2, label: 'E 区脚印' },
    { r: 4, c: 1, label: 'C 区脚印' },
    { r: 2, c: 1, label: 'A 区脚印' },
    { r: 2, c: 3, label: 'S1 移景线' },
    { r: 2, c: 4, label: 'S2 移景线' },
    { r: 2, c: 6, label: 'B 区脚印' },
    { r: 4, c: 6, label: 'D 区脚印' },
    { r: 6, c: 5, label: 'F 区脚印' }
  ];
  const PROPS_WAYPOINTS = [
    { r: 7, c: 3, label: '道具组待命位' },
    { r: 0, c: 3, label: 'S1 起位' },
    { r: 7, c: 4, label: 'S2 起位' },
    { r: 0, c: 4, label: 'S2 落位' }
  ];
  const DEFAULT_PLAN = [
    { key: 'arrive', label: '下一幕演员抵达台标', at: 40 },
    { key: 'clean', label: '清洁验收移交道具组', at: 22 },
    { key: 'move', label: '布景移景完成、开幕', at: 10 }
  ];
  const START_CLOCK = 50;
  const WALK_COST_PER_STEP = 0.25;
  const PUSH_COST_PER_STEP = 0.5;

  function sceneRoute(scene) {
    const cells = [];
    if (scene.start.c === scene.end.c) {
      const step = scene.end.r > scene.start.r ? 1 : -1;
      for (let r = scene.start.r + step; r !== scene.end.r + step; r += step) {
        cells.push({ r, c: scene.start.c });
      }
    }
    return cells;
  }

  function createState(seed, plan, operator) {
    const rng = mulberry32(seed);
    const clusters = CLUSTER_SPOTS.map(spot => {
      const truth = rng() < 0.5 ? 'return' : 'next';
      return {
        id: spot.id, r: spot.r, c: spot.c, mark: spot.mark,
        truth, ambiguous: true,
        revealed: false, resolved: null, confirmedBy: null,
        underMat: MAT_CLUSTERS.includes(spot.id),
        spikeProtected: false
      };
    });
    let nextCount = clusters.filter(c => c.truth === 'next').length;
    let guard = 0;
    while ((nextCount < 2 || nextCount > clusters.length - 2) && guard++ < 50) {
      const c = clusters[Math.floor(rng() * clusters.length)];
      const target = nextCount < 2 ? 'next' : 'return';
      if (c.truth !== target) { c.truth = target; nextCount += target === 'next' ? 1 : -1; }
    }

    const mats = MAT_CLUSTERS.map(id => {
      const c = clusters.find(x => x.id === id);
      return { id: 'MAT-' + id, r: c.r, c: c.c, clusterId: id, lifted: false, available: true };
    });

    const routes = {};
    SCENES.forEach(s => { routes[s.id] = sceneRoute(s); });
    const trips = [
      { id: 'T-1', r: routes.S1[1].r, c: routes.S1[1].c, onScene: 'S1', removed: false, revealed: false },
      { id: 'T-2', r: 2, c: 4, onScene: 'S2', removed: false, revealed: false }
    ];

    const scenes = SCENES.map(s => ({
      id: s.id, name: s.name,
      start: s.start, end: s.end, route: routes[s.id],
      pushed: 0, moved: false, forced: false
    }));

    const state = {
      schema: 1,
      sessionId: uid('SES'),
      seed,
      createdAt: new Date().toISOString(),
      operator: operator || { id: uid('OP'), name: '现场清洁员（甲）' },
      grid: GRID,
      clock: START_CLOCK,
      startClock: START_CLOCK,
      clusters, mats, trips, scenes,
      cleanerWaypoints: CLEANER_WAYPOINTS,
      propsWaypoints: PROPS_WAYPOINTS,
      commitments: (plan && plan.length ? plan : DEFAULT_PLAN).map(c => ({
        key: c.key, label: c.label, at: c.at,
        done: false, choice: null, breach: null
      })),
      pendingPrompt: null,
      rush: false,
      crews: {
        cleaner: { walked: false, path: [], pos: null },
        props: { walked: false, path: [], pos: null }
      },
      matLiftCount: 0,
      log: [],
      chain: { records: [], lastHash: 'GENESIS' },
      references: [],
      handovers: [],
      finished: null,
      settlement: null
    };
    return state;
  }

  /* ---------------- 材料清单（另行采集的参照） ---------------- */

  function buildMaterialManifest(state) {
    return {
      kind: 'stage-clearance-material',
      seed: state.seed,
      grid: state.grid,
      clusters: state.clusters.map(c => ({
        id: c.id, r: c.r, c: c.c, mark: c.mark,
        truth: c.truth, underMat: c.underMat
      })),
      mats: state.mats.map(m => ({ id: m.id, r: m.r, c: m.c, clusterId: m.clusterId })),
      trips: state.trips.map(t => ({ id: t.id, r: t.r, c: t.c, onScene: t.onScene })),
      scenes: state.scenes.map(s => ({ id: s.id, name: s.name, route: s.route }))
    };
  }

  async function materialIdOf(state) {
    return sha256(canonical(buildMaterialManifest(state)));
  }

  async function collectReference(state, note) {
    const materialId = await materialIdOf(state);
    const ref = {
      id: uid('REF'),
      kind: 'separately-collected-reference',
      materialId,
      manifest: buildMaterialManifest(state),
      clockAtCollection: state.clock,
      operator: state.operator,
      note: note || '另行采集：对每次实际交出的产出做核对',
      collectedAt: new Date().toISOString()
    };
    ref.hash = await sha256(canonical({ ...ref, hash: undefined }));
    state.references.push(ref);
    await appendChain(state, 'reference-collected', {
      refId: ref.id, materialId, note: ref.note
    });
    state.log.push({ t: state.clock, type: 'reference', text: '已另行采集参照 ' + ref.id + '（材料 ' + materialId.slice(0, 10) + '…）' });
    return ref;
  }

  /* ---------------- 哈希链 ---------------- */

  async function appendChain(state, type, payload) {
    const record = {
      seq: state.chain.records.length,
      type,
      payload: payload || {},
      clock: state.clock,
      at: new Date().toISOString(),
      prevHash: state.chain.lastHash
    };
    record.hash = await sha256(canonical({ ...record, hash: undefined }));
    state.chain.records.push(record);
    state.chain.lastHash = record.hash;
    return record;
  }

  async function verifyChain(chain) {
    let prev = 'GENESIS';
    const broken = [];
    for (const rec of chain.records) {
      if (rec.prevHash !== prev) { broken.push(rec.seq); continue; }
      const expect = await sha256(canonical({ ...rec, hash: undefined }));
      if (expect !== rec.hash) broken.push(rec.seq);
      prev = rec.hash;
    }
    return { ok: broken.length === 0, broken, tip: prev === chain.lastHash };
  }

  /* ---------------- 日志与时限 ---------------- */

  function log(state, type, text) {
    state.log.push({ t: state.clock, type, text });
  }

  function commitment(state, key) { return state.commitments.find(c => c.key === key); }

  function buildPrompt(state, c) {
    if (c.key === 'clean') {
      return {
        key: 'clean',
        title: '现场承诺到点：' + c.label,
        text: '仍有重合脚印未作结论。现场承诺主导决策——按承诺移交，还是申请延后？',
        options: [
          { id: 'commit', label: '按承诺移交（不延后）', desc: '保留承诺；未结论项记为承诺缺口' },
          { id: 'delay', label: '申请延后 5 分钟', desc: '记一次承诺违约，倒计时扣除 5 分钟' }
        ]
      };
    }
    return {
      key: 'move',
      title: '现场承诺到点：' + c.label,
      text: '移景时限已到。绊脚垫未清或布景未到位时，抢工会带风险。',
      options: [
        { id: 'rush', label: '抢工推进', desc: '未发现的绊脚垫将按隐患计入结算' },
        { id: 'normal', label: '正常移交', desc: '条件不满足则记一次承诺违约' }
      ]
    };
  }

  async function checkDeadlines(state) {
    const arrive = commitment(state, 'arrive');
    if (!arrive.done && state.clock <= arrive.at) {
      arrive.done = true;
      arrive.choice = 'auto';
      const arrived = [];
      state.clusters.forEach(c => {
        if (c.truth === 'next' && !c.revealed) {
          c.revealed = true;
          c.confirmedBy = 'actor-arrival';
          arrived.push(c.id);
        }
      });
      log(state, 'commitment', '演员按承诺抵达台标，下一幕走位线显形：' + (arrived.join('、') || '无新增'));
      await appendChain(state, 'commitment-arrive', { arrived });
    }
    for (const key of ['clean', 'move']) {
      const c = commitment(state, key);
      if (!c.done && state.clock <= c.at) {
        const cleanOpen = key === 'clean' && state.clusters.some(x => !x.resolved);
        const moveOpen = key === 'move' &&
          (!state.scenes.every(s => s.moved) || state.trips.some(t => !t.removed));
        if (key === 'clean' && !cleanOpen) {
          c.done = true; c.choice = 'auto';
          log(state, 'commitment', c.label + '到点，条件已满足，自动达成');
          await appendChain(state, 'commitment-auto', { key });
        } else if (key === 'move' && !moveOpen) {
          c.done = true; c.choice = 'auto';
          log(state, 'commitment', c.label + '到点，布景已到位且无绊脚垫，自动达成');
          await appendChain(state, 'commitment-auto', { key });
        } else if (!state.pendingPrompt || state.pendingPrompt.key !== key) {
          state.pendingPrompt = buildPrompt(state, c);
        }
        if (state.pendingPrompt && state.pendingPrompt.key === key) {
          return state.pendingPrompt;
        }
      }
    }
    return null;
  }

  async function resolvePrompt(state, choiceId) {
    const prompt = state.pendingPrompt;
    if (!prompt) return { ok: false, error: '当前没有待决承诺' };
    const c = commitment(state, prompt.key);
    c.done = true;
    c.choice = choiceId;
    if (prompt.key === 'clean') {
      if (choiceId === 'commit') {
        const open = state.clusters.filter(x => !x.resolved).map(x => x.id);
        c.breach = open.length ? { kind: 'open-at-commit', clusters: open } : null;
        log(state, 'commitment', '按承诺移交，未结论脚印：' + (open.join('、') || '无'));
      } else {
        state.clock = Math.max(0, state.clock - 5);
        c.breach = { kind: 'delay', minutes: 5 };
        log(state, 'commitment', '清洁移交延后 5 分钟，已记承诺违约');
      }
    } else {
      const hiddenTrips = state.trips.filter(t => !t.removed).length;
      if (choiceId === 'rush') {
        state.rush = true;
        c.breach = hiddenTrips ? { kind: 'rush-with-trips', trips: hiddenTrips } : null;
        log(state, 'commitment', '选择抢工推进' + (hiddenTrips ? '，尚有 ' + hiddenTrips + ' 块绊脚垫未发现' : ''));
      } else {
        const blocked = !state.scenes.every(s => s.moved);
        c.breach = blocked ? { kind: 'late-move' } : null;
        log(state, 'commitment', '选择正常移交' + (blocked ? '，移景未完成，记承诺违约' : ''));
      }
    }
    await appendChain(state, 'commitment-decision', { key: prompt.key, choice: choiceId, breach: c.breach });
    state.pendingPrompt = null;
    return { ok: true };
  }

  async function guarded(state, cost, fn) {
    const prompt = await checkDeadlines(state);
    if (prompt) return { ok: false, promptRequired: prompt };
    state.clock = Math.max(0, state.clock - cost);
    const result = await fn();
    const after = await checkDeadlines(state);
    if (after && result.ok) return { ...result, pendingPrompt: after };
    if (after) return { ok: false, promptRequired: after };
    return result;
  }

  /* ---------------- 操作：防滑垫（仅可查证一块） ---------------- */

  async function liftMat(state, matId) {
    const mat = state.mats.find(m => m.id === matId);
    if (!mat) return { ok: false, error: '防滑垫不存在' };
    if (!mat.available) return { ok: false, error: '该防滑垫已掀起过，清洁员全场仅能掀起一块垫查证' };
    const used = state.mats.some(m => m.lifted);
    return guarded(state, 0, async () => {
      mat.lifted = true;
      mat.available = false;
      state.matLiftCount += 1;
      const cluster = state.clusters.find(c => c.id === mat.clusterId);
      cluster.revealed = true;
      cluster.confirmedBy = used ? 'extra-mat-lift' : 'mat-lift';
      const extra = used;
      log(state, 'mat', '掀起防滑垫 ' + mat.id + ' 查证 ' + cluster.id + ' 区' + (extra ? '（超出一块限额，记违规）' : ''));
      await appendChain(state, 'mat-lift', { matId: mat.id, clusterId: cluster.id, extra });
      return { ok: true, extra };
    });
  }

  /* ---------------- 操作：等演员确认（压缩移景时间） ---------------- */

  async function confirmWithActor(state, clusterId) {
    const cluster = state.clusters.find(c => c.id === clusterId);
    if (!cluster) return { ok: false, error: '脚印区不存在' };
    if (cluster.revealed) return { ok: false, error: '该区脚印已经显形，无需再等演员' };
    return guarded(state, 3, async () => {
      cluster.revealed = true;
      cluster.confirmedBy = 'actor-confirm';
      log(state, 'confirm', cluster.id + ' 区等待演员确认，显形结论（耗时 3 分钟，压缩移景窗口）');
      await appendChain(state, 'actor-confirm', { clusterId });
      return { ok: true };
    });
  }

  /* ---------------- 操作：擦 / 留 脚印 ---------------- */

  async function resolveCluster(state, clusterId, decision) {
    const cluster = state.clusters.find(c => c.id === clusterId);
    if (!cluster) return { ok: false, error: '脚印区不存在' };
    if (cluster.resolved) return { ok: false, error: '该区脚印已处理：' + cluster.resolved };
    if (!cluster.revealed) {
      return { ok: false, error: '结论未显形：先掀起该位防滑垫，或等演员确认，或等演员抵达台标' };
    }
    if (!['erase', 'keep'].includes(decision)) return { ok: false, error: '决策只能是 erase 或 keep' };
    return guarded(state, 1, async () => {
      cluster.resolved = decision;
      const misErased = decision === 'erase' && cluster.truth === 'next';
      if (misErased) {
        log(state, 'error', '误擦！' + cluster.id + ' 区是下一幕走位线，已被抹掉');
      } else {
        log(state, decision === 'erase' ? 'erase' : 'keep',
          cluster.id + ' 区脚印' + (decision === 'erase' ? '已擦除（返身脚印）' : '保留（下一幕走位线）'));
      }
      await appendChain(state, 'cluster-resolve', {
        clusterId, decision, truth: cluster.truth, misErased
      });
      return { ok: true, misErased };
    });
  }

  /* ---------------- 操作：两组人真的走一遍 ---------------- */

  async function crewWalk(state, role) {
    const crew = state.crews[role];
    if (!crew) return { ok: false, error: '未知组别' };
    if (crew.walked) return { ok: false, error: '该组已走过全程' };
    if (role === 'props' && !state.crews.cleaner.walked) {
      return { ok: false, error: '清洁组尚未走完全程，道具组不能先行' };
    }
    const waypoints = role === 'cleaner' ? state.cleanerWaypoints : state.propsWaypoints;
    const cost = Math.round(pathLength(waypoints) * WALK_COST_PER_STEP * 10) / 10;
    return guarded(state, cost, async () => {
      crew.walked = true;
      crew.pos = waypoints[waypoints.length - 1];
      crew.path = waypoints.map(w => ({ ...w, t: state.clock }));
      const found = [];
      if (role === 'cleaner') {
        state.trips.forEach(t => {
          if (!t.revealed && waypoints.some(w => w.r === t.r && w.c === t.c)) {
            t.revealed = true; found.push(t.id);
          }
        });
      }
      log(state, 'walk', (role === 'cleaner' ? '清洁组' : '道具组') + '实地走完全程' +
        (found.length ? '，发现绊脚垫：' + found.join('、') : ''));
      await appendChain(state, 'crew-walk', { role, cost, foundTrips: found });
      return { ok: true, found };
    });
  }

  /* ---------------- 操作：绊脚垫 ---------------- */

  async function removeTrip(state, tripId) {
    const trip = state.trips.find(t => t.id === tripId);
    if (!trip) return { ok: false, error: '绊脚垫不存在' };
    if (trip.removed) return { ok: false, error: '该绊脚垫已移除' };
    return guarded(state, 1, async () => {
      trip.removed = true;
      trip.revealed = true;
      log(state, 'trip', '已移除绊脚垫 ' + trip.id + '（' + trip.onScene + ' 移景路线）');
      await appendChain(state, 'trip-remove', { tripId });
      return { ok: true };
    });
  }

  function routeBlocked(state, scene) {
    return state.trips.some(t => t.onScene === scene.id && !t.removed);
  }

  /* ---------------- 操作：道具师推布景 ---------------- */

  async function pushScene(state, sceneId) {
    const scene = state.scenes.find(s => s.id === sceneId);
    if (!scene) return { ok: false, error: '布景不存在' };
    if (scene.moved) return { ok: false, error: scene.name + ' 已到位' };
    if (!state.crews.props.walked) return { ok: false, error: '道具组还没实地走一遍，不能推布景' };
    const cost = Math.round(scene.route.length * PUSH_COST_PER_STEP * 10) / 10;
    return guarded(state, cost, async () => {
      const blocked = routeBlocked(state, scene);
      if (blocked && !state.rush) {
        return { ok: false, error: scene.id + ' 路线上残留绊脚垫，正常流程不能推；移除垫子，或在移景承诺到点时选择抢工' };
      }
      scene.pushed += 1;
      scene.moved = true;
      if (blocked) scene.forced = true;
      state.trips.filter(t => t.onScene === scene.id && !t.removed).forEach(t => { t.revealed = true; });
      const hit = state.trips.filter(t => t.onScene === scene.id && !t.removed).map(t => t.id);
      log(state, 'scene', scene.name + '推动到位' + (hit.length ? '，抢工碾过残留绊脚垫：' + hit.join('、') : ''));
      await appendChain(state, 'scene-push', { sceneId, forced: scene.forced, hitTrips: hit });
      return { ok: true, hit };
    });
  }

  /* ---------------- 交接（含故意延后） ---------------- */

  function buildOutputs(state) {
    return {
      clusters: state.clusters.map(c => ({
        id: c.id, decision: c.resolved, truth: c.truth,
        revealed: c.revealed, confirmedBy: c.confirmedBy
      })),
      trips: state.trips.map(t => ({ id: t.id, removed: t.removed, revealed: t.revealed })),
      scenes: state.scenes.map(s => ({ id: s.id, moved: s.moved, forced: s.forced })),
      matLiftCount: state.matLiftCount
    };
  }

  async function handoff(state, options) {
    options = options || {};
    const delay = Math.max(0, Number(options.delayMinutes) || 0);
    if (delay > 0) {
      state.clock = Math.max(0, state.clock - delay);
      log(state, 'handoff', '换人交接故意延后 ' + delay + ' 分钟，移景窗口被压缩');
      await appendChain(state, 'delayed-handoff', { delayMinutes: delay, reason: options.reason || '交接延后' });
    }
    const outputs = buildOutputs(state);
    const outputHash = await sha256(canonical(outputs));
    const materialId = await materialIdOf(state);
    const record = {
      handoverId: uid('HO'),
      from: state.operator,
      to: options.toOperator || null,
      clock: state.clock,
      materialId,
      outputs,
      outputHash,
      note: options.note || '',
      at: new Date().toISOString()
    };
    record.hash = await sha256(canonical({ ...record, hash: undefined }));
    state.handovers.push(record);
    if (options.toOperator) state.operator = options.toOperator;
    log(state, 'handoff', '完成交接 ' + record.handoverId + '，产出哈希 ' + outputHash.slice(0, 10) + '…');
    await appendChain(state, 'handoff', {
      handoverId: record.handoverId,
      outputHash,
      delayed: delay > 0,
      to: options.toOperator || null
    });
    return record;
  }

  /* ---------------- 结算 ---------------- */

  async function settle(state) {
    const findings = [];
    let score = 100;
    for (const c of state.clusters) {
      if (c.resolved === 'erase' && c.truth === 'next') {
        findings.push({ severity: 'critical', code: 'mis-erase', text: c.id + ' 区误擦下一幕走位线' });
        score -= 25;
      }
      if (!c.resolved) {
        findings.push({ severity: 'major', code: 'unresolved', text: c.id + ' 区脚印未作结论' });
        score -= 10;
      }
    }
    for (const t of state.trips) {
      if (!t.removed) {
        findings.push({ severity: 'critical', code: 'residual-trip', text: t.id + ' 绊脚垫残留于 ' + t.onScene + ' 路线' });
        score -= 15;
      }
    }
    for (const cmt of state.commitments) {
      if (cmt.breach) {
        findings.push({ severity: 'major', code: 'commitment-breach', text: cmt.label + ' 违约：' + cmt.breach.kind });
        score -= 12;
      }
    }
    if (state.matLiftCount > 1) {
      findings.push({ severity: 'minor', code: 'extra-mat', text: '掀起防滑垫 ' + state.matLiftCount + ' 次，限额一块' });
      score -= 8;
    }
    if (!state.crews.cleaner.walked || !state.crews.props.walked) {
      findings.push({ severity: 'major', code: 'crew-not-walked', text: '两组人未都实地走一遍' });
      score -= 10;
    }
    if (!state.scenes.every(s => s.moved)) {
      findings.push({ severity: 'critical', code: 'scene-not-moved', text: '存在未到位布景' });
      score -= 20;
    }
    const hard = findings.some(f => f.severity === 'critical');
    const minorOnly = findings.length > 0 && findings.every(f => f.severity === 'minor');
    const verdict = hard || findings.some(f => f.code === 'unresolved' || f.code === 'crew-not-walked')
      ? 'fail' : minorOnly ? 'pass-with-findings' : 'pass';
    state.settlement = {
      verdict, score: Math.max(0, score), findings,
      checkedAt: new Date().toISOString(),
      basis: '从下一幕演员抵达的台标及残留的绊脚垫核对清场'
    };
    state.finished = true;
    log(state, 'settle', '验收结算：' + verdict + '，' + state.settlement.score + ' 分，发现 ' + findings.length + ' 项');
    await appendChain(state, 'settlement', state.settlement);
    return state.settlement;
  }

  /* ---------------- 参照核对实际交出的产出 ---------------- */

  async function verifyHandover(state, handoverRecord, reference) {
    const chainCheck = await verifyChain(state.chain);
    const materialMatch = reference ? reference.materialId === handoverRecord.materialId : null;
    const currentOutputs = buildOutputs(state);
    const currentHash = await sha256(canonical(currentOutputs));
    const outputMatch = currentHash === handoverRecord.outputHash;
    const refHashOk = reference ? reference.hash === await sha256(canonical({ ...reference, hash: undefined })) : null;
    return {
      ok: chainCheck.ok && outputMatch && materialMatch !== false && refHashOk !== false,
      chainCheck, materialMatch, outputMatch, refHashOk,
      handoverId: handoverRecord.handoverId
    };
  }

  async function exportBundle(state, externalReferences) {
    const references = (externalReferences && externalReferences.length)
      ? externalReferences
      : state.references;
    const bundle = {
      version: 1,
      exportedAt: new Date().toISOString(),
      state,
      chain: state.chain,
      references,
      handovers: state.handovers
    };
    bundle.bundleHash = await sha256(canonical({ ...bundle, bundleHash: undefined }));
    return bundle;
  }

  async function readBack(bundle) {
    const report = { chainOk: false, broken: [], bundleIntact: false, references: [], handovers: [] };
    const expect = await sha256(canonical({ ...bundle, bundleHash: undefined }));
    report.bundleIntact = expect === bundle.bundleHash;
    const chainCheck = await verifyChain(bundle.chain);
    report.chainOk = chainCheck.ok;
    report.broken = chainCheck.broken;
    for (const ref of bundle.references) {
      const ok = ref.hash === await sha256(canonical({ ...ref, hash: undefined }));
      report.references.push({ refId: ref.id, materialId: ref.materialId, intact: ok });
    }
    for (const ho of bundle.handovers) {
      const ok = ho.hash === await sha256(canonical({ ...ho, hash: undefined }));
      report.handovers.push({ handoverId: ho.handoverId, intact: ok, materialId: ho.materialId });
    }
    return report;
  }

  /* ---------------- 足底钉扎试玩入口 ---------------- */

  function createSpikeTrial(seed, sourceMaterialId) {
    const rng = mulberry32((seed || 1) * 7919 + 13);
    const spots = [
      { r: 1, c: 1 }, { r: 1, c: 4 }, { r: 3, c: 2 },
      { r: 3, c: 5 }, { r: 5, c: 3 }
    ];
    const layout = spots.map((p, i) => ({
      id: 'K' + (i + 1), r: p.r, c: p.c,
      truth: rng() < 0.5 ? 'return' : 'next',
      spiked: false
    }));
    return {
      trialId: uid('TRL'),
      seed: seed || 1,
      grid: 6,
      layout,
      sourceMaterialId: sourceMaterialId || null,
      runs: []
    };
  }

  async function applySpikeRun(trial, spikes) {
    trial.layout.forEach(c => {
      c.spiked = spikes.some(s => s.r === c.r && s.c === c.c);
    });
    const protectedNext = [];
    const lostNext = [];
    const erasedReturn = [];
    for (const c of trial.layout) {
      if (c.spiked && c.truth === 'next') protectedNext.push(c.id);
      if (!c.spiked && c.truth === 'next') lostNext.push(c.id);
      if (!c.spiked && c.truth === 'return') erasedReturn.push(c.id);
    }
    const manifest = canonical(trial.layout.map(c => ({ id: c.id, r: c.r, c: c.c, truth: c.truth })));
    const materialId = await sha256(manifest);
    const run = {
      runId: uid('RUN'),
      at: new Date().toISOString(),
      spikes: spikes.map(s => ({ ...s })),
      protectedNext, lostNext, erasedReturn,
      materialId,
      sourceMaterialId: trial.sourceMaterialId,
      score: Math.max(0, 100 - lostNext.length * 30 - (trial.layout.length - spikes.length - erasedReturn.length - lostNext.length) * 0)
    };
    trial.runs.push(run);
    return run;
  }

  /* ---------------- 换人 ---------------- */

  function changeOperator(state, next) {
    const previous = state.operator;
    state.operator = { id: next.id || uid('OP'), name: next.name };
    log(state, 'operator', '换人：' + previous.name + ' → ' + state.operator.name);
    return { previous, current: state.operator };
  }

  return {
    GRID, START_CLOCK, DEFAULT_PLAN,
    createState, buildMaterialManifest, materialIdOf, collectReference,
    appendChain, verifyChain,
    liftMat, confirmWithActor, resolveCluster,
    crewWalk, removeTrip, pushScene, routeBlocked,
    handoff, verifyHandover, settle,
    exportBundle, readBack,
    createSpikeTrial, applySpikeRun,
    changeOperator, resolvePrompt,
    sha256, canonical, uid,
    costs: { WALK_COST_PER_STEP, PUSH_COST_PER_STEP }
  };
});
