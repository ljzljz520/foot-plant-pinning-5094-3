/* 舞台脚印的清场验收 —— UI 控制层 */
(function () {
  'use strict';
  const E = window.ClearanceEngine;
  const store = window.StageStore;

  let state = store.loadActive();
  let plan = (state && state.commitments)
    ? state.commitments.map(c => ({ key: c.key, label: c.label, at: c.at }))
    : E.DEFAULT_PLAN.map(c => ({ ...c }));
  let selected = null;
  let spikeTrial = null;
  let lastVerify = null;

  const $ = id => document.getElementById(id);

  /* ---------- 通用 UI ---------- */

  function toast(msg, kind) {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'toast show ' + (kind || '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.className = 'toast'; }, 2600);
  }

  function openModal(html) {
    $('modal-box').innerHTML = html;
    $('modal-backdrop').classList.add('open');
  }
  function closeModal() { $('modal-backdrop').classList.remove('open'); }
  $('modal-backdrop').addEventListener('click', e => {
    if (e.target === $('modal-backdrop')) closeModal();
  });

  function showScreen(name) {
    document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === 'screen-' + name));
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.screen === name));
    if (name === 'stage') renderStageScreen();
    if (name === 'references') renderReferences();
    if (name === 'records') renderRecords();
    if (name === 'spike') renderSpike();
  }
  document.querySelectorAll('#tabs button, [data-goto]').forEach(btn => {
    btn.addEventListener('click', () => showScreen(btn.dataset.screen || btn.dataset.goto));
  });

  function persist() {
    if (state) {
      store.saveSession(state);
      state = store.loadActive() || state;
    }
  }

  function clockText(v) { return (Math.round(v * 10) / 10) + ' 分钟'; }

  async function handle(promise, okMsg) {
    const result = await promise;
    if (result && result.promptRequired) {
      showPrompt(result.promptRequired);
      return;
    }
    if (result && result.ok) {
      toast(okMsg || '操作完成', 'good');
      persist();
      renderStageScreen();
      if (result.pendingPrompt) showPrompt(result.pendingPrompt);
    } else if (result && result.error) {
      toast(result.error, 'bad');
    }
  }

  /* ---------- 承诺决策弹窗 ---------- */

  function showPrompt(prompt) {
    const html = `
      <h2>${prompt.title}</h2>
      <p>${prompt.text}</p>
      ${prompt.options.map(o => `
        <button class="option-btn" data-choice="${o.id}">
          <b>${o.label}</b><span>${o.desc}</span>
        </button>`).join('')}
    `;
    openModal(html);
    document.querySelectorAll('.option-btn').forEach(b => {
      b.addEventListener('click', async () => {
        const r = await E.resolvePrompt(state, b.dataset.choice);
        closeModal();
        if (r.ok) { toast('承诺已决策', 'good'); persist(); renderStageScreen(); }
      });
    });
  }

  /* ---------- 场次生命周期 ---------- */

  $('btn-new-session').addEventListener('click', () => {
    const seedInput = $('new-seed').value;
    const seed = seedInput === '' ? Math.floor(Math.random() * 100000) + 1 : Number(seedInput);
    const name = $('new-operator').value.trim() || '现场清洁员';
    state = E.createState(seed, plan, { id: E.uid('OP'), name });
    selected = null;
    persist();
    toast('新场次 ' + state.sessionId + ' 已建立，记得先另行采集参照', 'good');
    showScreen('stage');
  });

  $('btn-continue-session').addEventListener('click', () => {
    if (!state) return toast('没有进行中的场次', 'bad');
    showScreen('stage');
  });

  function renderSessionList() {
    const sessions = store.listSessions();
    const el = $('session-list');
    if (!sessions.length) { el.innerHTML = '<div class="empty">暂无历史场次</div>'; return; }
    el.innerHTML = '<table><thead><tr><th>场次</th><th>种子</th><th>负责人</th><th>剩余时间</th><th>结论</th></tr></thead><tbody>' +
      sessions.map(s => `
        <tr>
          <td class="mono">${s.sessionId.slice(-8)}</td>
          <td>${s.seed}</td>
          <td>${s.operator ? s.operator.name : '–'}</td>
          <td>${clockText(s.clock)}</td>
          <td>${s.settlement
            ? `<span class="tag ${s.settlement.verdict === 'pass' ? 'good' : s.settlement.verdict === 'fail' ? 'bad' : 'warn'}">${s.settlement.verdict} / ${s.settlement.score}</span>`
            : '<span class="tag info">进行中</span>'}</td>
        </tr>`).join('') + '</tbody></table>';
  }

  /* ---------- 时限重排 ---------- */

  function renderPlanEditor() {
    $('plan-start-clock').textContent = E.START_CLOCK;
    $('plan-editor').innerHTML = plan.map((c, i) => `
      <div class="plan-row">
        <div>
          <b>${c.label}</b>
          <div class="hint">承诺序号 ${i + 1} · key: ${c.key}</div>
        </div>
        <input type="number" min="0" max="${E.START_CLOCK}" data-i="${i}" value="${c.at}" />
        <div class="hint">剩余 ${c.at} 分钟时到点</div>
      </div>`).join('');
  }
  $('btn-save-plan').addEventListener('click', () => {
    document.querySelectorAll('#plan-editor input[type=number]').forEach(inp => {
      plan[Number(inp.dataset.i)].at = Math.max(0, Math.min(E.START_CLOCK, Number(inp.value) || 0));
    });
    const seed = Math.floor(Math.random() * 100000) + 1;
    state = E.createState(seed, plan, { id: E.uid('OP'), name: $('new-operator').value.trim() || '现场清洁员' });
    persist();
    toast('新时限已保存并据此重开一场', 'good');
    showScreen('stage');
  });
  $('btn-reset-plan').addEventListener('click', () => {
    plan = E.DEFAULT_PLAN.map(c => ({ ...c }));
    renderPlanEditor();
    toast('已恢复默认时限');
  });

  /* ---------- 舞台 SVG ---------- */

  const CELL = 70, MARGIN = 40;
  function xy(r, c) { return { x: MARGIN + c * CELL + CELL / 2, y: MARGIN + r * CELL + CELL / 2 }; }

  function renderStageScreen() {
    renderSessionList();
    if (!state) {
      $('stage-empty').style.display = 'block';
      $('stage-live').style.display = 'none';
      return;
    }
    $('stage-empty').style.display = 'none';
    $('stage-live').style.display = 'block';
    $('stat-clock').textContent = Math.round(state.clock * 10) / 10;
    $('stat-clock').className = 'v ' + (state.clock <= 10 ? 'urgent' : '');
    $('stat-open').textContent = state.clusters.filter(c => !c.resolved).length;
    $('stat-mats').textContent = state.matLiftCount + ' / 1 限额';
    $('stat-trips').textContent = state.trips.filter(t => !t.removed).length;
    $('stat-operator').textContent = state.operator.name;
    renderCommitments();
    renderSvg();
    renderActions();
    renderLog();
    renderSettlementBanner();
  }

  function renderCommitments() {
    $('commitment-list').innerHTML = state.commitments.map(c => {
      const cls = c.breach ? 'breach' : c.done ? 'done' : 'pending';
      const status = c.breach ? '违约：' + c.breach.kind : c.done ? '已处理（' + (c.choice || 'auto') + '）' : '待触发';
      return `<div class="commitment">
        <div class="dot ${cls}"></div>
        <div class="meta"><b>${c.label}</b><span>剩余 ${c.at} 分钟到点 · ${status}</span></div>
      </div>`;
    }).join('');
  }

  function renderSvg() {
    const g = state.grid;
    const parts = [];
    parts.push(`<rect x="0" y="0" width="640" height="640" fill="#2a2118"/>`);
    for (let i = 0; i <= g; i++) {
      const p = MARGIN + i * CELL;
      parts.push(`<line x1="${MARGIN}" y1="${p}" x2="${MARGIN + g * CELL}" y2="${p}" stroke="#4a3a28" stroke-width="1"/>`);
      parts.push(`<line x1="${p}" y1="${MARGIN}" x2="${p}" y2="${MARGIN + g * CELL}" stroke="#4a3a28" stroke-width="1"/>`);
    }
    for (const scene of state.scenes) {
      const a = xy(scene.start.r, scene.start.c);
      const b = xy(scene.end.r, scene.end.c);
      const color = scene.id === 'S1' ? '#5aa9ff' : '#7c6cff';
      parts.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${color}" stroke-width="3" stroke-dasharray="8 6" opacity="0.55"/>`);
      parts.push(`<text x="${b.x + 8}" y="${b.y - 8}" fill="${color}" font-size="13">${scene.name}${scene.moved ? ' ✓' : ''}</text>`);
    }
    for (const c of state.clusters) {
      const p = xy(c.r, c.c);
      const selectedCls = selected && selected.type === 'cluster' && selected.id === c.id;
      parts.push(`<g data-select='cluster:${c.id}' style="cursor:pointer">`);
      parts.push(`<circle cx="${p.x}" cy="${p.y}" r="26" fill="${selectedCls ? '#33415c' : '#222a38'}" stroke="${selectedCls ? '#5aa9ff' : '#3a4658'}" stroke-width="2"/>`);
      parts.push(`<ellipse cx="${p.x - 8}" cy="${p.y}" rx="7" ry="11" fill="none" stroke="#c7d2e4" stroke-width="1.6" opacity="0.9"/>`);
      parts.push(`<ellipse cx="${p.x + 8}" cy="${p.y}" rx="7" ry="11" fill="none" stroke="#c7d2e4" stroke-width="1.6" opacity="0.9"/>`);
      parts.push(`<text x="${p.x}" y="${p.y - 30}" text-anchor="middle" fill="#9aa6ba" font-size="12">${c.id} · 台标${c.mark}</text>`);
      if (c.resolved === 'erase') parts.push(`<text x="${p.x}" y="${p.y + 5}" text-anchor="middle" fill="#f2605c" font-size="15">已擦</text>`);
      else if (c.resolved === 'keep') parts.push(`<text x="${p.x}" y="${p.y + 5}" text-anchor="middle" fill="#37c978" font-size="13">保留</text>`);
      else if (c.revealed) parts.push(`<text x="${p.x}" y="${p.y + 5}" text-anchor="middle" fill="#f0a93c" font-size="12">${c.truth === 'next' ? '下一幕' : '返身'}</text>`);
      else parts.push(`<text x="${p.x}" y="${p.y + 5}" text-anchor="middle" fill="#6b7689" font-size="12">重合?</text>`);
      parts.push(`</g>`);
    }
    for (const m of state.mats) {
      const p = xy(m.r, m.c);
      if (m.lifted) {
        parts.push(`<rect x="${p.x + 18}" y="${p.y - 34}" width="20" height="14" rx="3" fill="#4a5568" opacity="0.7"/>`);
        parts.push(`<text x="${p.x + 28}" y="${p.y - 38}" text-anchor="middle" fill="#9aa6ba" font-size="10">垫已掀</text>`);
      } else {
        const selectedCls = selected && selected.type === 'mat' && selected.id === m.id;
        parts.push(`<g data-select='mat:${m.id}' style="cursor:pointer">
          <rect x="${p.x - 30}" y="${p.y + 14}" width="60" height="14" rx="4" fill="${selectedCls ? '#5aa9ff' : '#3b4759'}" stroke="#56617a"/>
          <text x="${p.x}" y="${p.y + 25}" text-anchor="middle" fill="#dbe4f2" font-size="9">防滑垫</text>
        </g>`);
      }
    }
    for (const t of state.trips) {
      if (t.removed) continue;
      const p = xy(t.r, t.c);
      const selectedCls = selected && selected.type === 'trip' && selected.id === t.id;
      parts.push(`<g data-select='trip:${t.id}' style="cursor:pointer">
        <polygon points="${p.x},${p.y - 12} ${p.x + 13},${p.y + 9} ${p.x - 13},${p.y + 9}"
          fill="${selectedCls ? '#f0a93c' : '#7a5a24'}" stroke="#f0a93c" stroke-width="1.5"/>
        <text x="${p.x}" y="${p.y + 6}" text-anchor="middle" fill="#1a1206" font-size="10" font-weight="700">绊</text>
        <text x="${p.x}" y="${p.y + 26}" text-anchor="middle" fill="#f0a93c" font-size="10">${t.id}${t.revealed ? '' : '（未发现）'}</text>
      </g>`);
    }
    for (const role of Object.keys(state.crews)) {
      const crew = state.crews[role];
      if (!crew.walked) continue;
      const color = role === 'cleaner' ? '#37c978' : '#5aa9ff';
      const pts = crew.path.map(w => { const p = xy(w.r, w.c); return p.x + ',' + p.y; }).join(' ');
      parts.push(`<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" opacity="0.45" stroke-dasharray="4 4"/>`);
    }
    $('stage-svg').innerHTML = parts.join('');
    $('stage-legend').textContent =
      '图例：双椭圆=两排重合脚印（未显形前不知是返身还是下一幕）；灰条=防滑垫（全场仅可掀起一块）；三角=绊脚垫；虚线=布景移景线。点击图元后用右侧按钮操作。';
    document.querySelectorAll('[data-select]').forEach(el => {
      el.addEventListener('click', () => {
        const [type, id] = el.dataset.select.split(':');
        selected = { type, id };
        renderSvg();
        renderActions();
      });
    });
  }

  function selectedEntity() {
    if (!selected) return null;
    if (selected.type === 'cluster') return { kind: 'cluster', obj: state.clusters.find(c => c.id === selected.id) };
    if (selected.type === 'mat') return { kind: 'mat', obj: state.mats.find(m => m.id === selected.id) };
    if (selected.type === 'trip') return { kind: 'trip', obj: state.trips.find(t => t.id === selected.id) };
    return null;
  }

  function renderActions() {
    const bar = $('action-bar');
    const info = $('selection-info');
    const ent = selectedEntity();
    if (!ent) {
      bar.innerHTML = '<span class="hint">先在台板上点选一个图元。</span>';
      info.textContent = '';
      return;
    }
    const o = ent.obj;
    const btns = [];
    if (ent.kind === 'mat') {
      info.textContent = `防滑垫 ${o.id}，覆盖 ${o.clusterId} 区。${o.lifted ? '已掀起。' : '掀起即可显形该区脚印结论，但全场限额一块。'}`;
      btns.push({ id: 'act-lift', label: o.lifted ? '已掀起' : '掀起这块垫查证', disabled: o.lifted || !o.available });
    } else if (ent.kind === 'trip') {
      info.textContent = `绊脚垫 ${o.id}，位于 ${o.onScene} 移景路线。${o.removed ? '已移除。' : o.revealed ? '已发现，可移除。' : '尚未被走场发现。'}`;
      btns.push({ id: 'act-remove-trip', label: '移除绊脚垫', disabled: o.removed || !o.revealed });
    } else {
      info.textContent = `脚印区 ${o.id}（台标 ${o.mark}）：` +
        (o.resolved ? `已处理为「${o.resolved === 'erase' ? '擦除' : '保留'}」`
          : o.revealed ? `已显形为「${o.truth === 'next' ? '下一幕走位线' : '同一演员返身'}」，等待结论`
          : '结论未显形，需查证（掀起垫 / 等演员确认 / 等抵达）');
      if (!o.resolved) {
        btns.push({ id: 'act-confirm', label: '等演员确认（-3 分钟）', disabled: o.revealed });
        btns.push({ id: 'act-erase', label: '擦除这层脚印', disabled: !o.revealed });
        btns.push({ id: 'act-keep', label: '保留（下一幕走位）', disabled: !o.revealed });
      }
    }
    bar.innerHTML = btns.map(b =>
      `<button class="btn ${b.id === 'act-erase' ? 'danger' : 'secondary'}" id="${b.id}" ${b.disabled ? 'disabled' : ''}>${b.label}</button>`
    ).join('');
    const current = () => {
      const live = selectedEntity();
      return live ? live.obj : null;
    };
    const bind = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', () => fn(current())); };
    bind('act-lift', obj => obj && handle(E.liftMat(state, obj.id), '已掀起防滑垫查证'));
    bind('act-remove-trip', obj => obj && handle(E.removeTrip(state, obj.id), '绊脚垫已移除'));
    bind('act-confirm', obj => obj && handle(E.confirmWithActor(state, obj.id), '演员已确认，结论显形'));
    bind('act-erase', obj => obj && handle(E.resolveCluster(state, obj.id, 'erase'), '脚印已擦除'));
    bind('act-keep', obj => obj && handle(E.resolveCluster(state, obj.id, 'keep'), '脚印已保留'));
  }

  function renderLog() {
    $('stage-log').innerHTML = state.log.slice(-60).reverse().map(e =>
      `<div class="entry ${e.type === 'error' ? 'error' : e.type === 'commitment' ? 'commitment' : e.type === 'settle' ? 'good' : ''}">
        <b>[${Math.round(e.t * 10) / 10}]</b> ${e.text}
      </div>`).join('');
  }

  function renderSettlementBanner() {
    if (!state.settlement) return;
    const s = state.settlement;
    const html = `
      <div class="settlement ${s.verdict}" style="margin-top:14px">
        <h3 style="margin:0 0 6px">验收结论：${s.verdict}（${s.score} 分）</h3>
        <div class="hint">${s.basis}</div>
        ${s.findings.length ? s.findings.map(f =>
          `<div class="finding"><span class="tag ${f.severity === 'critical' ? 'bad' : f.severity === 'major' ? 'warn' : 'info'}">${f.severity}</span><span>${f.text}</span></div>`).join('') : '<div class="finding">无发现项，清场与移景全部满足现场承诺。</div>'}
      </div>`;
    const existing = $('stage-settlement-banner');
    if (existing) existing.remove();
    const wrap = document.createElement('div');
    wrap.id = 'stage-settlement-banner';
    wrap.innerHTML = html;
    $('stage-live').appendChild(wrap);
  }

  $('btn-walk-cleaner').addEventListener('click', () => handle(E.crewWalk(state, 'cleaner'), '清洁组已实地走完全程'));
  $('btn-walk-props').addEventListener('click', () => handle(E.crewWalk(state, 'props'), '道具组已实地走完全程'));
  $('btn-settle').addEventListener('click', async () => {
    const s = await E.settle(state);
    persist();
    renderStageScreen();
    toast('验收结算完成：' + s.verdict, s.verdict === 'fail' ? 'bad' : 'good');
  });

  /* ---------- 参照中心 ---------- */

  $('btn-collect-ref').addEventListener('click', async () => {
    if (!state) return toast('没有进行中的场次', 'bad');
    const ref = await E.collectReference(state);
    store.saveReference(ref);
    persist();
    toast('已另行采集参照 ' + ref.id, 'good');
    renderReferences();
  });

  $('btn-verify-latest').addEventListener('click', async () => {
    if (!state || !state.handovers.length) return toast('还没有交接产出可核对', 'bad');
    const refs = store.listReferences();
    const ref = refs.find(r => state.references.some(sr => sr.id === r.id)) || state.references[state.references.length - 1];
    const ho = state.handovers[state.handovers.length - 1];
    const report = await E.verifyHandover(state, ho, ref);
    lastVerify = report;
    renderReferences();
    toast(report.ok ? '参照核对通过：产出与材料一致' : '核对发现不一致', report.ok ? 'good' : 'bad');
  });

  function renderReferences() {
    const refs = store.listReferences();
    const el = $('reference-list');
    if (!refs.length) { el.innerHTML = '<div class="empty">尚未采集任何参照</div>'; return; }
    el.innerHTML = refs.map((r, i) => `
      <div class="panel" style="margin-bottom:10px">
        <div class="kv">
          <div class="k">参照编号</div><div class="mono">${r.id}</div>
          <div class="k">材料编号</div><div class="mono">${r.materialId}</div>
          <div class="k">采集时间</div><div>${r.collectedAt}</div>
          <div class="k">采集时剩余</div><div>${clockText(r.clockAtCollection)}</div>
          <div class="k">说明</div><div>${r.note}</div>
          <div class="k">材料清单</div><div class="mono" style="max-height:120px;overflow:auto">${E.canonical(r.manifest).slice(0, 600)}…</div>
        </div>
        ${lastVerify && i === 0 ? `<div style="margin-top:8px">
          <span class="tag ${lastVerify.ok ? 'good' : 'bad'}">最近核对：${lastVerify.ok ? '一致' : '不一致'}</span>
          <span class="tag ${lastVerify.chainCheck.ok ? 'good' : 'bad'}">哈希链</span>
          <span class="tag ${lastVerify.outputMatch ? 'good' : 'bad'}">产出哈希</span>
          <span class="tag ${lastVerify.materialMatch ? 'good' : 'bad'}">材料编号</span>
        </div>` : ''}
      </div>`).join('');
  }

  /* ---------- 足底钉扎试玩 ---------- */

  $('btn-spike-new').addEventListener('click', () => {
    const seed = Number($('spike-seed').value) || Math.floor(Math.random() * 1000) + 1;
    const source = $('spike-source-material').value.trim() || null;
    spikeTrial = E.createSpikeTrial(seed, source);
    renderSpike();
    toast('试玩场地已生成（种子 ' + seed + '）');
  });

  $('btn-spike-run').addEventListener('click', async () => {
    if (!spikeTrial) return toast('请先新开试玩', 'bad');
    const spikes = spikeTrial.layout.filter(c => c.spiked).map(c => ({ r: c.r, c: c.c }));
    const run = await E.applySpikeRun(spikeTrial, spikes);
    store.saveTrial(spikeTrial);
    renderSpike();
    toast('试玩结算：保住 ' + run.protectedNext.length + ' 处下一幕脚印，丢失 ' + run.lostNext.length + ' 处',
      run.lostNext.length ? 'bad' : 'good');
  });

  function renderSpike() {
    if (!spikeTrial) {
      spikeTrial = E.createSpikeTrial(Number($('spike-seed').value) || 7, $('spike-source-material').value.trim() || null);
    }
    const board = $('spike-board');
    board.innerHTML = spikeTrial.layout.map(c => `
      <div class="spike-cell ${c.spiked ? 'spiked' : ''} ${c.truth}" data-r="${c.r}" data-c="${c.c}">
        ${c.spiked ? '钉' : c.id}
      </div>`).join('');
    board.querySelectorAll('.spike-cell').forEach(el => {
      el.addEventListener('click', () => {
        const r = Number(el.dataset.r), c = Number(el.dataset.c);
        const spot = spikeTrial.layout.find(x => x.r === r && x.c === c);
        spot.spiked = !spot.spiked;
        renderSpike();
      });
    });
    const lastRun = spikeTrial.runs[spikeTrial.runs.length - 1];
    $('spike-result').innerHTML = lastRun ? `
      <div class="panel">
        <div class="kv">
          <div class="k">试玩编号</div><div class="mono">${lastRun.runId}</div>
          <div class="k">试玩材料</div><div class="mono">${lastRun.materialId}</div>
          <div class="k">关联清场材料</div><div class="mono">${lastRun.sourceMaterialId || '未关联'}</div>
          <div class="k">保住下一幕</div><div>${lastRun.protectedNext.join('、') || '无'}</div>
          <div class="k">丢失下一幕</div><div style="color:${lastRun.lostNext.length ? 'var(--bad)' : 'inherit'}">${lastRun.lostNext.join('、') || '无'}</div>
          <div class="k">试玩得分</div><div>${lastRun.score}</div>
        </div>
      </div>` : '<div class="hint">尚未执行清扫。</div>';
    const trials = store.listTrials();
    $('spike-history').innerHTML = trials.length ? '<table><thead><tr><th>试玩</th><th>种子</th><th>关联清场材料</th><th>最近得分</th><th>轮次</th></tr></thead><tbody>' +
      trials.map(t => {
        const run = t.runs[t.runs.length - 1];
        return `<tr>
          <td class="mono">${t.trialId.slice(-8)}</td><td>${t.seed}</td>
          <td class="mono">${run && run.sourceMaterialId ? run.sourceMaterialId.slice(0, 16) + '…' : '未关联'}</td>
          <td>${run ? run.score : '–'}</td><td>${t.runs.length}</td>
        </tr>`;
      }).join('') + '</tbody></table>' : '<div class="empty">暂无历史试玩</div>';
  }

  /* ---------- 交接与读回 ---------- */

  $('btn-handoff-now').addEventListener('click', () => showScreen('records'));

  $('btn-do-handoff').addEventListener('click', async () => {
    if (!state) return toast('没有进行中的场次', 'bad');
    const rec = await E.handoff(state, {
      delayMinutes: Number($('handoff-delay').value) || 0,
      reason: '故意延后交接',
      note: $('handoff-note').value,
      toOperator: { id: E.uid('OP'), name: $('next-operator').value.trim() || '现场清洁员（乙）' }
    });
    persist();
    renderStageScreen();
    renderRecords();
    toast('交接完成 ' + rec.handoverId + '，产出哈希已入链', 'good');
  });

  $('btn-export-bundle').addEventListener('click', async () => {
    if (!state) return toast('没有进行中的场次', 'bad');
    const bundle = await E.exportBundle(state, store.listReferences());
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'clearance-handover-' + state.sessionId + '.json';
    a.click();
    URL.revokeObjectURL(a.href);
    toast('交接包已导出');
  });

  $('btn-readback').addEventListener('click', async () => {
    let bundle;
    try { bundle = JSON.parse($('bundle-input').value); }
    catch (e) { return toast('交接包 JSON 无法解析', 'bad'); }
    const report = await E.readBack(bundle);
    let html = `
      <div class="kv">
        <div class="k">包完整性</div><div><span class="tag ${report.bundleIntact ? 'good' : 'bad'}">${report.bundleIntact ? '未改动' : '已被改动'}</span></div>
        <div class="k">哈希链</div><div><span class="tag ${report.chainOk ? 'good' : 'bad'}">${report.chainOk ? '完整' : '断裂于 ' + report.broken.join(',')}</span></div>
      </div>
      <h4 style="margin:12px 0 6px">参照（${report.references.length}）</h4>` +
      report.references.map(r => `<div class="finding"><span class="tag ${r.intact ? 'good' : 'bad'}">${r.intact ? '完整' : '被改'}</span>
        <span class="mono">${r.refId} · 材料 ${r.materialId.slice(0, 18)}…</span></div>`).join('') +
      `<h4 style="margin:12px 0 6px">交接记录（${report.handovers.length}）</h4>` +
      report.handovers.map(h => `<div class="finding"><span class="tag ${h.intact ? 'good' : 'bad'}">${h.intact ? '完整' : '被改'}</span>
        <span class="mono">${h.handoverId} · 材料 ${h.materialId.slice(0, 18)}…</span></div>`).join('');
    $('readback-report').innerHTML = html;
    toast(report.bundleIntact && report.chainOk ? '读回校验通过' : '读回发现篡改', report.bundleIntact && report.chainOk ? 'good' : 'bad');
  });

  function renderRecords() {
    const el = $('handoff-list');
    if (!state || !state.handovers.length) { el.innerHTML = '<div class="empty">本场暂无交接</div>'; return; }
    el.innerHTML = '<table><thead><tr><th>交接编号</th><th>交给</th><th>剩余时间</th><th>产出哈希</th><th>材料编号</th></tr></thead><tbody>' +
      state.handovers.map(h => `<tr>
        <td class="mono">${h.handoverId}</td>
        <td>${h.to ? h.to.name : '未换人'}</td>
        <td>${clockText(h.clock)}</td>
        <td class="mono">${h.outputHash.slice(0, 16)}…</td>
        <td class="mono">${h.materialId.slice(0, 16)}…</td>
      </tr>`).join('') + '</tbody></table>';
  }

  /* ---------- 启动 ---------- */
  renderPlanEditor();
  renderSessionList();
  if (state) renderStageScreen();
})();
