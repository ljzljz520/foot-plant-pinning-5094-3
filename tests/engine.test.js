/*
 * 引擎端到端测试：node tests/engine.test.js
 * 覆盖：操作与结算、承诺决策、限额、两组走场+推布景、
 * 另行参照核对、钉扎试玩复核材料、换人故意延后交接、读回与防篡改。
 */
const E = require('../src/core.js');
const store = require('../src/storage.js');

let passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; }
  else { failed++; console.error('  ✗ FAIL:', msg); }
}
async function section(name, fn) {
  try { await fn(); console.log('✓', name); }
  catch (e) { failed++; console.error('  ✗ SECTION ERROR:', name, e.stack); }
}

async function drain(state, call) {
  let r = await call();
  let guard = 0;
  while (r && (r.promptRequired || r.pendingPrompt) && guard++ < 10) {
    const prompt = r.promptRequired || r.pendingPrompt;
    await E.resolvePrompt(state, prompt.key === 'clean' ? 'commit' : 'normal');
    if (r.pendingPrompt) return r;
    r = await call();
  }
  return r;
}

(async () => {
  await section('场景生成：两类脚印并存、两块绊脚垫、三块防滑垫', () => {
    const s = E.createState(42, null, { id: 'op1', name: '甲' });
    const truths = s.clusters.map(c => c.truth);
    assert(truths.includes('next') && truths.includes('return'), '同时存在 next 与 return');
    assert(s.mats.length === 3, '三块防滑垫');
    assert(s.trips.length === 2, '两块绊脚垫');
    assert(s.commitments.length === 3, '三项现场承诺');
    assert(s.clock === E.START_CLOCK, '初始倒计时');
  });

  await section('防滑垫限额：只能成功掀起一块', async () => {
    const s = E.createState(7, null, { id: 'op1', name: '甲' });
    const first = await drain(s, () => E.liftMat(s, s.mats[0].id));
    assert(first.ok, '第一块掀起成功');
    const second = await drain(s, () => E.liftMat(s, s.mats[1].id));
    assert(second.ok && second.extra, '第二块被记为超额');
    const again = await E.liftMat(s, s.mats[0].id);
    assert(!again.ok, '同一块不能重复掀起');
  });

  await section('演员确认显形并消耗时间；未显形不能擦', async () => {
    const s = E.createState(11, null, { id: 'op1', name: '甲' });
    const target = s.clusters.find(c => !c.underMat);
    const blocked = await E.resolveCluster(s, target.id, 'erase');
    assert(!blocked.ok, '未显形时禁止下结论');
    const before = s.clock;
    await drain(s, () => E.confirmWithActor(s, target.id));
    assert(before - s.clock === 3, '等演员确认耗时 3 分钟');
    const r = await drain(s, () => E.resolveCluster(s, target.id, 'erase'));
    assert(r.ok && r.misErased === (target.truth === 'next'), '擦除结论与真实身份一致地判定误擦');
  });

  await section('承诺到点挂起操作并主导决策（延后扣 5 分钟）', async () => {
    const s = E.createState(3, null, { id: 'op1', name: '甲' });
    const cleanAt = s.commitments.find(x => x.key === 'clean').at;
    await drain(s, () => E.liftMat(s, s.mats[0].id));
    const c = s.clusters.find(x => x.id === s.mats[0].clusterId);
    await drain(s, () => E.resolveCluster(s, c.id, 'erase'));
    s.clock = cleanAt + 1;
    const before = s.clock;
    const target = s.clusters.find(x => !x.revealed);
    const r = await E.confirmWithActor(s, target.id);
    assert((r.promptRequired || r.pendingPrompt) && (r.promptRequired || r.pendingPrompt).key === 'clean',
      '动作把时钟推过清洁承诺点时要求决策');
    assert(s.clock === before - 3, '动作本身先扣时，挂起的是后续决策');
    const d = await E.resolvePrompt(s, 'delay');
    assert(d.ok && s.clock === before - 3 - 5, '延后再扣 5 分钟并记违约');
    const breach = s.commitments.find(x => x.key === 'clean').breach;
    assert(breach && breach.kind === 'delay', '违约已记录');
  });

  await section('演员按承诺抵达，下一幕脚印自动显形', async () => {
    const s = E.createState(21, null, { id: 'op1', name: '甲' });
    const nextClusters = s.clusters.filter(c => c.truth === 'next');
    assert(nextClusters.every(c => !c.revealed), '抵达前下一幕线隐藏');
    const arriveCmt = s.commitments.find(c => c.key === 'arrive');
    let guard = 0;
    while (!arriveCmt.done && guard++ < 20) {
      const target = s.clusters.find(c => !c.revealed && c.truth === 'return');
      const r = target
        ? await E.confirmWithActor(s, target.id)
        : await E.confirmWithActor(s, s.clusters.find(c => !c.revealed).id);
      if (r.promptRequired) await E.resolvePrompt(s, r.promptRequired.key === 'clean' ? 'commit' : 'normal');
    }
    assert(arriveCmt.done, '时钟自然推进至抵达承诺点');
    const revealed = s.clusters.filter(c => c.truth === 'next' && c.revealed);
    assert(revealed.length === nextClusters.length, '抵达承诺触发全部下一幕线显形');
    assert(s.clusters.every(c => c.truth !== 'next' || c.confirmedBy === 'actor-arrival'),
      '下一幕脚印的显形来源均记为演员抵达');
  });

  await section('两组人实地走一遍、绊脚垫发现移除、推布景', async () => {
    const s = E.createState(5, null, { id: 'op1', name: '甲' });
    const badOrder = await E.crewWalk(s, 'props');
    assert(!badOrder.ok, '道具组不能先于清洁组');
    await drain(s, () => E.crewWalk(s, 'cleaner'));
    assert(s.crews.cleaner.walked, '清洁组走完全程');
    const discovered = s.trips.filter(t => t.revealed);
    assert(discovered.length === s.trips.length, '清洁路线发现全部绊脚垫，实际 ' + discovered.length + ' 块');
    for (const t of s.trips) await drain(s, () => E.removeTrip(s, t.id));
    await drain(s, () => E.crewWalk(s, 'props'));
    await drain(s, () => E.liftMat(s, s.mats[0].id));
    assert(E.routeBlocked(s, s.scenes[0]) === false, '垫子移除后路线畅通');
    for (const scene of s.scenes) await drain(s, () => E.pushScene(s, scene.id));
    assert(s.scenes.every(x => x.moved), '两块布景均到位');
  });

  await section('抢工：残留绊脚垫时强推，结算记 critical', async () => {
    const s = E.createState(9, null, { id: 'op1', name: '甲' });
    let r = await E.pushScene(s, 'S1');
    assert(!r.ok && !r.promptRequired, '道具组未走场，正常流程禁止推');
    await drain(s, () => E.crewWalk(s, 'cleaner'));
    await drain(s, () => E.crewWalk(s, 'props'));
    r = await E.pushScene(s, 'S1');
    assert(!r.ok && !r.promptRequired, '正常流程被残留绊脚垫阻断');
    const moveCmt = s.commitments.find(c => c.key === 'move');
    let guard = 0;
    while (!moveCmt.done && guard++ < 20) {
      const available = s.mats.find(m => m.available);
      const hidden = s.clusters.find(c => !c.revealed);
      if (available) r = await E.liftMat(s, available.id);
      else if (hidden) r = await E.confirmWithActor(s, hidden.id);
      else break;
      if (r.promptRequired) {
        if (r.promptRequired.key === 'move') break;
        await E.resolvePrompt(s, r.promptRequired.key === 'clean' ? 'commit' : 'normal');
      }
    }
    if (!moveCmt.done) s.clock = moveCmt.at - 1;
    r = await E.pushScene(s, 'S1');
    while (r && r.promptRequired && r.promptRequired.key !== 'move') {
      await E.resolvePrompt(s, 'commit');
      r = await E.pushScene(s, 'S1');
    }
    assert(r.promptRequired && r.promptRequired.key === 'move', '移景承诺到点，实际=' + JSON.stringify(r).slice(0, 80));
    await E.resolvePrompt(s, 'rush');
    r = await E.pushScene(s, 'S1');
    assert(r.ok && r.hit.length === 1, '抢工碾过绊脚垫');
    const result = await E.settle(s);
    assert(result.findings.some(f => f.code === 'residual-trip'), '结算含残留绊脚垫项');
    assert(result.verdict === 'fail', '关键隐患判 fail');
  });

  await section('全程成功路径：显形→正确处理→走场→移景→验收通过', async () => {
    const s = E.createState(13, null, { id: 'op1', name: '甲' });
    const ref = await E.collectReference(s, '开场前另行采集');
    for (const c of s.clusters) {
      if (!c.revealed) await drain(s, () => E.confirmWithActor(s, c.id));
      await drain(s, () => E.resolveCluster(s, c.id, c.truth === 'next' ? 'keep' : 'erase'));
    }
    await drain(s, () => E.crewWalk(s, 'cleaner'));
    for (const t of s.trips) await drain(s, () => E.removeTrip(s, t.id));
    await drain(s, () => E.crewWalk(s, 'props'));
    for (const scene of s.scenes) await drain(s, () => E.pushScene(s, scene.id));
    const result = await E.settle(s);
    assert(result.verdict === 'pass', '无违规时验收通过，实际=' + result.verdict);
    assert(result.findings.length === 0, '无发现项');
    const ho = await E.handoff(s, { note: '完整交接' });
    const check = await E.verifyHandover(s, ho, ref);
    assert(check.ok && check.outputMatch && check.materialMatch, '参照核对实际产出一致');
  });

  await section('换人 + 故意延后交接，下一人读回后走完全程', async () => {
    const s = E.createState(17, null, { id: 'op1', name: '甲' });
    const ref = await E.collectReference(s);
    await drain(s, () => E.liftMat(s, s.mats[0].id));
    const first = s.clusters.find(x => x.id === s.mats[0].clusterId);
    await drain(s, () => E.resolveCluster(s, first.id, first.truth === 'next' ? 'keep' : 'erase'));
    E.changeOperator(s, { id: 'op2', name: '清洁员（乙）' });
    const before = s.clock;
    const ho = await E.handoff(s, {
      delayMinutes: 6,
      reason: '故意延后交接',
      toOperator: { id: 'op2', name: '清洁员（乙）' }
    });
    assert(before - s.clock === 6, '延后交接压缩 6 分钟');
    assert(s.operator.id === 'op2', '现场负责人已换人');
    const bundle = await E.exportBundle(s);
    const report = await E.readBack(bundle);
    assert(report.bundleIntact && report.chainOk, '读回：包与哈希链完整');
    assert(report.handovers[0].materialId === ref.materialId, '交接材料与参照同源可复核');
    for (const c of s.clusters.filter(x => !x.resolved)) {
      if (!c.revealed) await drain(s, () => E.confirmWithActor(s, c.id));
      await drain(s, () => E.resolveCluster(s, c.id, c.truth === 'next' ? 'keep' : 'erase'));
    }
    await drain(s, () => E.crewWalk(s, 'cleaner'));
    for (const t of s.trips) await drain(s, () => E.removeTrip(s, t.id));
    await drain(s, () => E.crewWalk(s, 'props'));
    for (const scene of s.scenes) await drain(s, () => E.pushScene(s, scene.id));
    const result = await E.settle(s);
    assert(result.verdict === 'pass', '换人延后后仍可走完全程并通过，实际=' + result.verdict);
    const check2 = await E.verifyHandover(s, ho, ref);
    assert(check2.materialMatch && check2.chainCheck.ok, '材料与链条复核通过');
  });

  await section('防篡改：改动链条任意记录即被 readBack 发现', async () => {
    const s = E.createState(23, null, { id: 'op1', name: '甲' });
    await E.collectReference(s);
    await drain(s, () => E.liftMat(s, s.mats[0].id));
    const bundle = await E.exportBundle(s);
    const tampered = JSON.parse(JSON.stringify(bundle));
    tampered.state.clock = 1;
    const report = await E.readBack(tampered);
    assert(!report.bundleIntact, '包哈希捕获状态篡改');
    const tampered2 = JSON.parse(JSON.stringify(bundle));
    tampered2.chain.records[0].payload.note = 'forged';
    const report2 = await E.readBack(tampered2);
    assert(!report2.chainOk && report2.broken.length > 0, '哈希链捕获记录伪造');
  });

  await section('足底钉扎试玩：下一人可复核清场验收用过哪份材料', async () => {
    const s = E.createState(29, null, { id: 'op1', name: '甲' });
    const ref = await E.collectReference(s);
    const trial = E.createSpikeTrial(29, ref.materialId);
    const nextSpots = trial.layout.filter(c => c.truth === 'next');
    const run = await E.applySpikeRun(trial, nextSpots.map(c => ({ r: c.r, c: c.c })));
    assert(run.lostNext.length === 0, '钉扎保住全部下一幕脚印');
    assert(run.sourceMaterialId === ref.materialId, '试玩关联清场材料编号');
    store.saveTrial(trial);
    const saved = store.listTrials();
    assert(saved.length === 1 && saved[0].runs[0].materialId, '试玩记录持久化，材料编号可复核');
    const review = E.createSpikeTrial(99, run.sourceMaterialId);
    assert(review.sourceMaterialId === ref.materialId, '下一人试玩入口可携带同一材料编号复核');
    store.resetAll();
  });

  await section('误擦必入结算：抹掉下一幕走位线判 fail', async () => {
    const s = E.createState(31, null, { id: 'op1', name: '甲' });
    const victim = s.clusters.find(c => c.truth === 'next');
    if (!victim.revealed) await drain(s, () => E.confirmWithActor(s, victim.id));
    await drain(s, () => E.resolveCluster(s, victim.id, 'erase'));
    const result = await E.settle(s);
    assert(result.findings.some(f => f.code === 'mis-erase'), '误擦项入结算');
    assert(result.verdict === 'fail', '误擦判 fail');
    store.saveSession(s);
    assert(store.listSessions()[0].sessionId === s.sessionId, '场次持久化');
    store.resetAll();
    assert(store.listSessions().length === 0, '存储可重置');
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
